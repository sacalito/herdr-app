// ChatFeed: an agent's conversation, read from its own transcript on its machine (hc machine.exec),
// followed by polling for new bytes, plus the question it is blocked on (read from its screen).
//
// Claude Code: the terminal's foreground pid -> ~/.claude/sessions/<pid>.json ({sessionId, cwd})
//   -> ~/.claude/projects/<cwd, every non-alphanumeric char as "-">/<sessionId>.jsonl
//   (else any ~/.claude/projects/*/<sessionId>.jsonl: Claude Code shortens very long folder names).
// Codex (a heuristic: codex names no pid anywhere): the rollout file the codex process or a child holds
//   open (/proc/<pid>/fd), else among ~/.codex/sessions/**/rollout-*.jsonl written since the process
//   started (ps etimes, GNU find), the newest one with a user message whose session_meta cwd is the
//   terminal's folder, else the newest with a user message, else the newest. Two codex processes on
//   one machine can be mixed up, and an empty /new session shows the previous one.
// Reading: the last ~200 messages first (backwards in 1 MB pieces), then only the new bytes
// (`tail -c +N`). Watched (the UI subscribed): every second while the agent works, every 3 s
// otherwise. Unwatched (preloaded): every 8 s while it works, else only when its terminal changed
// (status, turn, title) or every 3 min, keeping the newest 300 messages. loadEarlier() goes back a
// page at a time. A new session in the same terminal (/clear, a restart) starts the feed over.
// The screen is read (terminal.read) for a blocked agent's question, and for a watched working agent's
// live status line (`activity`, about every second); never for unwatched working agents.
import type { ChatActivity, ChatFeed, ChatMessage, ChatPrompt } from "./contract";
import type { HcClient } from "./hc";
import { base64Decode, b64text, concat, utf8Decode } from "./bytes";
import { Transcript, parseLines } from "./transcript";
import { parseActivity, parsePrompt, parseResumePicker } from "./prompt";
import { machineOf, programOf, statusOf, type HcTerminal } from "./world-builder";

/** first paint: this much of the file's end, extended (backwards) until it holds 2 messages */
const FIRST_TAIL = 48 * 1024;
const FIRST_MIN_MESSAGES = 2;
/** then the background backfill: growing pieces back to this many messages (or the file start) */
export const FIRST_MESSAGES = 300;
const BACKFILL_FIRST_PIECE = 256 * 1024;
const BACKFILL_MAX_PIECE = 4 * 1024 * 1024;
const MAX_BACKFILL_READ = 64 * 1024 * 1024;
/** an unwatched feed keeps only the newest messages (loadEarlier pages back again when watched) */
export const KEEP_MESSAGES = 300;
const PAGE_MESSAGES = 100;
/** bytes per read (hc exec output is capped at 8 MB) */
const CHUNK = 1024 * 1024;
/** a transcript line longer than this (a huge pasted image) is dropped */
const MAX_LINE = 16 * 1024 * 1024;
const MAX_FIRST_READ = 8 * 1024 * 1024;
const MAX_PAGE_READ = 24 * 1024 * 1024;
/** watched (the UI subscribed): working / blocked agents, others */
const WATCHED_FAST_MS = 1_000;
const WATCHED_MS = 2_000;
/** unwatched: working agents; blocked; idle / done ones are read only when their terminal changed */
const BG_WORKING_MS = 8_000;
const BG_BLOCKED_MS = 10_000;
const BG_IDLE_MS = 20_000;
/** an unwatched idle agent whose terminal did not change is still read this often */
const BG_SAFETY_MS = 180_000;
/** the transcript is located again every this many reads (Claude's sessionId is also checked on every read) */
const RESOLVE_EVERY = 10;
/** after a slash command (/clear, /new...): read every 500 ms for up to 10 s, until the session changes */
const BURST_MS = 500;
const BURST_FOR_MS = 10_000;

