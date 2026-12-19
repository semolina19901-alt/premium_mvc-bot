require('dotenv').config({ override: true });
const express  = require('express');
const path     = require('path');
const fs       = require('fs');
const os       = require('os');
const crypto   = require('crypto');
const mongoose = require('mongoose');
const connectDB    = require('./db');
const Admin        = require('./models/Admin');
const Settings     = require('./models/Settings');
const User         = require('./models/User');
const Order        = require('./models/Order');
const Media        = require('./models/Media');
const b2           = require('./services/b2Service');
const { adminCache }   = require('./cache');
const botState     = require('./services/botState');
const uploadState  = require('./services/uploadState');
const bot          = require('./bot');
const { syncMediaPool } = require('./services/syncService');
const { deliverMedia } = require('./services/mediaService');
const { seedAdmins } = require('./seed');
const { deliverWithVerification } = require('./utils/mediaSendObserver');

const SYNC_INTERVAL_MS = 30 * 60 * 1000; // 30 minutes

const PORT = Number(process.env.port || process.env.PORT || 3004);
const SELF_URL = (process.env.SELF_URL || process.env.RENDER_EXTERNAL_URL || process.env.APP_BASE_URL || '').replace(/\/+$/, '');
const KEEPALIVE_INTERVAL_MS = 5 * 60 * 1000;

process.on('uncaughtException', (err) => {
  console.error('[uncaughtException]', err);
});

process.on('unhandledRejection', (reason) => {
  console.error('[unhandledRejection]', reason);
});

const app = express();
app.use(express.json());

let pingCount = 0;
let lastPingAt = null;
let lastSelfPingAt = null;
let lastSelfPingOk = false;

app.get('/ping', (req, res) => {
  pingCount += 1;
  lastPingAt = new Date();
  res.set('Cache-Control', 'no-store');
  res.status(200).send('hello world');
});

app.get('/', (_req, res) => res.redirect('/stats'));

app.get('/stats', (_req, res) => {
  res.set('Cache-Control', 'no-store');
  const mem = process.memoryUsage();
  res.status(200).json({
    ok: true,
    now: new Date().toISOString(),
    uptimeSec: Math.floor(process.uptime()),
    pingCount,
    lastPingAt: lastPingAt ? lastPingAt.toISOString() : null,
    lastSelfPingAt: lastSelfPingAt ? lastSelfPingAt.toISOString() : null,
    lastSelfPingOk,
    selfUrl: SELF_URL || null,
    memory: {
      rss: mem.rss,
      heapUsed: mem.heapUsed,
      heapTotal: mem.heapTotal,
      external: mem.external,
    },
  });
});

app.post('/api/verify-order', async (req, res) => {
  try {
    const { userId, orderId, amount } = req.body;
    if (!userId || !orderId || amount == null) {
      res.status(400).json({ ok: false, error: 'Missing fields' });
      return;
    }

    const userExists = await User.exists({ telegramId: Number(userId) });
    if (!userExists) {
      res.status(200).json({ ok: false, error: 'User not found' });
      return;
    }

    const order = await Order.findById(orderId).lean();
    if (!order) {
      res.status(200).json({ ok: false, error: 'Order not found' });
      return;
    }

    if (order.userId !== Number(userId)) {
      res.status(200).json({ ok: false, error: 'Order user mismatch' });
      return;
    }

    if (Number(order.amount) !== Number(amount)) {
      res.status(200).json({ ok: false, error: 'Amount mismatch' });
      return;
    }

    res.status(200).json({
      ok: true,
      orderId: String(order._id),
      userId: order.userId,
      amount: order.amount,
      mediaCount: order.mediaCount,
      packageName: order.packageName,
    });
  } catch (err) {
    console.error('[verify-order]', err.message);
    res.status(500).json({ ok: false, error: 'Server error' });
  }
});

app.post('/api/verify-token', async (req, res) => {
  try {
    const { token } = req.body;
    if (!token) {
      res.status(400).json({ ok: false, error: 'Missing token' });
      return;
    }

    const order = await Order.findOne({ paymentToken: token }).lean();
    if (!order) {
      res.status(200).json({ ok: false, error: 'Invalid token' });
      return;
    }

    const userExists = await User.exists({ telegramId: order.userId });
    if (!userExists) {
      res.status(200).json({ ok: false, error: 'User not found' });
      return;
    }

    res.status(200).json({
      ok: true,
      orderId: String(order._id),
      userId: order.userId,
      amount: order.amount,
      mediaCount: order.mediaCount,
      packageName: order.packageName,
    });
  } catch (err) {
    console.error('[verify-token]', err.message);
    res.status(500).json({ ok: false, error: 'Server error' });
  }
});

