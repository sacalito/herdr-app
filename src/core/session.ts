// One host: connection, reconnects, the live World, and every HerdrSession call.
//
// Error convention with the native SSH module (modules/sacherd-ssh), for `Connect` and the
// transport's onClose reason:
//   "auth: <why>"    the host refused the key (or passphrase): never retried, state "failed"
//   "hostkey: <why>" the host key is not the one saved in the profile: never retried, state "failed"
//   anything else    network / remote command trouble: reconnect with backoff (state "reconnecting")
// A close before herdr-core answered hello counts the same way. The session also refuses a
// ConnectResult whose hostKey differs from profile.hostKey ("hostkey: changed").
import type {
  ChatFeed,
  Connect,
  FileEntry,
  HerdrSession,
  LayoutCommand,
  MachineLoad,
  Profile,
  ProfileSecrets,
  SessionState,
  TermStream,
  World,
} from "./contract";
import { HcClient, HcError, type Channel } from "./hc";
import { WorldBuilder, EMPTY_WORLD } from "./world-builder";
import { runLayout } from "./layout";
import { AgentChat } from "./chat";
import { base64Encode, utf8Encode } from "./bytes";
import * as files from "./files";

/** Waits between reconnect attempts, in ms (the last one repeats). */
export const BACKOFF_MS = [1_000, 2_000, 4_000, 8_000, 15_000, 30_000];
/** terminal.put takes at most 8 MB */
const PUT_MAX = 8 * 1024 * 1024;

export const isFatal = (reason: string) => /^(auth|hostkey):/i.test(reason.trim());

export type SessionExtras = {
  /** SHA256:... host key of the current connection (save it in the profile on first connect) */
  readonly hostKey: string | null;
  /** the World refreshes by itself; this asks now */
  refresh(): void;
};

export function createSession(profile: Profile, secrets: ProfileSecrets, connect: Connect): HerdrSession & SessionExtras {
  return new Session(profile, secrets, connect);
}

class Session implements HerdrSession, SessionExtras {
  state: SessionState = { kind: "connecting" };
  hostKey: string | null = null;
  private hc: HcClient | null = null;
  private builder: WorldBuilder;
  private listeners = new Set<() => void>();
  private feeds = new Set<AgentChat>();
  private attempt = 0;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private ended = false;

  constructor(
    private profile: Profile,
    private secrets: ProfileSecrets,
    private connectFn: Connect,
  ) {
    this.builder = new WorldBuilder(() => {
      this.emit();
      for (const f of this.feeds) f.poke();
    });
    this.dial();
  }

  get world(): World {
    return this.builder.current ?? EMPTY_WORLD;
  }

