# herdr-app = Sac Herd

Native iOS + Android app for herdr-core, named **Sac Herd** (store and home screen; `sacherd` in bundle ID,
scheme, file names). Never "Herdr" or its logo in the app name or icon: they belong to the Herdr team. What it is and how it works: `README.md`.

## Rules for this repo
- 🚨 **Public repo: nothing private, ever.** No keys, tokens, `.env`, hostnames, IPs, emails, account IDs or
  personal notes. Host, SSH key and Cloudflare service token are entered in the app and kept on the phone only
  (Keychain / Keystore). Examples use `server-1`, `user@host`, `herdr.example.com`.
- No bloat. The app talks to herdr-core only (SSH -> `hc connect`); no server of its own.
- Look = the Herdr app's, like herdr-web (`~/github/sacalito/herdr-web`): reuse its themes, icons and
  TypeScript (`server/hc/connection.ts`, `server/herdr.ts`, `server/layout.ts`) instead of rewriting them.