app.post('/api/payment-success', async (req, res) => {
  try {
    const { userId, orderId, amount, mediaCount, packageName, telegramPaymentChargeId } = req.body;
    if (!userId || !orderId) {
      res.status(400).json({ ok: false, error: 'Missing fields' });
      return;
    }

    const order = await Order.findById(orderId).lean();
    if (!order) {
      res.status(200).json({ ok: false, error: 'Order not found' });
      return;
    }

    if (order.userId !== Number(userId)) {
      res.status(200).json({ ok: false, error: 'Order user mismatch' });
      return;
    }

    const chatId = order.chatId;
    const msgId = order.paymentLinkMsgId;
    const finalMediaCount = Number(mediaCount || order.mediaCount);
    const finalPackageName = packageName || order.packageName;
    const finalAmount = Number(amount || order.amount);

    await Order.findByIdAndDelete(orderId);

    if (msgId) {
      bot.telegram.deleteMessage(chatId, msgId).catch(() => {});
    }

    res.status(200).json({ ok: true });

    (async () => {
      try {
        await bot.telegram.sendMessage(
          chatId,
          `✅ *Payment Confirmed!*\n\n` +
          `💰 *${finalAmount} Stars* ⭐\n` +
          `📦 Package: *${finalPackageName}*\n` +
          `🎬 Delivering your ${finalMediaCount} media item(s)...`,
          { parse_mode: 'Markdown' }
        );

        const user = await User.findOne({ telegramId: Number(userId) });

        function rememberBatchInline(batchItems) {
          if (!user || !Array.isArray(batchItems) || !batchItems.length) return false;
          if (!Array.isArray(user.receivedMedia)) user.receivedMedia = [];
          const existingSet = new Set(user.receivedMedia.map((id) => id.toString()));
          let changed = false;
          for (const item of batchItems) {
            if (!item || item._id == null) continue;
            const id = String(item._id);
            if (!existingSet.has(id)) {
              user.receivedMedia.push(item._id);
              existingSet.add(id);
              changed = true;
            }
          }
          return changed;
        }

        const result = await deliverWithVerification({
          telegram: bot.telegram,
          chatId,
          userId: Number(userId),
          orderId: String(orderId),
          finalMediaCount,
          userRecord: user,
          deliverMediaFn: deliverMedia,
          rememberDeliveredMediaFn: rememberBatchInline,
          onNewBatchDelivered: async (items) => {
            if (user && Array.isArray(items) && items.length) {
              const changed = rememberBatchInline(items);
              if (changed) {
                try { await user.save(); } catch (_e) { /* swallow */ }
              }
            }
          },
          adminIdResolver: () => adminCache.getAllSuperAdminIds(),
          botUsername: process.env.BOT_USERNAME || 'starstomediabot',
        });

        if (result.rememberChanged && user) {
          try { await user.save(); } catch (_e) { /* swallow */ }
        }

        await bot.telegram.sendMessage(
          chatId,
          `🎬 Enjoy your ${result.actualCount} item(s)!`,
          { parse_mode: 'Markdown' }
        );
      } catch (err) {
        if (err?.response?.error_code === 403) return;
        console.error('[payment-success delivery]', err.message);
        bot.telegram.sendMessage(
          chatId,
          '⚠️ Payment confirmed but delivery had an issue. Please contact support.'
        ).catch(() => {});
      }
    })();
  } catch (err) {
    console.error('[payment-success]', err.message);
    if (!res.headersSent) {
      res.status(500).json({ ok: false, error: 'Server error' });
    }
  }
});

// ── Video Upload Studio (web app) ─────────────────────────────────────────────
// A no-build SPA served from /public. Videos are pushed straight to B2 from the
// browser, bypassing the Telegram Bot API 20 MB download cap entirely.

const PUBLIC_DIR = path.join(__dirname, '..', 'public');

// Stream the raw request body to a temp file, hashing SHA1 as it goes so large
// uploads never buffer in memory.
function writeRequestToFile(req, filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha1');
    const out = fs.createWriteStream(filePath);
    let size = 0;

    req.on('data', (chunk) => {
      size += chunk.length;
      hash.update(chunk);
      if (!out.write(chunk)) {
        req.pause();
        out.once('drain', () => req.resume());
      }
    });
    req.on('end', () => out.end(() => resolve({ size, sha1: hash.digest('hex') })));
    req.on('error', reject);
    out.on('error', reject);
  });
}

