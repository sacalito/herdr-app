// The contract between the parts of Sac Herd. UI (src/app, src/ui), the herdr-core client (src/core)
// and the native SSH module (modules/sacherd-ssh) only meet through these types.
// Change it only together with every side that uses it.

import type { World } from "./world";

export type * from "./world";

// ---------------------------------------------------------------------------------------------
// Connection settings, entered in the app, kept on the phone only.

/** Saved in the clear (expo-secure-store too, but nothing secret in it). */
export type Profile = {
  id: string;
  /** what the user calls this host, e.g. "home" */
  name: string;
  host: string;
  port: number;
  user: string;
  /** run on the host after login; speaks herdr-core's protocol on stdin/stdout */
  command: string; // default "hc connect"
  /** "ssh" = plain TCP; "cloudflare" = SSH inside wss://<cfHostname> through Cloudflare Access */
  transport: "ssh" | "cloudflare";
  cfHostname?: string;
  /** host key fingerprint seen on first connect (SHA256:...), checked on every later one */
  hostKey?: string;
};

/** Secret: expo-secure-store, behind Face ID / fingerprint. */
export type ProfileSecrets = {
  /** OpenSSH private key text (-----BEGIN OPENSSH PRIVATE KEY-----) */
  privateKey: string;
  passphrase?: string;
  cfClientId?: string;
  cfClientSecret?: string;
};

/** herdr-web's Docker container (the usual hub); a plain host with hc installed uses "hc connect" */
export const DEFAULT_COMMAND = "docker exec -i herdr-web herdr-core connect";

// ---------------------------------------------------------------------------------------------
// Transport: a byte pipe to `hc connect` on the host. Native module modules/sacherd-ssh makes one.

export interface ByteTransport {
  write(bytes: Uint8Array): void;
  /** called for every chunk the remote command writes to stdout */
  onData(cb: (bytes: Uint8Array) => void): void;
  /** called once: the pipe ended (reason = why, for the UI) */
  onClose(cb: (reason: string) => void): void;
  close(): void;
}

export type ConnectResult = {
  transport: ByteTransport;
  /** SHA256:... of the host key this connection saw */
  hostKey: string;
};

export type Connect = (profile: Profile, secrets: ProfileSecrets) => Promise<ConnectResult>;

// ---------------------------------------------------------------------------------------------
// Chat: an agent's conversation, read from its own transcript (Claude Code .jsonl).

export type ChatBlock =
  | { kind: "text"; text: string } // markdown
  | { kind: "thinking"; text: string }
  | {
      kind: "tool";
      id: string;
      name: string; // Bash, Read, Edit, ...
      /** one line for the collapsed row: the command, the file, the pattern */
      summary: string;
      input: unknown;
      /** filled when its result arrives */
      result?: { text: string; isError: boolean };
    }
  | { kind: "image"; mediaType: string; base64?: string };

export type ChatMessage = {
  id: string;
  role: "user" | "assistant" | "system";
  /** ms epoch */
  time: number;
  blocks: ChatBlock[];
};

/** A past Claude Code session of an agent's folder (for the resume picker). */
export type PastSession = {
  id: string;
  /** Claude Code's own title for it (ai-title), else the first prompt */
  title: string;
  /** the last thing the user asked in it */
  lastPrompt?: string;
  /** ms epoch of the last write */
  mtime: number;
  /** user + assistant messages in it */
  messages?: number;
  /** the session the agent is in right now */
  current?: boolean;
};

/** What a working agent shows on its screen right now. */
export type ChatActivity = {
  /** the verb / status text, e.g. "Herding…", "Running tests…" */
  line: string;
  /** as the agent prints it, e.g. "13s", "1m 05s" */
  elapsed?: string;
  /** the rest, e.g. "↓ 1.3k tokens" */
  detail?: string;
  /** the tool running now, when the screen shows one (e.g. "Bash(npm test)") */
  tool?: string;
};

/** What the agent is waiting on, read from its screen while its status is "blocked". */
export type ChatPrompt = {
  question: string;
  /** each option = the keys that pick it (terminal.keys names: "1", "enter", "esc", "down") */
  options: { label: string; keys: string[] }[];
};

export interface ChatFeed {
  readonly messages: ChatMessage[];
  /** true until the first read finished (transcript found and its last messages parsed, or known missing):
   *  the UI shows a loader, never "no chat", while this is true */
  readonly loading: boolean;
  /** true while older messages still load in the background after the first (fast) paint */
  readonly backfilling?: boolean;
  /** false when there is no transcript (not Claude Code / Codex, or not found yet) */
  readonly available: boolean;
  readonly prompt: ChatPrompt | null;
  /** while the agent works: its live status line read from its screen (Claude Code's spinner line, Codex's
   *  "Working" line), e.g. { line: "Herding…", elapsed: "13s", detail: "↓ 1.3k tokens" }; null when not working */
  readonly activity: ChatActivity | null;
  /** fires on any change of messages / prompt / available */
  subscribe(cb: () => void): () => void;
  /** older messages; resolves false when there are no more */
  loadEarlier(): Promise<boolean>;
  close(): void;
}