  subscribe(cb: () => void) {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  refresh() {
    this.builder.soon();
  }

  private emit() {
    for (const cb of this.listeners) cb();
  }

  private setState(s: SessionState) {
    this.state = s;
    this.emit();
  }

  private async dial() {
    if (this.ended) return;
    if (this.attempt > 0) this.setState({ kind: "reconnecting", reason: this.lastReason, attempt: this.attempt });
    else this.setState({ kind: "connecting" });
    let hc: HcClient;
    try {
      const r = await this.connectFn(this.profile, this.secrets);
      if (this.ended) {
        r.transport.close();
        return;
      }
      if (this.profile.hostKey && r.hostKey && r.hostKey !== this.profile.hostKey) {
        r.transport.close();
        return this.lost(`hostkey: changed (saved ${this.profile.hostKey}, got ${r.hostKey})`);
      }
      this.hostKey = r.hostKey;
      hc = new HcClient(r.transport);
    } catch (e: any) {
      return this.lost(String(e?.message ?? e));
    }
    this.hc = hc;
    hc.closed.then((why) => {
      if (this.hc !== hc) return;
      this.hc = null;
      this.builder.detach();
      this.lost(why);
    });
    try {
      const hello = await hc.ready;
      if (this.ended || this.hc !== hc) return;
      this.attempt = 0;
      this.setState({ kind: "connected", version: hello.version });
      await this.builder.attach(hc);
    } catch {
      // closed before hello: hc.closed handles it
    }
  }

  private lastReason = "";

  private lost(reason: string) {
    if (this.ended) return;
    this.lastReason = reason;
    if (isFatal(reason)) {
      this.setState({ kind: "failed", reason });
      return;
    }
    this.attempt++;
    this.setState({ kind: "reconnecting", reason, attempt: this.attempt });
    const wait = BACKOFF_MS[Math.min(this.attempt - 1, BACKOFF_MS.length - 1)]!;
    if (this.retry) clearTimeout(this.retry);
    this.retry = setTimeout(() => {
      this.retry = null;
      this.dial();
    }, wait);
  }

  private need(): HcClient {
    const hc = this.hc;
    if (!hc?.alive || this.state.kind !== "connected") throw new HcError("closed", "not connected to herdr-core");
    return hc;
  }

  async do(cmd: LayoutCommand): Promise<void> {
    await runLayout(this.need(), cmd, this.world);
    this.builder.soon();
  }

  chat(address: string): ChatFeed {
    const feed = new AgentChat(address, {
      hc: () => (this.hc?.alive ? this.hc : null),
      terminal: (a) => this.builder.terminal(a),
    });
    this.feeds.add(feed);
    const close = feed.close.bind(feed);
    feed.close = () => {
      this.feeds.delete(feed);
      close();
    };
    return feed;
  }

  async send(address: string, text: string): Promise<void> {
    // hc waits for the person's draft (up to 60 s) and ~3 s of quiet before it types
    await this.need().call("terminal.send", { terminal: address, text }, { timeoutMs: 120_000 });
    this.builder.soon();
  }

  async keys(address: string, keys: string[]): Promise<void> {
    await this.need().call("terminal.keys", { terminal: address, keys }, { timeoutMs: 30_000 });
    this.builder.soon();
  }

  async interrupt(address: string): Promise<void> {
    await this.need().call("terminal.interrupt", { terminal: address }, { timeoutMs: 30_000 });
    this.builder.soon();
  }

  async put(address: string, name: string, bytes: Uint8Array): Promise<string> {
    if (bytes.length > PUT_MAX) throw new Error("files beside a terminal are at most 8 MB");
    const r = await this.need().call<{ path: string }>("terminal.put", { terminal: address, name, data: base64Encode(bytes) }, { timeoutMs: 120_000 });
    return r.path;
  }

  async read(address: string, lines = 0): Promise<string> {
    const r = await this.need().call<{ text: string }>("terminal.read", { terminal: address, lines }, { timeoutMs: 30_000 });
    return r.text ?? "";
  }

  async attach(address: string, opts: { cols: number; rows: number; history?: number }): Promise<TermStream> {
    const hc = this.need();
    const dataCbs: ((b: Uint8Array) => void)[] = [];
    const closeCbs: ((r: string) => void)[] = [];
    // output before the UI registered (the history replay comes at once) is held for it
    let held: Uint8Array[] | null = [];
    let closedWith: string | null = null;
    let ch: Channel | null = null;
    const { channel } = await hc.open(
      "terminal.attach",
      { terminal: address, cols: opts.cols, rows: opts.rows, history: Math.min(10_000, Math.max(0, Math.floor(opts.history ?? 500))) },
      {
        onData: (b) => {
          if (held) held.push(b);
          else for (const cb of dataCbs) cb(b);
        },
        onClose: (reason) => {
          const code = typeof reason?.exit_code === "number" ? reason.exit_code : null;
          closedWith = code === null ? String(reason?.reason ?? "detached") : `exit ${code}`;
          for (const cb of closeCbs) cb(closedWith);
        },
      },
    );
    ch = channel;
    return {
      onData(cb) {
        dataCbs.push(cb);
        if (held) {
          const h = held;
          held = null;
          for (const b of h) cb(b);
        }
      },
      onClose(cb) {
        closeCbs.push(cb);
        if (closedWith !== null) cb(closedWith);
      },
      write: (bytes) => ch!.write(typeof bytes === "string" ? utf8Encode(bytes) : bytes),
      resize: (cols, rows) => {
        if (cols > 0 && rows > 0) ch!.resize(cols, rows);
      },
      focus: (on) => ch!.focus(on),
      close: () => ch!.close(),
    };
  }

  async machineAdd(target: string, name?: string): Promise<void> {
    await files.machineAdd(this.need(), target, name);
    this.builder.soon();
  }

  async machineRename(name: string, to: string): Promise<void> {
    await this.need().call("machine.rename", { machine: name, new_name: to });
    this.builder.soon();
  }

  async machineRemove(name: string): Promise<void> {
    await this.need().call("machine.rm", { machine: name });
    this.builder.soon();
  }

  hubPublicKey(): Promise<string> {
    return files.hubPublicKey(this.need());
  }

  machineLoad(machine: string | null): Promise<MachineLoad> {
    return files.machineLoad(this.need(), machine);
  }

  ls(machine: string | null, path: string): Promise<FileEntry[]> {
    return files.ls(this.need(), machine, path);
  }

  readFile(machine: string | null, path: string, opts?: { offset?: number; length?: number }): Promise<Uint8Array> {
    return files.readFile(this.need(), machine, path, opts);
  }

  fileSize(machine: string | null, path: string): Promise<number> {
    return files.fileSize(this.need(), machine, path);
  }

  upload(machine: string | null, dir: string, name: string, bytes: Uint8Array, onProgress?: (sent: number) => void): Promise<string> {
    return files.upload(this.need(), machine, dir, name, bytes, onProgress);
  }

  remove(machine: string | null, path: string): Promise<void> {
    return files.remove(this.need(), machine, path);
  }

  zip(machine: string | null, path: string): Promise<string> {
    return files.zip(this.need(), machine, path);
  }

  close() {
    if (this.ended) return;
    this.ended = true;
    if (this.retry) clearTimeout(this.retry);
    for (const f of [...this.feeds]) f.close();
    this.builder.stop();
    const hc = this.hc;
    this.hc = null;
    hc?.close();
    this.setState({ kind: "closed" });
    this.listeners.clear();
  }
}
