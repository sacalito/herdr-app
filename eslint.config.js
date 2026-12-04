// https://docs.expo.dev/guides/using-eslint/
const { defineConfig } = require('eslint/config');
const expoConfig = require('eslint-config-expo/flat');

module.exports = defineConfig([
  expoConfig,
  {
    ignores: ['dist/*', 'mac/**'], // mac/ = the native Mac app (Rust), its own checks
  },
  {
    // release and build scripts run under Node / Bun, not in the app: Node globals, any env var
    files: ['tools/**/*.{js,mjs,cjs,ts}'],
    languageOptions: { globals: { Buffer: 'readonly', process: 'readonly', __dirname: 'readonly', __filename: 'readonly' } },
    rules: { 'expo/no-dynamic-env-var': 'off' },
  },
]);
