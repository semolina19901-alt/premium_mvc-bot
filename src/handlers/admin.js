const { Markup } = require('telegraf');
const User     = require('../models/User');
const Media    = require('../models/Media');
const Package  = require('../models/Package');
const Settings = require('../models/Settings');
const { adminCache } = require('../cache');
const botState = require('../services/botState');
const uploadState = require('../services/uploadState');
const b2 = require('../services/b2Service');
const { mainUserKeyboard, startInlineKeyboard } = require('../keyboards/user');
const { mainAdminKeyboard, mediaManageKeyboard, adminManageKeyboard } = require('../keyboards/admin');
const { formatDate } = require('../utils/helpers');
const { POINTS_PER_MEDIA } = require('../constants');
const { buildTiersList } = require('../utils/referral');

const MEDIA_PAGE_SIZE = 5;
const USER_PAGE_SIZE  = 10;

function adminGuard(ctx) {
  if (!ctx.state.isAdmin) {
    ctx.reply('⛔ Admin access required.').catch(() => {});
    return false;
  }
  return true;
}

// Build + send (or edit) the paginated user list
async function showUserList(ctx, page, edit = false) {
  const total      = await User.countDocuments();
  const totalPages = Math.max(1, Math.ceil(total / USER_PAGE_SIZE));
  const safePage   = Math.min(page, totalPages - 1);

  const users = await User.find()
    .sort({ createdAt: -1 })
    .skip(safePage * USER_PAGE_SIZE)
    .limit(USER_PAGE_SIZE)
    .lean();

  if (!users.length) {
    const msg = '📭 No users yet.';
    if (edit) await ctx.editMessageText(msg).catch(() => {});
    else await ctx.reply(msg);
    return;
  }

  const lines = users.map((u, i) => {
    const num      = safePage * USER_PAGE_SIZE + i + 1;
    const name     = [u.firstName, u.lastName].filter(Boolean).join(' ') || 'Unknown';
    const username = u.username ? ` @${u.username}` : '';
    return `${num}. *${name}*${username}\n   ID: \`${u.telegramId}\` · Invites: ${u.inviteCount} · Pts: ${u.points || 0}`;
  });

  const navRow = [];
  if (safePage > 0)              navRow.push(Markup.button.callback('◀ Prev', `user_list:${safePage - 1}`));
  navRow.push(Markup.button.callback(`${safePage + 1}/${totalPages}`, 'noop'));
  if (safePage < totalPages - 1) navRow.push(Markup.button.callback('Next ▶', `user_list:${safePage + 1}`));

  const text     = `👥 *User List* — ${total} total\n\n${lines.join('\n\n')}`;
  const keyboard = Markup.inlineKeyboard([navRow]);
  const opts     = { parse_mode: 'Markdown', ...keyboard };

  if (edit) await ctx.editMessageText(text, opts).catch(() => {});
  else      await ctx.reply(text, opts);
}

// Resolve this server's public root URL (no trailing slash).
// Priority: APP_BASE_URL/PUBLIC_URL env → bot webhook host → PaaS hostname →
// LAN address → http://localhost:<PORT>.
async function resolveAppBaseUrl(ctx) {
  const explicit = process.env.APP_BASE_URL || process.env.PUBLIC_URL || process.env.BASE_URL;
  if (explicit) return explicit.replace(/\/+$/, '');

  try {
    const info = await ctx.telegram.getWebhookInfo();
    if (info && info.url) {
      const u = new URL(info.url);
      return `${u.protocol}//${u.host}`;
    }
  } catch (_e) { /* fall through */ }

  const env = process.env;
  const hosted =
    env.RENDER_EXTERNAL_URL ||
    (env.RAILWAY_PUBLIC_DOMAIN && `https://${env.RAILWAY_PUBLIC_DOMAIN}`) ||
    env.RAILWAY_STATIC_URL ||
    (env.KOYEB_PUBLIC_DOMAIN && `https://${env.KOYEB_PUBLIC_DOMAIN}`) ||
    (env.FLY_APP_NAME && `https://${env.FLY_APP_NAME}.fly.dev`) ||
    (env.HEROKU_APP_NAME && `https://${env.HEROKU_APP_NAME}.herokuapp.com`) ||
    (env.VERCEL_URL && `https://${env.VERCEL_URL}`) ||
    (env.WEBSITE_HOSTNAME && `https://${env.WEBSITE_HOSTNAME}`) ||
    (env.PUBLIC_DOMAIN && `https://${env.PUBLIC_DOMAIN}`) ||
    (env.DOMAIN && `https://${env.DOMAIN}`);
  if (hosted) return String(hosted).replace(/\/+$/, '');

  const port = Number(env.port || env.PORT || 3004);

  // LAN address — reachable from a phone on the same network.
  try {
    const os = require('os');
    for (const list of Object.values(os.networkInterfaces() || {})) {
      for (const ni of list || []) {
        if (ni.family === 'IPv4' && !ni.internal) return `http://${ni.address}:${port}`;
      }
    }
  } catch (_e) { /* ignore */ }

  return `http://localhost:${port}`;
}

