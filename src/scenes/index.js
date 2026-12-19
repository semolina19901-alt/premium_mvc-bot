const addAdminScene    = require('./addAdmin');
const removeAdminScene = require('./removeAdmin');
const broadcastScene   = require('./broadcast');
const editPackageScene = require('./editPackage');
const giftMediaScene   = require('./giftMedia');

module.exports = [
  addAdminScene,
  removeAdminScene,
  broadcastScene,
  editPackageScene,
  giftMediaScene,
];