app.use('/app', express.static(PUBLIC_DIR, { index: 'index.html' }));

app.get('/api/app/media', async (req, res) => {
  try {
    const q = String(req.query.q || '').trim();
    const limit = Math.min(Math.max(Number(req.query.limit) || 200, 1), 500);
    const skip = Math.max(Number(req.query.skip) || 0, 0);

    const filter = { b2_key: { $ne: null } };
    if (q) {
      filter['metadata.file_name'] = {
        $regex: q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
        $options: 'i',
      };
    }

    const [rows, total] = await Promise.all([
      Media.find(filter).sort({ 'metadata.uploaded_at': -1, createdAt: -1 }).skip(skip).limit(limit).lean(),
      Media.countDocuments(filter),
    ]);

    let urls = {};
    if (rows.length) {
      try { urls = await b2.getDownloadUrls(rows.map((r) => r.b2_key)); }
      catch (err) { console.error('[app] download auth:', err.message); }
    }

    const items = rows.map((r) => ({
      id: String(r._id),
      key: r.b2_key,
      name: (r.metadata && r.metadata.file_name) || r.b2_file_name || r.b2_key,
      size: (r.metadata && r.metadata.file_size) || 0,
      mime: (r.metadata && r.metadata.mime_type) || 'video/mp4',
      createdAt: (r.metadata && r.metadata.uploaded_at) || r.createdAt,
      url: urls[r.b2_key] || null,
    }));

    res.set('Cache-Control', 'no-store');
    res.status(200).json({ ok: true, items, total, configured: b2.isConfigured() });
  } catch (err) {
    console.error('[app] media list:', err.message);
    res.status(500).json({ ok: false, error: 'Server error' });
  }
});

app.post('/api/app/upload', async (req, res) => {
  const rawName = String(req.headers['x-file-name'] || '').trim();
  let name;
  try { name = decodeURIComponent(rawName); } catch (_e) { name = rawName; }
  const contentType = String(req.headers['content-type'] || '').split(';')[0].trim();

  if (!b2.isConfigured()) {
    req.resume();
    res.status(503).json({ ok: false, error: 'Cloud storage is not configured' });
    return;
  }
  if (!b2.isVideoFile({ mimeType: contentType, fileName: name })) {
    req.resume();
    res.status(415).json({ ok: false, error: 'Only video files are accepted' });
    return;
  }

  const tmpPath = path.join(os.tmpdir(), `upload-${Date.now()}-${crypto.randomBytes(6).toString('hex')}`);
  try {
    const { size, sha1 } = await writeRequestToFile(req, tmpPath);
    if (!size) {
      res.status(400).json({ ok: false, error: 'Empty upload' });
      return;
    }

    const key = b2.buildObjectKey(name, contentType);
    const up = await b2.uploadFileStream(tmpPath, { key, contentType, sha1, size });

    const doc = await Media.create({
      b2_key: up.key,
      b2_file_id: up.fileId,
      b2_file_name: up.fileName,
      bot_file_ids: {},
      metadata: {
        kind: 'video',
        mime_type: contentType || 'video/mp4',
        file_name: name || up.fileName,
        file_size: size,
        uploaded_at: new Date(),
      },
      last_seen_at: new Date(),
    });

    let url = null;
    try { url = (await b2.getDownloadUrls([up.key]))[up.key] || null; } catch (_e) { /* ignore */ }

    res.status(200).json({
      ok: true,
      item: {
        id: String(doc._id),
        key: up.key,
        name: name || up.fileName,
        size,
        mime: contentType || 'video/mp4',
        createdAt: doc.createdAt,
        url,
      },
    });
  } catch (err) {
    console.error('[app] upload:', err.message);
    if (!res.headersSent) res.status(500).json({ ok: false, error: err.message || 'Upload failed' });
  } finally {
    fs.promises.unlink(tmpPath).catch(() => {});
  }
});

