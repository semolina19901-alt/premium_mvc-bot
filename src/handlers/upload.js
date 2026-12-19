'use strict';

const { message } = require('telegraf/filters');
const Media    = require('../models/Media');
const { adminCache } = require('../cache');
const { enqueueNotify } = require('../services/queue');
const b2 = require('../services/b2Service');

const BOT_KEY = String(
  process.env.CURRENT_BOT_KEY || (process.env.BOT_TOKEN || '').split(':')[0] || 'default'
).trim();

// Telegram's Bot API only lets a bot download files up to 20 MB.
const TELEGRAM_DOWNLOAD_LIMIT = 20 * 1024 * 1024;

function formatMb(bytes) {
  return `${(Number(bytes) / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Pull video info out of a message. Returns null for anything that is not a
 * video — every other file type is ignored.
 */
function extractVideo(msg) {
  if (!msg) return null;

  if (msg.video && msg.video.file_id) {
    return {
      fileId: msg.video.file_id,
      fileUniqueId: msg.video.file_unique_id || undefined,
      mimeType: msg.video.mime_type || '',
      fileName: msg.video.file_name || '',
      fileSize: msg.video.file_size || 0,
    };
  }

  if (msg.document && msg.document.file_id) {
    const doc = msg.document;
    if (!b2.isVideoFile({ mimeType: doc.mime_type, fileName: doc.file_name })) return null;
    return {
      fileId: doc.file_id,
      fileUniqueId: doc.file_unique_id || undefined,
      mimeType: doc.mime_type || '',
      fileName: doc.file_name || '',
      fileSize: doc.file_size || 0,
    };
  }

  return null;
}

function notifyAdmins(telegram, label, total) {
  const admins = adminCache.getAll().filter((a) => a.telegramId);
  for (const admin of admins) {
    enqueueNotify(async () => {
      try {
        await telegram.sendMessage(
          admin.telegramId,
          `🎬 New video saved to cloud storage.\n📄 ${label}\n📦 Media pool: ${total}`,
          { disable_notification: true }
        );
      } catch (_e) { /* ignore unreachable admins */ }
    });
  }
}

async function handleVideo(ctx, next) {
  // Seeding the pool is an admin action — everyone else falls through.
  if (!ctx.state || !ctx.state.isAdmin) return next();

  const info = extractVideo(ctx.message);
  if (!info) return next();

  if (!b2.isConfigured()) {
    await ctx.reply('⚠️ Cloud storage is not configured — upload skipped.').catch(() => {});
    return;
  }

  if (info.fileSize && info.fileSize > TELEGRAM_DOWNLOAD_LIMIT) {
    await ctx.reply(
      `⚠️ This video is ${formatMb(info.fileSize)}. Telegram only lets bots download ` +
      `files up to 20 MB, so it can't be saved to cloud storage.`
    ).catch(() => {});
    return;
  }

  // Already stored (same file re-sent) — just refresh the Telegram cache.
  const existing = info.fileUniqueId
    ? await Media.findOne({ file_unique_id: info.fileUniqueId }).catch(() => null)
    : null;

  if (existing && existing.b2_key) {
    await Media.updateOne(
      { _id: existing._id },
      { $set: { [`bot_file_ids.${BOT_KEY}`]: info.fileId, last_seen_at: new Date() } }
    ).catch(() => {});
    await ctx.reply('✅ This video is already in cloud storage.').catch(() => {});
    return;
  }

  const statusMsg = await ctx.reply('⬆️ Uploading to cloud storage…').catch(() => null);
  const editStatus = (text) =>
    statusMsg
      ? ctx.telegram
          .editMessageText(ctx.chat.id, statusMsg.message_id, undefined, text)
          .catch(() => {})
      : Promise.resolve();

  try {
    const link = await ctx.telegram.getFileLink(info.fileId);
    const res = await fetch(String(link.href));
    if (!res.ok) throw new Error(`download failed (HTTP ${res.status})`);
    const buffer = Buffer.from(await res.arrayBuffer());

    const key = b2.buildObjectKey(info.fileName, info.mimeType);
    const uploaded = await b2.uploadBuffer(buffer, {
      key,
      contentType: info.mimeType || 'video/mp4',
    });

    const $set = {
      b2_key: uploaded.key,
      b2_file_id: uploaded.fileId,
      b2_file_name: uploaded.fileName,
      'metadata.kind': 'video',
      'metadata.mime_type': info.mimeType,
      'metadata.file_name': info.fileName || uploaded.fileName,
      'metadata.file_size': uploaded.fileSize,
      'metadata.uploaded_at': new Date(),
      last_seen_at: new Date(),
    };
    if (info.fileUniqueId) $set.file_unique_id = info.fileUniqueId;

    if (existing) {
      await Media.updateOne({ _id: existing._id }, { $set });
    } else {
      await Media.findOneAndUpdate(
        { capture_key: `b2:${uploaded.key}` },
        {
          $set: { ...$set, capture_key: `b2:${uploaded.key}` },
          $setOnInsert: { bot_file_ids: { [BOT_KEY]: info.fileId } },
        },
        { upsert: true, new: true, runValidators: true, context: 'query' }
      );
    }

    const total = await Media.countDocuments().catch(() => 0);
    const label = info.fileName || uploaded.fileName || 'video';
    await editStatus(`✅ Saved to cloud storage.\n📄 ${label}\n📦 Media pool: ${total}`);
    notifyAdmins(ctx.telegram, label, total);
  } catch (err) {
    console.error('[upload] failed:', err.message);
    await editStatus(`❌ Upload failed: ${String(err.message || err).slice(0, 120)}`);
  }
}

module.exports = (bot) => {
  bot.on(message('video'), handleVideo);
  bot.on(message('document'), handleVideo);
};
