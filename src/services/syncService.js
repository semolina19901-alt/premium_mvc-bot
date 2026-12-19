const Media = require('../models/Media');

async function syncMediaPool() {
  const total = await Media.countDocuments();
  if (!total) {
    console.log('[sync] Media pool is empty, nothing to check');
    return;
  }

  const BOT_KEY = String(
    process.env.CURRENT_BOT_KEY || (process.env.BOT_TOKEN || '').split(':')[0] || 'default'
  ).trim();

  const cached = await Media.countDocuments({
    [`bot_file_ids.${BOT_KEY}`]: { $exists: true, $ne: null },
  });

  console.log(
    `[sync] ${total} media record(s); BOT_KEY=${BOT_KEY} — telegram-cached=${cached}, b2-only=${total - cached}`
  );
}

module.exports = { syncMediaPool };
