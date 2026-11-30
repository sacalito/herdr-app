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
// (`tail -c +N`), every second while the agent works, every 3 s otherwise. loadEarlier() goes back
// a page at a time. A new session in the same terminal (/clear, a restart) starts the feed over.
import type { ChatFeed, ChatMessage, ChatPrompt } from "./contract";
import type { HcClient } from "./hc";
import { base64Decode, b64text, concat, utf8Decode } from "./bytes";
import { Transcript, claudeProjectDir, parseLines } from "./transcript";
import { parsePrompt } from "./prompt";
import { machineOf, programOf, statusOf, type HcTerminal } from "./world-builder";

export const FIRST_MESSAGES = 200;
const PAGE_MESSAGES = 100;
/** bytes per read (hc exec output is capped at 8 MB) */
const CHUNK = 1024 * 1024;
/** a transcript line longer than this (a huge pasted image) is dropped */
const MAX_LINE = 16 * 1024 * 1024;
const MAX_FIRST_READ = 12 * 1024 * 1024;
const MAX_PAGE_READ = 24 * 1024 * 1024;
const FAST_MS = 1_000;
const SLOW_MS = 3_000;
const RESOLVE_EVERY = 10;

export type ChatDeps = {
  /** the live connection, null while reconnecting */
  hc: () => HcClient | null;
  /** the terminal as the last terminal.list saw it */
  terminal: (address: string) => HcTerminal | undefined;
};

type Found = { format: "claude" | "codex"; path: string; size: number };

const on = (m: string | null) => (m ? { on: m } : {});

async function exec(hc: HcClient, m: string | null, argv: string[], timeout = 20): Promise<{ code: number | null; out: Uint8Array; err: string }> {
  const r = await hc.call("machine.exec", { argv, ...on(m), timeout }, { timeoutMs: (timeout + 10) * 1000 });
  return { code: r.code ?? null, out: base64Decode(r.stdout ?? ""), err: b64text(r.stderr) };
}

const CLAUDE_SESSION = `for p in "$@"; do f="$HOME/.claude/sessions/$p.json"; [ -f "$f" ] && { cat "$f"; exit 0; }; done; exit 3`;
const CLAUDE_FIND = `f="$HOME/.claude/projects/$1/$2.jsonl"
[ -f "$f" ] || f=$(ls -t "$HOME"/.claude/projects/*/"$2".jsonl 2>/dev/null | head -n 1)
[ -n "$f" ] && [ -f "$f" ] || exit 3
printf '%s\\n' "$f"; wc -c < "$f"`;
const CODEX_FIND = `cwd="$1"; shift
for p in "$@"; do for c in "$p" $(pgrep -P "$p" 2>/dev/null); do
  for fd in /proc/"$c"/fd/*; do l=$(readlink "$fd" 2>/dev/null) || continue
    case "$l" in */rollout-*.jsonl) printf '%s\\n' "$l"; wc -c < "$l"; exit 0;; esac
  done
done; done
d="$HOME/.codex/sessions"; [ -d "$d" ] || exit 3
e=$(ps -o etimes= -p "$1" 2>/dev/null | tr -d ' ')
if [ -n "$e" ]; then list=$(find "$d" -name 'rollout-*.jsonl' -newermt "@$(( $(date +%s) - e - 5 ))" 2>/dev/null)
else list=$(find "$d" -name 'rollout-*.jsonl' -mtime -2 2>/dev/null); fi
[ -n "$list" ] || exit 3
best=""; talk=""
for f in $(ls -t $list); do
  grep -q '"role":"user"' "$f" || continue
  [ -n "$talk" ] || talk="$f"
  head -n 1 "$f" | grep -qF "\\"cwd\\":\\"$cwd\\"" && { best="$f"; break; }
done
[ -n "$best" ] || best="$talk"
[ -n "$best" ] || best=$(ls -t $list | head -n 1)
printf '%s\\n' "$best"; wc -c < "$best"`;
const READ_RANGE = `tail -c +"$2" "$1" | head -c "$3"`;
const READ_NEW = `wc -c < "$1" && tail -c +"$2" "$1" | head -c "$3"`;

