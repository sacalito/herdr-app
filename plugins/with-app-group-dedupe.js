// expo-widgets and expo-share-intent both add group.<bundle id> to the app's entitlements, so it is listed
// twice. Keep each app group once. Mods run last-registered first, so this plugin is listed FIRST in app.json
// to run after the others.
const { withEntitlementsPlist } = require("expo/config-plugins");

module.exports = function withAppGroupDedupe(config) {
  return withEntitlementsPlist(config, (c) => {
    const key = "com.apple.security.application-groups";
    const groups = c.modResults[key];
    if (Array.isArray(groups)) c.modResults[key] = [...new Set(groups)];
    return c;
  });
};