module.exports = (bot) => {
  // ── Gift Media ────────────────────────────────────────────────────────
  bot.hears('🎁 Gift Media', async (ctx) => {
    if (!adminGuard(ctx)) return;
    return ctx.scene.enter('GIFT_MEDIA');
  });

  // ── Upload Video (web studio) ──────────────────────────────────────────
  // Opens the no-auth web studio where admins can upload videos of any size
  // straight to cloud storage, bypassing the Telegram 20 MB download cap.
  bot.hears('🎬 Upload Video', async (ctx) => {
    if (!adminGuard(ctx)) return;
    try {
      const base = await resolveAppBaseUrl(ctx);
      const url = `${base.replace(/\/+$/, '')}/app`;
      const msg =
        `🎬 *Video Upload Studio*\n\n` +
        `Open the web studio to upload videos of *any size* straight to cloud storage.\n\n` +
        `✅ Single or multiple uploads\n` +
        `✅ Live progress per file\n` +
        `✅ Browse, preview and delete existing videos\n` +
        `✅ No Telegram size limits\n\n` +
        `👉 ${url}`;
      await ctx.reply(msg, { parse_mode: 'Markdown', disable_web_page_preview: false });
    } catch (err) {
      if (err?.response?.error_code === 403) return;
      console.error('[upload video]', err.message);
      await ctx.reply('⚠️ Could not open the upload studio.').catch(() => {});
    }
  });

  // ── Upload Mode toggle ────────────────────────────────────────────────
  // Purely a reminder for admins — videos sent to the chat are saved to
  // cloud storage whether this is ON or OFF.
  bot.hears(['📤 Upload Mode: ON', '📤 Upload Mode: OFF'], async (ctx) => {
    if (!adminGuard(ctx)) return;
    try {
      const next = !uploadState.get();
      uploadState.set(next);
      await Settings.set('videoUploadMode', next);
      const msg = next
        ? '📤 *Upload Mode: ON*\n\nSend any video to this chat and it will be saved to cloud storage.\n\n_Videos are saved whether this is on or off — this is just a reminder._'
        : '📤 *Upload Mode: OFF*\n\nReminder turned off. Videos sent to this chat are still saved to cloud storage.';
      await ctx.reply(msg, { parse_mode: 'Markdown', ...mainAdminKeyboard() });
    } catch (err) {
      if (err?.response?.error_code === 403) return;
      console.error('[upload mode]', err.message);
    }
  });

  // ── Switch to User View ───────────────────────────────────────────────────
  bot.hears('👤 Switch to User View', async (ctx) => {
    if (!adminGuard(ctx)) return;
    try {
      const user = await User.findOneAndUpdate(
        { telegramId: ctx.from.id },
        { viewMode: 'user' },
        { new: true }
      );

      const packages    = await Package.find({ isActive: true }).sort('order');
      const memberCount = await User.countDocuments();

      const welcomeText =
        `❤️ Welcome to the Premium Video Club! 👋\n\n` +
        `🔥 *Invite friends and earn FREE premium videos!*\n\n` +
        `👥 *Referral Rewards:*\n${buildTiersList()}\n\n` +
        `⭐ Start inviting and unlock your rewards! ⭐`;

      await ctx.reply(welcomeText, {
        parse_mode: 'Markdown',
        ...mainUserKeyboard(true),
        ...startInlineKeyboard(user || { inviteCount: 0 }, packages, true, memberCount),
      });
    } catch (err) {
      if (err?.response?.error_code === 403) return;
      console.error('[switch to user]', err.message);
      await ctx.reply('Error switching view.').catch(() => {});
    }
  });

  // ── Media Management ──────────────────────────────────────────────────────
  bot.hears('📁 Media Management', async (ctx) => {
    if (!adminGuard(ctx)) return;
    try {
      const count = await Media.countDocuments();
      await ctx.reply(
        `📁 *Media Management*\n\n🎬 Total media in pool: *${count}*`,
        { parse_mode: 'Markdown', ...mediaManageKeyboard() }
      );
    } catch (err) {
      if (err?.response?.error_code === 403) return;
      console.error('[media management]', err.message);
      await ctx.reply('Error loading media management.').catch(() => {});
    }
  });

  // ── Media Count ───────────────────────────────────────────────────────────
  bot.action('media_count', async (ctx) => {
    if (!adminGuard(ctx)) return;
    try {
      await ctx.answerCbQuery();
      const count = await Media.countDocuments();
      const message = `📁 *Media Management*\n\n🎬 Total media in pool: *${count}*`;
      await ctx.editMessageText(message, {
        parse_mode: 'Markdown',
        ...mediaManageKeyboard()
      }).catch((err) => {
        if (err?.response?.error_code !== 400 || !err?.response?.description?.includes('message is not modified')) {
          console.error('[media count]', err.message);
        }
      });
    } catch (err) {
      if (err?.response?.error_code === 403) return;
      console.error('[media count]', err.message);
    }
  });

  // ── Media List (paginated) ────────────────────────────────────────────────
  bot.action(/^media_list:(\d+)$/, async (ctx) => {
    if (!adminGuard(ctx)) return;
    try {
      await ctx.answerCbQuery();
      const page  = parseInt(ctx.match[1], 10);
      const total = await Media.countDocuments();
      const totalPages = Math.max(1, Math.ceil(total / MEDIA_PAGE_SIZE));
      const safePage   = Math.min(page, totalPages - 1);

      const items = await Media.find()
        .sort({ last_seen_at: -1 })
        .skip(safePage * MEDIA_PAGE_SIZE)
        .limit(MEDIA_PAGE_SIZE)
        .lean();

      if (!items.length) {
        await ctx.editMessageText('📭 No media in the pool yet.');
        return;
      }

      const rows = items.map((m) => {
        const kind = m?.metadata?.kind || 'unknown';
        const emoji = kind === 'photo' ? '📷' : (kind === 'video' ? '🎬' : (kind === 'document' ? '📄' : '📦'));
        const dateVal = m?.metadata?.uploaded_at || m?.last_seen_at || m?.createdAt || new Date();
        const label = `${emoji} ${formatDate(dateVal)}`;
        return [Markup.button.callback(label, `media_del_confirm:${m._id}`)];
      });

      const navRow = [];
      if (safePage > 0)              navRow.push(Markup.button.callback('◀ Prev', `media_list:${safePage - 1}`));
      navRow.push(Markup.button.callback(`${safePage + 1}/${totalPages}`, 'noop'));
      if (safePage < totalPages - 1) navRow.push(Markup.button.callback('Next ▶', `media_list:${safePage + 1}`));
      rows.push(navRow);

      await ctx.editMessageText(
        `📋 *Media Pool* — ${total} item(s)\n_Click any item to delete it._`,
        { parse_mode: 'Markdown', ...Markup.inlineKeyboard(rows) }
      );
    } catch (err) {
      if (err?.response?.error_code === 403) return;
      console.error('[media list]', err.message);
    }
  });

  // ── Delete media — confirmation ───────────────────────────────────────────
  bot.action(/^media_del_confirm:(.+)$/, async (ctx) => {
    if (!adminGuard(ctx)) return;
    try {
      await ctx.answerCbQuery();
      await ctx.editMessageText(
        'Delete this media item from the pool?',
        Markup.inlineKeyboard([
          [Markup.button.callback('🗑 Yes, delete', `media_del:${ctx.match[1]}`)],
          [Markup.button.callback('« Back',         'media_list:0')],
        ])
      );
    } catch (err) {
      if (err?.response?.error_code === 403) return;
      console.error('[media del confirm]', err.message);
    }
  });

  // ── Delete media — execute ────────────────────────────────────────────────
  bot.action(/^media_del:(.+)$/, async (ctx) => {
    if (!adminGuard(ctx)) return;
    try {
      await ctx.answerCbQuery();
      const media = await Media.findByIdAndDelete(ctx.match[1]);
      if (!media) {
        await ctx.editMessageText('Media not found (already deleted?).');
        return;
      }

      if (media.b2_key && media.b2_file_id) {
        await b2.deleteFileVersion(media.b2_key, media.b2_file_id);
      }

      await User.updateMany(
        { receivedMedia: media._id },
        { $pull: { receivedMedia: media._id } }
      );

      await ctx.editMessageText('✅ Media deleted from pool.');
    } catch (err) {
      if (err?.response?.error_code === 403) return;
      console.error('[media del]', err.message);
    }
  });

  bot.action('noop', (ctx) => ctx.answerCbQuery().catch(() => {}));

  // ── Bot on/off toggle ─────────────────────────────────────────────────────
  bot.hears(['🔴 Disable Bot', '🟢 Enable Bot'], async (ctx) => {
    if (!adminGuard(ctx)) return;
    try {
      const newState = !botState.get();
      botState.set(newState);
      await Settings.set('botEnabled', newState);
      const msg = newState
        ? '🟢 Bot is now *ENABLED*. All users can interact.'
        : '🔴 Bot is now *DISABLED*. Non-admins will get no response.';
      await ctx.reply(msg, { parse_mode: 'Markdown', ...mainAdminKeyboard() });
    } catch (err) {
      if (err?.response?.error_code === 403) return;
      console.error('[bot toggle]', err.message);
      await ctx.reply('Error updating bot state.').catch(() => {});
    }
  });

  // ── Admin Management ──────────────────────────────────────────────────────
  bot.hears('👥 Admin Management', async (ctx) => {
    if (!adminGuard(ctx)) return;
    try {
      await ctx.reply('👥 *Admin Management*', {
        parse_mode: 'Markdown',
        ...adminManageKeyboard(),
      });
    } catch (err) {
      if (err?.response?.error_code === 403) return;
      console.error('[admin management]', err.message);
      await ctx.reply('Error.').catch(() => {});
    }
  });

  bot.action('admin_add', async (ctx) => {
    if (!adminGuard(ctx)) return;
    await ctx.answerCbQuery().catch(() => {});
    return ctx.scene.enter('ADD_ADMIN');
  });

  bot.action('admin_remove', async (ctx) => {
    if (!adminGuard(ctx)) return;
    await ctx.answerCbQuery().catch(() => {});
    return ctx.scene.enter('REMOVE_ADMIN');
  });

  bot.action('admin_list', async (ctx) => {
    if (!adminGuard(ctx)) return;
    try {
      await ctx.answerCbQuery();
      const admins = adminCache.getAll();
      if (!admins.length) {
        await ctx.editMessageText('No admins found.');
        return;
      }
      const lines = admins.map((a, i) => {
        const id   = a.telegramId ? `ID: ${a.telegramId}` : '(no ID yet)';
        const user = a.username   ? a.username              : '(no username)';
        const role = a.isSuperAdmin ? ' 👑 Superadmin' : '';
        return `${i + 1}. ${user} — ${id}${role}`;
      });
      await ctx.editMessageText(`📋 *Admin List*\n\n${lines.join('\n')}`, { parse_mode: 'Markdown' });
    } catch (err) {
      if (err?.response?.error_code === 403) return;
      console.error('[admin list]', err.message);
    }
  });

  // ── Broadcast ─────────────────────────────────────────────────────────────
  bot.hears('📢 Broadcast', async (ctx) => {
    if (!adminGuard(ctx)) return;
    return ctx.scene.enter('BROADCAST');
  });

  // ── Package Settings ──────────────────────────────────────────────────────
  bot.hears('📦 Package Settings', async (ctx) => {
    if (!adminGuard(ctx)) return;
    return ctx.scene.enter('EDIT_PACKAGE');
  });

  // ── User List (paginated) ─────────────────────────────────────────────────
  bot.hears('📋 User List', async (ctx) => {
    if (!adminGuard(ctx)) return;
    try {
      await showUserList(ctx, 0, false);
    } catch (err) {
      if (err?.response?.error_code === 403) return;
      console.error('[user list]', err.message);
      await ctx.reply('Error loading user list.').catch(() => {});
    }
  });

  bot.action(/^user_list:(\d+)$/, async (ctx) => {
    if (!adminGuard(ctx)) return;
    try {
      await ctx.answerCbQuery();
      await showUserList(ctx, parseInt(ctx.match[1], 10), true);
    } catch (err) {
      if (err?.response?.error_code === 403) return;
      console.error('[user list page]', err.message);
    }
  });
};
