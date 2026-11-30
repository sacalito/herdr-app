// @expo/fingerprint (the OTA runtime version, CLAUDE.md -> OTA updates): the code signing certificate is part of
// the runtime, so a new cert means a new native build instead of updates the installed apps would reject.
/** @type {import('expo/fingerprint').Config} */
const config = {
  extraSources: [{ type: "file", filePath: "certs/certificate.pem", reasons: ["codeSigningCertificate"] }],
};
module.exports = config;