/** Runs hc calls at most `max` at a time; urgent ones (a watched feed) jump the queue. */
export class Limiter {
  private running = 0;
  private queue: { fn: () => void; urgent: boolean }[] = [];
  /** calls started, for measuring */
  started = 0;
  constructor(readonly max = 3) {}
  run<T>(fn: () => Promise<T>, urgent = false): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const go = () => {
        this.running++;
        this.started++;
        fn()
          .then(resolve, reject)
          .finally(() => {
            this.running--;
            this.queue.shift()?.fn();
          });
      };
      if (this.running < this.max) go();
      else if (urgent) {
        const i = this.queue.findIndex((q) => !q.urgent);
        this.queue.splice(i < 0 ? this.queue.length : i, 0, { fn: go, urgent });
      } else this.queue.push({ fn: go, urgent });
    });
  }
}

export type ChatDeps = {
  /** the live connection, null while reconnecting */
  hc: () => HcClient | null;
  /** the terminal as the last terminal.list saw it */
  terminal: (address: string) => HcTerminal | undefined;
  /** shared by every feed of a session (default: no limit) */
  limiter?: Limiter;
};

type Found = { format: "claude" | "codex"; path: string; size: number };

const on = (m: string | null) => (m ? { on: m } : {});

/** One exec: the Claude session file of the first pid that has one -> its transcript path + size. */
const CLAUDE_FIND = String.raw`s=""; for p in "$@"; do [ -f "$HOME/.claude/sessions/$p.json" ] && { s="$HOME/.claude/sessions/$p.json"; break; }; done
[ -n "$s" ] || exit 3
sid=$(sed -n 's/.*"sessionId" *: *"\([A-Za-z0-9_-]*\)".*/\1/p' "$s" | head -n 1)
[ -n "$sid" ] || exit 3
f=$(ls -t "$HOME"/.claude/projects/*/"$sid".jsonl 2>/dev/null | head -n 1)
[ -n "$f" ] || exit 3
printf '%s\n' "$f"; wc -c < "$f"`;
const CODEX_FIND = String.raw`cwd="$1"; pin="$2"; shift 2
d="$HOME/.codex/sessions"
# a file picked after a /new stays until a newer one appears
if [ -n "$pin" ] && [ -f "$pin" ] && [ -z "$(find "$d" -name 'rollout-*.jsonl' -newer "$pin" 2>/dev/null | head -n 1)" ]; then printf '%s
' "$pin"; wc -c < "$pin"; exit 0; fi
for p in "$@"; do for c in "$p" $(pgrep -P "$p" 2>/dev/null); do
  for fd in /proc/"$c"/fd/*; do l=$(readlink "$fd" 2>/dev/null) || continue
    case "$l" in */rollout-*.jsonl) printf '%s\n' "$l"; wc -c < "$l"; exit 0;; esac
  done
done; done
[ -d "$d" ] || exit 3
e=$(ps -o etimes= -p "$1" 2>/dev/null | tr -d ' ')
if [ -n "$e" ]; then list=$(find "$d" -name 'rollout-*.jsonl' -newermt "@$(( $(date +%s) - e - 5 ))" 2>/dev/null)
else list=$(find "$d" -name 'rollout-*.jsonl' -mtime -2 2>/dev/null); fi
[ -n "$list" ] || exit 3
best=""; talk=""
for f in $(ls -t $list); do
  grep -q '"role":"user"' "$f" || continue
  [ -n "$talk" ] || talk="$f"
  head -n 1 "$f" | grep -qF "\"cwd\":\"$cwd\"" && { best="$f"; break; }
done
[ -n "$best" ] || best="$talk"
[ -n "$best" ] || best=$(ls -t $list | head -n 1)
printf '%s\n' "$best"; wc -c < "$best"`;
const READ_RANGE = `tail -c +"$2" "$1" | head -c "$3"`;
/**
 * Every read: line 1 = the sessionId in ~/.claude/sessions/<pid>.json of the first pid that has one
 * (empty for Codex: no pids given), line 2 = the file's size (-1: not written yet), then the new bytes.
 */
const READ_NEW = String.raw`f="$1"; from="$2"; max="$3"; shift 3
sid=""; for p in "$@"; do s="$HOME/.claude/sessions/$p.json"; [ -f "$s" ] && { sid=$(sed -n 's/.*"sessionId" *: *"\([A-Za-z0-9_-]*\)".*/\1/p' "$s" | head -n 1); break; }; done
printf '%s
' "$sid"
if [ -f "$f" ]; then wc -c < "$f" && tail -c +"$from" "$f" | head -c "$max"; else echo -1; fi`;
/** Codex after a /new: the newest rollout file written since the command (this folder's first). */
const CODEX_SINCE = String.raw`cwd="$1"; since="$2"
list=$(find "$HOME/.codex/sessions" -name 'rollout-*.jsonl' -newermt "@$since" 2>/dev/null)
[ -n "$list" ] || exit 3
best=""
for f in $(ls -t $list); do head -n 1 "$f" | grep -qF ""cwd":"$cwd"" && { best="$f"; break; }; done
[ -n "$best" ] || best=$(ls -t $list | head -n 1)
printf '%s
' "$best"; wc -c < "$best"`;