function snapshot(m: ChatMessage): ChatMessage {
  return { ...m, blocks: m.blocks.map((b) => (b.kind === "tool" ? { ...b, result: b.result && { ...b.result } } : b)) };
}

export class AgentChat implements ChatFeed {
  messages: ChatMessage[] = [];
  available = false;
  prompt: ChatPrompt | null = null;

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
  /** bumped on every start-over, so late answers of the old file are dropped */
  private gen = 0;
  private earlier: Promise<boolean> | null = null;
  /** reads run one at a time (a tick and loadEarlier both move `low` / `end`) */
  private queue: Promise<unknown> = Promise.resolve();

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => {});
    return run;
  }

  constructor(
    readonly address: string,
    private deps: ChatDeps,
  ) {
    this.schedule(0);
  }

  subscribe(cb: () => void) {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  close() {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.listeners.clear();
  }

  /** Something changed (a world update): look now instead of at the next tick. */
  poke() {
    if (!this.closed && !this.busy) this.schedule(0);
  }

  async loadEarlier(): Promise<boolean> {
    if (this.earlier) return this.earlier;
    this.earlier = this.serial(async () => {
      const hc = this.deps.hc();
      if (!hc || !this.found || !this.transcript) return this.low > 0;
      const gen = this.gen;
      try {
        await this.readBack(hc, this.transcript.messages.length + PAGE_MESSAGES, MAX_PAGE_READ, gen);
      } catch {}
      if (gen === this.gen) this.emit();
      return this.low > 0;
    }).finally(() => (this.earlier = null));
    return this.earlier;
  }

  private machine() {
    return machineOf(this.address);
  }

  private emit() {
    if (this.transcript) {
      const changed = this.transcript.takeChanged();
      const next = this.transcript.messages.map((m) => {
        const old = this.cache.get(m.id);
        if (old && !changed.has(m.id)) return old;
        const s = snapshot(m);
        this.cache.set(m.id, s);
        return s;
      });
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

  private async tick() {
    this.timer = null;
    if (this.closed || this.busy) return;
    this.busy = true;
    const t = this.deps.terminal(this.address);
    const st = t ? statusOf(t) : undefined;
    try {
      const hc = this.deps.hc();
      if (hc?.alive && t)
        await this.serial(async () => {
          await this.follow(hc, t);
          await this.checkPrompt(hc, t, st === "blocked");
        });
    } catch {
      // a failed read is tried again next tick
    } finally {
      this.busy = false;
      this.schedule(st === "working" || st === "blocked" ? FAST_MS : SLOW_MS);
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
        this.reset(found);
        await this.loadTail(hc, this.gen);
        this.emit();
        return;
      }
    }
    if (await this.readNew(hc, this.gen)) this.emit();
  }

  private reset(found: Found | null) {
    this.gen++;
    this.found = found;
    this.transcript = found ? new Transcript(found.format) : null;
    this.available = !!found;
    this.cache.clear();
    this.low = this.end = this.next = 0;
    this.head = new Uint8Array(0);
    this.tail = new Uint8Array(0);
    this.skipHead = this.skipTail = false;
  }

  /** Where this terminal's transcript is, or null (not an agent we read, or not written yet). */
  private async locate(hc: HcClient, t: HcTerminal, pids: number[]): Promise<Found | null> {
    const prog = programOf(t)?.key;
    const m = this.machine();
    if (prog === "claude") {
      if (!pids.length) return null;
      const s = await exec(hc, m, ["sh", "-c", CLAUDE_SESSION, "sh", ...pids.map(String)]);
      if (s.code !== 0) return null;
      let session: { sessionId?: string; cwd?: string };
      try {
        session = JSON.parse(utf8Decode(s.out));
      } catch {
        return null;
      }
      if (!session.sessionId || !/^[\w-]+$/.test(session.sessionId)) return null;
      const f = await exec(hc, m, ["sh", "-c", CLAUDE_FIND, "sh", claudeProjectDir(session.cwd ?? ""), session.sessionId]);
      return f.code === 0 ? foundOf("claude", f.out) : null;
    }
    if (prog === "codex") {
      const cwd = t.foreground?.cwd ?? t.cwd;
      const f = await exec(hc, m, ["sh", "-c", CODEX_FIND, "sh", cwd, ...pids.map(String)]);
      return f.code === 0 ? foundOf("codex", f.out) : null;
    }
    return null;
  }

  private async readRange(hc: HcClient, from: number, length: number): Promise<Uint8Array> {
    const r = await exec(hc, this.machine(), ["sh", "-c", READ_RANGE, "sh", this.found!.path, String(from + 1), String(length)], 60);
    if (r.code !== 0) throw new Error(r.err || "read failed");
    return r.out;
  }

  /**
   * First load: the last piece of the file splits into whole lines (parsed backwards from there)
   * and an unfinished last line (kept for readNew), then back until FIRST_MESSAGES messages.
   */
  private async loadTail(hc: HcClient, gen: number) {
    const size = this.found!.size;
    this.low = this.end = this.next = size;
    if (size > 0) {
      const s = Math.max(0, size - CHUNK);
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
        // the end is one line longer than a piece, still being written: dropped both ways
        this.skipTail = true;
        this.low = s;
        this.skipHead = true;
      }
    }
    await this.readBack(hc, FIRST_MESSAGES, MAX_FIRST_READ, gen);
  }

  /**
   * Parses older lines: `head` holds bytes [low - head.length, low) not parsed yet (low is a line
   * start; head may begin mid-line). Reads pieces before it until `want` messages, the start of the
   * file, or `budget` bytes read. A line longer than MAX_LINE is dropped.
   */
  private async readBack(hc: HcClient, want: number, budget: number, gen: number) {
    let read = 0;
    for (;;) {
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
        if (cut < this.head.length) this.transcript!.prepend(parseLines(this.head.subarray(cut), headStart + cut).entries);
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
      const s = Math.max(0, start - CHUNK);
      const bytes = await this.readRange(hc, s, start - s);
      if (gen !== this.gen) return;
      if (!bytes.length) return;
      read += bytes.length;
      this.head = this.head.length ? concat([bytes, this.head]) : bytes;
    }
  }

  /** New bytes since `next`. True when something was parsed. */
  private async readNew(hc: HcClient, gen: number): Promise<boolean> {
    let any = false;
    for (let round = 0; round < 8; round++) {
      const r = await exec(hc, this.machine(), ["sh", "-c", READ_NEW, "sh", this.found!.path, String(this.next + 1), String(CHUNK * 4)], 60);
      if (gen !== this.gen) return false;
      if (r.code !== 0) {
        this.found = null; // gone: locate again next tick
        return any;
      }
      const nl = r.out.indexOf(0x0a);
      const size = Number(utf8Decode(r.out.subarray(0, nl < 0 ? r.out.length : nl)).trim());
      if (Number.isFinite(size) && size < this.next) {
        this.found = null; // rewritten: start over next tick
        return any;
      }
      let bytes = nl < 0 ? new Uint8Array(0) : r.out.subarray(nl + 1);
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

  private async checkPrompt(hc: HcClient, t: HcTerminal, blocked: boolean) {
    let next: ChatPrompt | null = null;
    if (blocked) {
      const r = await hc.call<{ text: string }>("terminal.read", { terminal: this.address, lines: 0 });
      next = parsePrompt(r.text ?? "", t.status?.msg) ?? { question: t.status?.msg?.trim() || "The agent is waiting", options: [{ label: "Cancel", keys: ["esc"] }] };
    }
    if (JSON.stringify(next) !== JSON.stringify(this.prompt)) {
      this.prompt = next;
      this.emit();
    }
  }
}

function foundOf(format: Found["format"], out: Uint8Array): Found | null {
  const [path, size] = utf8Decode(out).split("\n");
  const n = Number((size ?? "").trim());
  return path && Number.isFinite(n) ? { format, path, size: n } : null;
}
