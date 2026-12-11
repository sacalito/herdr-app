# Sac Herd

Native iOS and Android app, a client for [herdr-core](https://herdr.dev/core): your machines, spaces and coding
agents, with a live terminal view and a chat view of each agent (Claude Code, Codex). For Macs there is a native app,
**Sac Herd for Mac** ([`mac/`](mac/), built on the open-source Herdr desktop app): a DMG from
[sacherd.sacal.dev/mac/download](https://sacherd.sacal.dev/mac/download) that updates itself.
The same desktop app runs on **Linux** (Ubuntu 24.04+ / Debian 13+, amd64 and arm64) from an apt repository:

```sh
sudo install -d /etc/apt/keyrings
sudo curl -fsSL https://sacherd.sacal.dev/apt/sacherd.gpg -o /etc/apt/keyrings/sacherd.gpg
echo "deb [signed-by=/etc/apt/keyrings/sacherd.gpg] https://sacherd.sacal.dev/apt stable main" | sudo tee /etc/apt/sources.list.d/sacherd.list
sudo apt update && sudo apt install sacherd
```

Or in one line, which also adds herdr-core and an hourly timer that upgrades Sac Herd only: `curl -fsSL https://sacal.dev/sacherd | bash`
(on a Mac the same line installs Sac Herd for Mac). It needs herdr-core on the machine and a Vulkan driver.

> Unofficial. Not made by or affiliated with the Herdr team. Herdr, its name and logo belong to them.

Website: [sacherd.sacal.dev](https://sacherd.sacal.dev) · [Privacy policy](https://sacherd.sacal.dev/privacy) · [Support](https://sacherd.sacal.dev/support) · [Terms](https://sacherd.sacal.dev/terms)

Status: in daily use. TestFlight (iPhone, iPad), APK and Google Play internal testing, with
over-the-air updates; App Store release pending review.

## Works with herdr-web

Sac Herd and [herdr-web](https://github.com/sacalito/herdr-web) (the web UI) are built to work together on one hub:

- herdr-web runs on the hub (Docker, herdr-core inside). Sac Herd connects to that same core
  (`docker exec -i herdr-web herdr-core connect`) and shows the same machines, spaces, tabs and live terminals.
- **Push notifications** come from herdr-web: the app writes its device token to the hub's `sacherd-push`
  document and herdr-web sends Needs you / Done (APNs, FCM), also when the app is closed.
- Same look: the app reuses herdr-web's themes, icons and code.

Each one also works alone; without herdr-web the app has no push.

## How it works

The app talks to herdr-core directly. No server of its own:

```
phone ──ssh (your key)──> host ── hc connect ──> herdr-core ──> your machines
```

- One **host** runs herdr-core with your machines added (`hc machine add`). The app opens SSH to it and runs
  `hc connect` (or any command you set, e.g. `docker exec -i herdr-web herdr-core connect`), then speaks the
  herdr-core protocol. herdr-core reaches every other machine for it.
- **Two ways to reach the host:**
  - Plain SSH (LAN, VPN, Twingate, Tailscale...).
  - Cloudflare Tunnel + Access: an `ssh://` route with a Service Auth policy. The app opens
    `wss://<hostname>` with `Cf-Access-Client-Id` / `Cf-Access-Client-Secret` and carries SSH inside it, like
    `cloudflared access ssh --service-token-id ... --service-token-secret ...`.
- **Chat view** reads the agent's own transcript on its machine (Claude Code: `~/.claude/sessions/<pid>.json`
  -> `~/.claude/projects/<dir>/<session>.jsonl`) and sends with `terminal.send`, `terminal.keys`, `terminal.interrupt`.
  It is local first: each conversation is kept on the phone, a chat opens from that copy at once, and only what
  the agent wrote since is read, when herdr-core says its terminal changed. Messages written offline wait on the
  phone and go out on reconnect. The live answer comes from a watch-only `terminal.attach` (never types or
  resizes), only while the chat is on screen.
- **Terminal view**: xterm.js over `terminal.attach`. Each terminal's last screen is kept on the phone and shown at once when it opens, until the
  history replay is in.
- **Chat <-> terminal draft**: while a Claude Code chat is open, what is typed in the message box goes into the
  agent's input box (typed as keys, 400 ms after the last key) and what is typed in the terminal becomes the draft;
  whoever typed last wins. Sending presses Enter when the box already holds the message.

## Updates

New app code (JavaScript only) arrives over the air from [sacherd.sacal.dev/updates](https://sacherd.sacal.dev),
signed: the app checks at start, downloads in the background and uses it at the next start. Changes to native
code ship as a new App Store / APK build. The update check sends only what every Expo update client sends
(platform, runtime version, the running update's id), nothing about you or your hosts.

## Your settings stay on your phone

The app asks for everything at setup and keeps it only on the device. Your SSH private key (imported or
generated in the app) and the Cloudflare service token are in the iOS Keychain / Android Keystore, behind
Face ID / fingerprint, for this device only. Host, port, user, the command to run and your preferences are files
in the app's own storage, like the copies of your conversations (for the instant chat), messages waiting to be
sent and downloaded files. Nothing is built into the app or sent anywhere else; removing a host removes all of it.

Lock the key to the API on the host (`~/.ssh/authorized_keys`):

```
command="hc connect",restrict ssh-ed25519 AAAA... phone
```

Note: the herdr-core API can run commands on every machine added to it. Treat this key like a root key.

## License

Apache-2.0