function snapshot(m: ChatMessage): ChatMessage {
  return { ...m, blocks: m.blocks.map((b) => (b.kind === "tool" ? { ...b, result: b.result && { ...b.result } } : b)) };
}

/** What changes in a terminal when its agent writes to its transcript. */
const signature = (t: HcTerminal | undefined) => (t ? [t.status?.state, t.status_ms, t.turn, t.foreground?.pid, t.title].join("|") : "");

/**
 * One agent's chat. A session keeps one per agent (preloaded, shared by every view of it): it reads
 * fast while someone is subscribed, slowly otherwise, and is disposed when the terminal goes away.
 */
export class AgentChat implements ChatFeed {
  messages: ChatMessage[] = [];
  available = false;
  loading = true;
  prompt: ChatPrompt | null = null;
  activity: ChatActivity | null = null;

  private listeners = new Set<() => void>();
  private cache = new Map<string, ChatMessage>();
  private transcript: Transcript | null = null;
  private found: Found | null = null;
  private pids = "";
  /** bytes [low, end) of the file are parsed; both are line starts */
  private low = 0;
  private end = 0;
  /** read before `low`, not parsed yet (its first line may have begun earlier) */
  private head: Uint8Array = new Uint8Array(0);
  /** read from `end`, an unfinished line; `next` = where the next read starts */
  private tail: Uint8Array = new Uint8Array(0);
  private next = 0;
  /** inside a line longer than MAX_LINE: dropped */
  private skipHead = false;
  private skipTail = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private busy = false;
  private closed = false;
  private polls = 0;
  private failures = 0;
  /** reading fast after a slash command, until this time (ms) or until the session changed */
  private burstUntil = 0;
  /** when that command was sent (s epoch, Codex: files newer than it) */
  private burstSince = 0;
  /** Codex: the file picked after a /new, kept until a newer one appears */
  private pin = "";
  /** the terminal's signature at the last read, and when that was */
  private readSig = "";
  private readAt = 0;
  /** bumped on every start-over, so late answers of the old file are dropped */
  private gen = 0;
  private earlier: Promise<boolean> | null = null;
  /** ticks run one at a time (they move `next` / `end`, or start over) */
  private queue: Promise<unknown> = Promise.resolve();
  /** reading back runs one at a time (backfill and loadEarlier move `low` / `head`) */
  private backQueue: Promise<unknown> = Promise.resolve();
  private backBusy = 0;
  /** true while older messages are still being read in the background after the first paint */
  backfilling = false;

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => {});
    return run;
  }

  private back<T>(fn: () => Promise<T>): Promise<T> {
    this.backBusy++;
    const run = this.backQueue.then(fn, fn).finally(() => this.backBusy--);
    this.backQueue = run.catch(() => {});
    return run;
  }

  constructor(
    readonly address: string,
    private deps: ChatDeps,
  ) {
    this.schedule(0);
  }

  /** someone (the UI) is looking: read fast, keep paged-back history */
  get watched() {
    return this.listeners.size > 0;
  }

  /** the Claude Code transcript followed now (its folder holds the agent's other sessions) */
  get claudeFile(): string | null {
    return this.found?.format === "claude" ? this.found.path : null;
  }

  get disposed() {
    return this.closed;
  }

  subscribe(cb: () => void) {
    const first = !this.listeners.size;
    this.listeners.add(cb);
    if (first) this.poke();
    return () => {
      this.listeners.delete(cb);
      if (!this.listeners.size) {
        this.activity = null; // unwatched: no screen reads
        this.trim();
      }
    };
  }

  /** Stops reading for good (the session calls it when the terminal is gone). */
  close() {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.listeners.clear();
  }

  /** Look now instead of at the next tick. */
  poke() {
    if (!this.closed && !this.busy) this.schedule(0);
  }

  /**
   * A slash command was just sent (/clear, /new, /resume, /compact...): the agent may switch to a
   * new session file. Read every 500 ms for 10 s, or until it did.
   */
  expectSwitch() {
    if (this.closed) return;
    this.burstUntil = Date.now() + BURST_FOR_MS;
    if (!this.burstSince) this.burstSince = Math.floor(Date.now() / 1000) - 1;
    this.poke();
  }

  private get bursting() {
    if (this.burstUntil && Date.now() >= this.burstUntil) {
      this.burstUntil = 0;
      this.burstSince = 0;
    }
    return this.burstUntil > 0;
  }

  /** A world update: read soon when this agent's terminal changed (cheap when it did not). */
  onWorld() {
    if (this.closed || this.busy) return;
    if (signature(this.deps.terminal(this.address)) !== this.readSig) this.schedule(this.watched ? 0 : 300);
  }

  async loadEarlier(): Promise<boolean> {
    if (this.earlier) return this.earlier;
    this.earlier = this.back(async () => {
      const hc = this.deps.hc();
      if (!hc || !this.found || !this.transcript) return this.low > 0;
      const gen = this.gen;
      try {
        await this.readBack(hc, this.transcript.messages.length + PAGE_MESSAGES, MAX_PAGE_READ, gen, { urgent: this.watched, publish: true });
      } catch {}
      if (gen === this.gen) this.emit();
      return this.low > 0;
    }).finally(() => (this.earlier = null));
    return this.earlier;
  }

  private machine() {
    return machineOf(this.address);
  }

  /** hc calls of this feed: through the session's limiter, a watched feed first. */
  private async exec(hc: HcClient, argv: string[], timeout = 20, urgent = this.watched): Promise<{ code: number | null; out: Uint8Array; err: string }> {
    const call = () => hc.call("machine.exec", { argv, ...on(this.machine()), timeout }, { timeoutMs: (timeout + 10) * 1000 });
    const r = this.deps.limiter ? await this.deps.limiter.run(call, urgent) : await call();
    return { code: r.code ?? null, out: base64Decode(r.stdout ?? ""), err: b64text(r.stderr) };
  }

  /** Unwatched: drop all but the newest KEEP_MESSAGES (reading back starts again from there). */
  private trim() {
    // never under a running backfill / loadEarlier: they hold `low` across a read
    if (this.watched || !this.transcript || this.backBusy) return;
    const at = this.transcript.trimTo(KEEP_MESSAGES);
    if (at === null) return;
    this.low = at;
    this.head = new Uint8Array(0);
    this.skipHead = false;
    this.emit();
  }

  private emit() {
    if (this.transcript) {
      const changed = this.transcript.takeChanged();
      const live = new Set<string>();
      const next = this.transcript.messages.map((m) => {
        live.add(m.id);
        const old = this.cache.get(m.id);
        if (old && !changed.has(m.id)) return old;
        const s = snapshot(m);
        this.cache.set(m.id, s);
        return s;
      });
      if (this.cache.size > next.length) for (const id of this.cache.keys()) if (!live.has(id)) this.cache.delete(id);
      this.messages = next;
    } else {
      this.messages = [];
      this.cache.clear();
    }
    for (const cb of this.listeners) cb();
  }

  private schedule(ms: number) {
    if (this.closed) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.tick(), ms);
  }

  private interval(st: string | undefined): number {
    if (this.bursting) return BURST_MS;
    if (this.watched) return st === "working" || st === "blocked" ? WATCHED_FAST_MS : WATCHED_MS;
    return st === "working" ? BG_WORKING_MS : st === "blocked" ? BG_BLOCKED_MS : BG_IDLE_MS;
  }

  private async tick() {
    this.timer = null;
    if (this.closed || this.busy) return;
    const t = this.deps.terminal(this.address);
    const st = t ? statusOf(t) : undefined;
    const sig = signature(t);
    // an unwatched quiet agent whose terminal did not change has written nothing new
    const quiet = !this.bursting && !this.watched && st !== "working" && st !== "blocked" && !this.loading && sig === this.readSig && Date.now() - this.readAt < BG_SAFETY_MS;
    if (quiet) return this.schedule(this.interval(st));
    this.busy = true;
    let done = false;
    try {
      const hc = this.deps.hc();
      if (hc?.alive && t) {
        await this.serial(async () => {
          await this.follow(hc, t);
          await this.checkScreen(hc, t, st);
        });
        this.readSig = sig;
        this.readAt = Date.now();
        done = true;
      }
    } catch {
      // a failed read is tried again next tick
    } finally {
      this.busy = false;
      // the first answer (or three failed tries) ends `loading`
      if (this.loading && (done || ++this.failures >= 3)) {
        this.loading = false;
        this.emit();
      }
      if (!this.watched) this.trim();
      this.schedule(this.interval(st));
    }
  }

  private async follow(hc: HcClient, t: HcTerminal) {
    const pids = [t.foreground?.pid, t.pid].filter((p): p is number => typeof p === "number" && p > 0);
    const pidKey = pids.join(",");
    if (!this.found || pidKey !== this.pids || ++this.polls % RESOLVE_EVERY === 0) {
      this.pids = pidKey;
      const found = await this.locate(hc, t, pids);
      if (!found) {
        if (this.available || this.transcript) {
          this.reset(null);
          this.emit();
        }
        return;
      }
      if (!this.found || found.path !== this.found.path || found.size < this.next) {
        const gen = this.reset(found);
        await this.loadTail(hc, gen);
        return;
      }
    }
    if (this.found?.format === "codex" && this.bursting) {
      const f = await this.exec(hc, ["sh", "-c", CODEX_SINCE, "sh", t.foreground?.cwd ?? t.cwd, String(this.burstSince)]);
      const now = f.code === 0 ? foundOf("codex", f.out) : null;
      if (now && now.path !== this.found.path) return this.switchTo(hc, now);
    }
    const r = await this.readNew(hc, this.gen, pids);
    if (typeof r === "string") {
      // Claude started a new session in this terminal (/clear, /resume...): follow it now
      const dir = this.found!.path.slice(0, this.found!.path.lastIndexOf("/") + 1);
      const f = await this.exec(hc, ["sh", "-c", CLAUDE_FIND, "sh", ...pids.map(String)]);
      const now = (f.code === 0 ? foundOf("claude", f.out) : null) ?? { format: "claude" as const, path: `${dir}${r}.jsonl`, size: 0 };
      return this.switchTo(hc, now);
    }
    if (r) this.emit();
  }

  /** Another file for this terminal: start over on it (empty right after a /clear). `loading` stays as is. */
  private async switchTo(hc: HcClient, found: Found) {
    this.burstUntil = 0;
    this.burstSince = 0;
    if (found.format === "codex") this.pin = found.path;
    this.prompt = null;
    const gen = this.reset(found);
    this.emit();
    await this.loadTail(hc, gen);
  }

  private reset(found: Found | null): number {
    this.gen++;
    this.found = found;
    this.transcript = found ? new Transcript(found.format) : null;
    this.available = !!found;
    this.cache.clear();
    this.low = this.end = this.next = 0;
    this.head = new Uint8Array(0);
    this.tail = new Uint8Array(0);
    this.skipHead = this.skipTail = false;
    this.backfilling = false;
    return this.gen;
  }

  /** Where this terminal's transcript is, or null (not an agent we read, or not written yet). */
  private async locate(hc: HcClient, t: HcTerminal, pids: number[]): Promise<Found | null> {
    const prog = programOf(t)?.key;
    if (prog === "claude") {
      if (!pids.length) return null;
      const f = await this.exec(hc, ["sh", "-c", CLAUDE_FIND, "sh", ...pids.map(String)]);
      return f.code === 0 ? foundOf("claude", f.out) : null;
    }
    if (prog === "codex") {
      const cwd = t.foreground?.cwd ?? t.cwd;
      const f = await this.exec(hc, ["sh", "-c", CODEX_FIND, "sh", cwd, this.pin, ...pids.map(String)]);
      return f.code === 0 ? foundOf("codex", f.out) : null;
    }
    return null;
  }

  private async readRange(hc: HcClient, from: number, length: number, urgent = this.watched): Promise<Uint8Array> {
    const r = await this.exec(hc, ["sh", "-c", READ_RANGE, "sh", this.found!.path, String(from + 1), String(length)], 60, urgent);
    if (r.code !== 0) throw new Error(r.err || "read failed");
    return r.out;
  }

  /**
   * First paint, fast whatever the file's size: its last 48 KB split into whole lines (parsed) and an
   * unfinished last line (kept for readNew), extended backwards until it holds 2 messages. Published
   * at once (loading off); older messages then come in the background (backfill).
   */
  private async loadTail(hc: HcClient, gen: number) {
    const size = this.found!.size;
    this.low = this.end = this.next = size;
    if (size > 0) {
      const s = Math.max(0, size - FIRST_TAIL);
      const bytes = await this.readRange(hc, s, size - s);
      if (gen !== this.gen) return;
      const li = bytes.lastIndexOf(0x0a);
      if (li >= 0) {
        this.end = this.low = s + li + 1;
        this.tail = bytes.slice(li + 1);
        this.head = bytes.slice(0, li + 1);
      } else if (s === 0) {
        this.end = this.low = 0;
        this.tail = bytes.slice();
      } else {
        // the end is one long line still being written: followed from its end, dropped backwards
        this.skipTail = true;
        this.low = s;
        this.skipHead = true;
      }
      await this.readBack(hc, FIRST_MIN_MESSAGES, MAX_FIRST_READ, gen, { urgent: true });
      if (gen !== this.gen) return;
    }
    this.loading = false;
    this.emit();
    this.backfill(hc, gen);
  }

  /** Older messages in the background, in growing pieces, published after each; low priority. */
  private backfill(hc: HcClient, gen: number) {
    if (this.low === 0 || this.transcript!.messages.length >= FIRST_MESSAGES) return;
    this.backfilling = true;
    this.emit();
    this.back(async () => {
      if (gen !== this.gen || this.closed) return;
      await this.readBack(hc, FIRST_MESSAGES, MAX_BACKFILL_READ, gen, { urgent: false, publish: true, grow: true });
    })
      .catch(() => {})
      .finally(() => {
        if (gen !== this.gen || !this.backfilling) return;
        this.backfilling = false;
        this.emit();
        this.trim(); // unwatched: back to the newest KEEP_MESSAGES
      });
  }

  /**
   * Parses older lines: `head` holds bytes [low - head.length, low) not parsed yet (low is a line
   * start; head may begin mid-line). Reads pieces before it until `want` messages, the start of the
   * file, or `budget` bytes read. A line longer than MAX_LINE is dropped.
   */
  private async readBack(
    hc: HcClient,
    want: number,
    budget: number,
    gen: number,
    opts: { urgent?: boolean; publish?: boolean; grow?: boolean } = {},
  ) {
    let read = 0;
    let piece = opts.grow ? BACKFILL_FIRST_PIECE : CHUNK;
    for (;;) {
      if (gen !== this.gen || this.closed) return;
      if (this.skipHead) {
        // a dropped line ends at `low`: it began after the last newline before it
        const hs = this.low - this.head.length;
        const li = this.head.lastIndexOf(0x0a);
        if (li >= 0 || hs === 0) {
          this.low = hs + li + 1;
          this.head = this.head.slice(0, li + 1);
          this.skipHead = false;
        } else {
          this.low = hs;
          this.head = new Uint8Array(0);
        }
      }
      const headStart = this.low - this.head.length;
      const f = headStart === 0 ? -1 : this.head.indexOf(0x0a);
      if (!this.skipHead && (headStart === 0 || f >= 0)) {
        const cut = f + 1; // 0 at the start of the file
        if (cut < this.head.length) {
          this.transcript!.prepend(parseLines(this.head.subarray(cut), headStart + cut).entries);
          if (opts.publish) this.emit();
        }
        this.low = headStart + cut;
        this.head = this.head.slice(0, cut);
      }
      if (this.head.length > MAX_LINE) {
        this.skipHead = true; // the line before `low` is too long to show: drop it
        this.low -= this.head.length;
        this.head = new Uint8Array(0);
      }
      const start = this.low - this.head.length;
      if (start === 0 && !this.head.length) {
        this.low = 0;
        return;
      }
      if (this.transcript!.messages.length >= want || read >= budget) return;
      const s = Math.max(0, start - piece);
      const bytes = await this.readRange(hc, s, start - s, opts.urgent ?? this.watched);
      if (gen !== this.gen) return;
      if (!bytes.length) return;
      read += bytes.length;
      if (opts.grow) piece = Math.min(piece * 2, BACKFILL_MAX_PIECE);
      this.head = this.head.length ? concat([bytes, this.head]) : bytes;
    }
  }

  /**
   * New bytes since `next`. True when something was parsed; a string = Claude's sessionId for this
   * pid is no longer the one of this file (the new id).
   */
  private async readNew(hc: HcClient, gen: number, pids: number[]): Promise<boolean | string> {
    let any = false;
    const claude = this.found!.format === "claude";
    const sid = claude ? this.found!.path.slice(this.found!.path.lastIndexOf("/") + 1).replace(/\.jsonl$/, "") : "";
    for (let round = 0; round < 8; round++) {
      const r = await this.exec(hc, ["sh", "-c", READ_NEW, "sh", this.found!.path, String(this.next + 1), String(CHUNK * 4), ...(claude ? pids.map(String) : [])], 60);
      if (gen !== this.gen) return false;
      if (r.code !== 0) {
        this.found = null; // locate again next tick
        return any;
      }
      const nl1 = r.out.indexOf(0x0a);
      const nowSid = utf8Decode(r.out.subarray(0, Math.max(0, nl1))).trim();
      if (claude && nowSid && nowSid !== sid) return nowSid;
      const rest = r.out.subarray(nl1 + 1);
      const nl = rest.indexOf(0x0a);
      const size = Number(utf8Decode(rest.subarray(0, nl < 0 ? rest.length : nl)).trim());
      if (size === -1) return any; // not written yet (a new session's file appears with its first line)
      if (Number.isFinite(size) && size < this.next) {
        this.found = null; // rewritten: start over next tick
        return any;
      }
      let bytes = nl < 0 ? new Uint8Array(0) : rest.subarray(nl + 1);
      if (!bytes.length) break;
      this.next += bytes.length;
      if (this.skipTail) {
        // inside a dropped line: everything up to its newline goes
        const f = bytes.indexOf(0x0a);
        if (f < 0) {
          this.end = this.next;
          continue;
        }
        this.skipTail = false;
        this.end = this.next - bytes.length + f + 1;
        bytes = bytes.subarray(f + 1);
      }
      const all = this.tail.length ? concat([this.tail, bytes]) : bytes;
      const { entries, consumed } = parseLines(all, this.end);
      if (entries.length) {
        this.transcript!.append(entries);
        any = true;
      }
      this.end += consumed;
      this.tail = all.slice(consumed);
      if (this.tail.length > MAX_LINE) {
        this.end += this.tail.length;
        this.tail = new Uint8Array(0);
        this.skipTail = true;
      }
    }
    return any;
  }

  /**
   * One screen read serves both: the question of a blocked agent (watched or not) and the live
   * status line of a working agent (watched only). No read otherwise.
   */
  private async checkScreen(hc: HcClient, t: HcTerminal, st: string | undefined) {
    const blocked = st === "blocked";
    const working = st === "working" && this.watched;
    // Claude Code's own /resume picker leaves the agent idle: look while watched after a slash
    // command, and for as long as a picker is shown
    const picker = !blocked && !working && this.watched && (this.bursting || !!this.prompt);
    let prompt: ChatPrompt | null = null;
    let activity: ChatActivity | null = null;
    if (blocked || working || picker) {
      const read = () => hc.call<{ text: string }>("terminal.read", { terminal: this.address, lines: 0 });
      const r = this.deps.limiter ? await this.deps.limiter.run(read, this.watched) : await read();
      const text = r.text ?? "";
      if (blocked) prompt = parsePrompt(text, t.status?.msg) ?? { question: t.status?.msg?.trim() || "The agent is waiting", options: [{ label: "Cancel", keys: ["esc"] }] };
      else if (working) activity = parseActivity(text);
      else prompt = parseResumePicker(text);
    }
    const changed = JSON.stringify(prompt) !== JSON.stringify(this.prompt) || JSON.stringify(activity) !== JSON.stringify(this.activity);
    this.prompt = prompt;
    this.activity = activity;
    if (changed) this.emit();
  }
}

function foundOf(format: Found["format"], out: Uint8Array): Found | null {
  const [path, size] = utf8Decode(out).split("\n");
  const n = Number((size ?? "").trim());
  return path && Number.isFinite(n) ? { format, path, size: n } : null;
}
