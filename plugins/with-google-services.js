// Android push (FCM) needs google-services.json, which stays out of this public repo.
// Build with SACHERD_GOOGLE_SERVICES_JSON=/path/to/google-services.json (CI: written from a secret) and this
// sets expo.android.googleServicesFile, so prebuild copies it and applies the Google services Gradle plugin.
// Without the variable (or file) nothing changes and the app builds without FCM.
const fs = require("fs");
const path = require("path");

module.exports = function withGoogleServices(config) {
  const file = process.env.SACHERD_GOOGLE_SERVICES_JSON;
  if (!file) return config;
  const abs = path.resolve(file);
  if (!fs.existsSync(abs)) {
    console.warn(`[with-google-services] SACHERD_GOOGLE_SERVICES_JSON=${file} not found: building without FCM`);
    return config;
  }
  config.android = { ...config.android, googleServicesFile: abs };
  return config;
};
