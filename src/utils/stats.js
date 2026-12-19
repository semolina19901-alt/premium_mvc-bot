const Media    = require('../models/Media');
const Package  = require('../models/Package');
const User     = require('../models/User');
const Admin    = require('../models/Admin');

/** Builds the admin dashboard stats string. */
async function buildAdminStats() {
  const [mediaCount, pkgCount, userCount, adminCount] = await Promise.all([
    Media.countDocuments(),
    Package.countDocuments({ isActive: true }),
    User.countDocuments(),
    Admin.countDocuments(),
  ]);

  return (
    `📊 *Dashboard*\n\n` +
    `🎬 Media in bot: *${mediaCount}*\n` +
    `📦 Active packages: *${pkgCount}*\n` +
    `👥 Total users: *${userCount}*\n` +
    `👤 Total admins: *${adminCount}*`
  );
}

module.exports = { buildAdminStats };