app.post('/api/app/delete', async (req, res) => {
  try {
    const ids = Array.isArray(req.body && req.body.ids)
      ? req.body.ids.filter((id) => mongoose.Types.ObjectId.isValid(id))
      : [];
    if (!ids.length) {
      res.status(400).json({ ok: false, error: 'No valid ids provided' });
      return;
    }

    const rows = await Media.find({ _id: { $in: ids } }).lean();
    let deleted = 0;
    const failed = [];

    for (const row of rows) {
      try {
        if (row.b2_key && row.b2_file_id) {
          await b2.deleteFileVersion(row.b2_key, row.b2_file_id);
        }
        await Media.deleteOne({ _id: row._id });
        deleted += 1;
      } catch (err) {
        console.error('[app] delete item:', err.message);
        failed.push(String(row._id));
      }
    }

    res.status(200).json({ ok: true, deleted, failed });
  } catch (err) {
    console.error('[app] delete:', err.message);
    res.status(500).json({ ok: false, error: 'Server error' });
  }
});

// SPA fallback — every /app/* path renders the shell; the client router decides.
app.get(['/app', '/app/*'], (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

app.use((err, _req, res, _next) => {
  console.error('[express error]', err);
  res.status(500).json({ error: 'Internal server error' });
});

// ── Boot ──────────────────────────────────────────────────────────────────────

async function boot() {
  try {
    await connectDB();

    await seedAdmins();

    const admins = await Admin.find().lean();
    adminCache.set(admins);
    console.log(`Admin cache loaded: ${admins.length} admin(s)`);

    const savedBotState = await Settings.get('botEnabled');
    if (savedBotState === false) {
      await Settings.set('botEnabled', true);
      console.log('[boot] botEnabled was disabled in DB — force-resetting to ENABLED');
    } else if (savedBotState === null || savedBotState === undefined) {
      await Settings.set('botEnabled', true);
      console.log('[boot] botEnabled was unset — defaulting to ENABLED');
    }
    botState.set(true);
    console.log('Bot state: enabled');

    const savedUploadMode = await Settings.get('videoUploadMode');
    uploadState.set(savedUploadMode !== false);
    console.log(`Upload mode: ${uploadState.get() ? 'on' : 'off'}`);

    app.listen(PORT, () => console.log(`HTTP server listening on port ${PORT}`));

    // Keep-alive: ping our own public /ping so free hosts that sleep on
    // inbound-traffic inactivity stay awake.
    if (SELF_URL) {
      const doSelfPing = async () => {
        try {
          const res = await fetch(`${SELF_URL}/ping`, { cache: 'no-store' });
          lastSelfPingAt = new Date();
          lastSelfPingOk = res.ok && res.status === 200;
          if (!lastSelfPingOk) console.warn(`[keepalive] self-ping non-200 (status=${res.status})`);
        } catch (err) {
          lastSelfPingAt = new Date();
          lastSelfPingOk = false;
          console.warn('[keepalive] self-ping failed:', err.message);
        }
      };
      doSelfPing();
      setInterval(doSelfPing, KEEPALIVE_INTERVAL_MS);
      console.log(`[keepalive] self-ping every ${KEEPALIVE_INTERVAL_MS / 60000}min → ${SELF_URL}/ping`);
    } else {
      console.warn('[keepalive] SELF_URL / RENDER_EXTERNAL_URL not set — skip self-ping');
    }

    const me = await bot.telegram.getMe();
    console.log(`Bot connected: @${me.username} (ID: ${me.id})`);

    try {
      const hookInfo = await bot.telegram.getWebhookInfo();
      if (hookInfo && hookInfo.url) {
        console.log(`[boot] Stale webhook found: ${hookInfo.url} — dropping it for long-poll`);
        await bot.telegram.deleteWebhook();
      }
    } catch (err) {
      console.warn('[boot] webhook cleanup skipped:', err.message);
    }

    await bot.telegram.setMyCommands([
      { command: 'start',  description: '🏠 Welcome & referral rewards'  },
      { command: 'invite', description: '🔗 Get your referral link'       },
      { command: 'stats',  description: '📊 Your stats & tier progress'   },
    ]);
    console.log('Bot commands registered.');

    syncMediaPool().catch((err) => console.error('[sync] Boot run failed:', err));
    setInterval(() => {
      syncMediaPool().catch((err) => console.error('[sync] Periodic run failed:', err));
    }, SYNC_INTERVAL_MS);

    bot.launch().catch((err) => {
      if (err?.message !== 'Aborted') console.error('[bot]', err);
    });
    console.log('[bot] long-poll launched — receiving updates');
  } catch (err) {
    console.error('[boot error]', err);
  }
}

process.once('SIGINT',  () => bot.stop('SIGINT'));
process.once('SIGTERM', () => bot.stop('SIGTERM'));

boot();
