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

export const DEFAULT_COMMAND = "hc connect";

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

/** What the agent is waiting on, read from its screen while its status is "blocked". */
export type ChatPrompt = {
  question: string;
  /** each option = the keys that pick it (terminal.keys names: "1", "enter", "esc", "down") */
  options: { label: string; keys: string[] }[];
};

export interface ChatFeed {
  readonly messages: ChatMessage[];
  /** null when there is no transcript (not Claude Code, or not found yet) */
  readonly available: boolean;
  readonly prompt: ChatPrompt | null;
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
  | { command: "agent.unread"; args: { terminal: string } };

export interface HerdrSession {
  readonly state: SessionState;
  readonly world: World;
  /** fires on any change of state or world */
  subscribe(cb: () => void): () => void;

  do(cmd: LayoutCommand): Promise<void>;

  chat(address: string): ChatFeed;
  /** paste + Enter (terminal.send) */
  send(address: string, text: string): Promise<void>;
  /** named keys (terminal.keys): "enter", "esc", "up", "ctrl+c", "1" */
  keys(address: string, keys: string[]): Promise<void>;
  interrupt(address: string): Promise<void>;
  /** a file beside the terminal (terminal.put); resolves the path it landed at */
  put(address: string, name: string, bytes: Uint8Array): Promise<string>;
  /** screen + history as text (terminal.read) */
  read(address: string, lines?: number): Promise<string>;

  attach(address: string, opts: { cols: number; rows: number; history?: number }): Promise<TermStream>;

  machineAdd(target: string, name?: string): Promise<void>;
  machineRename(name: string, to: string): Promise<void>;
  machineRemove(name: string): Promise<void>;

  close(): void;
}