// ---------------------------------------------------------------------------------------------
// Terminal stream (terminal.attach).

export interface TermStream {
  /** program output, raw bytes for xterm.js; the first chunk is the history replay */
  onData(cb: (bytes: Uint8Array) => void): void;
  onClose(cb: (reason: string) => void): void;
  /** keys typed, raw bytes */
  write(bytes: Uint8Array | string): void;
  resize(cols: number, rows: number): void;
  focus(on: boolean): void;
  close(): void;
}

// ---------------------------------------------------------------------------------------------
// Session: everything the UI needs from one host. src/core makes the real one; src/core/mock.ts a fake one.

export type SessionState =
  | { kind: "connecting" }
  | { kind: "connected"; version: string }
  | { kind: "reconnecting"; reason: string; attempt: number }
  | { kind: "failed"; reason: string } // wrong key, host key changed, refused: no retry
  | { kind: "closed" };

/** herdr-web's /api/do commands (server/layout.ts), same names and args. */
export type LayoutCommand =
  | { command: "space.new"; args: { machine: string | null } }
  | { command: "tab.new"; args: { space: string } }
  | { command: "tab.close"; args: { id: string } }
  | { command: "space.rename"; args: { id: string; name: string } }
  | { command: "tab.rename"; args: { id: string; name: string } }
  | { command: "agent.unread"; args: { terminal: string } }
  | { command: "space.move"; args: { id: string; to: number } }
  | { command: "tab.move"; args: { id: string; to: number } }
  | { command: "pane.swap"; args: { pane: string; target: string } };

/** One row of a folder listing (herdr-web server/files.ts). */
export type FileEntry = {
  name: string;
  /** absolute path on its machine */
  path: string;
  dir: boolean;
  size: number;
  /** ms epoch */
  mtime: number;
  link?: boolean;
};

/** A machine's load (herdr-web /api/load): percent 0-100, disk = the fullest /dev/* filesystem. */
export type MachineLoad = { cpu: number; mem: number; disk: number };

export interface HerdrSession {
  readonly state: SessionState;
  readonly world: World;
  /** SHA256:... host key seen by the current connection; the UI saves it to Profile.hostKey on first connect */
  readonly hostKey?: string | null;
  /** fires on any change of state or world */
  subscribe(cb: () => void): () => void;

  do(cmd: LayoutCommand): Promise<void>;

  chat(address: string): ChatFeed;
  /** paste + Enter (terminal.send) */
  send(address: string, text: string): Promise<void>;
  /** named keys (terminal.keys): "enter", "esc", "up", "ctrl+c", "1" */
  keys(address: string, keys: string[]): Promise<void>;
  interrupt(address: string): Promise<void>;
  /** past sessions of this agent's folder on its machine, newest first (Claude Code; [] when unknown) */
  sessions(address: string): Promise<PastSession[]>;
  /** switch the agent to that session (`/resume <id>`); its ChatFeed follows within ~1 s */
  resume(address: string, sessionId: string): Promise<void>;
  /** a file beside the terminal (terminal.put); resolves the path it landed at */
  put(address: string, name: string, bytes: Uint8Array): Promise<string>;
  /** screen + history as text (terminal.read) */
  read(address: string, lines?: number): Promise<string>;

  attach(address: string, opts: { cols: number; rows: number; history?: number }): Promise<TermStream>;

  machineAdd(target: string, name?: string): Promise<void>;
  machineRename(name: string, to: string): Promise<void>;
  machineRemove(name: string): Promise<void>;
  /** the hub's own ssh public key, to authorize on a machine before machineAdd */
  hubPublicKey(): Promise<string>;
  /** machine = null: the hub itself */
  machineLoad(machine: string | null): Promise<MachineLoad>;

  // Files on a machine (herdr-web files panel). Big files go in pieces: read/write with offset.
  ls(machine: string | null, path: string): Promise<FileEntry[]>;
  readFile(machine: string | null, path: string, opts?: { offset?: number; length?: number }): Promise<Uint8Array>;
  fileSize(machine: string | null, path: string): Promise<number>;
  /** into a folder; never overwrites (name-2.ext on a clash); resolves the final path. onProgress = bytes sent */
  upload(machine: string | null, dir: string, name: string, bytes: Uint8Array, onProgress?: (sent: number) => void): Promise<string>;
  /** asks nothing: the UI asks first. Refuses "/" and top-level folders */
  remove(machine: string | null, path: string): Promise<void>;
  /** zips a folder on its machine; resolves the zip's path (then readFile it) */
  zip(machine: string | null, path: string): Promise<string>;

  close(): void;
}
