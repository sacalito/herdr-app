// What a blocked agent is asking, read from its screen (terminal.read). Pure, so tests use synthetic screens.
//
// Claude Code and Codex both draw a numbered menu under a question:
//
//    Do you want to proceed?
//    ❯ 1. Yes
//      2. Yes, and don't ask again for ...
//      3. No, and tell Claude what to do differently (esc)
//
// The last run of numbered lines 1..n on the screen is the menu (lines between them, such as option
// descriptions, are skipped). The question is the nearest line above it ending in "?", else the
// nearest text line, else the status message hc reported. Options 1-9 are picked with their number
// key; past 9 with arrows from the highlighted one, then enter. Esc cancels.
import type { ChatActivity, ChatPrompt } from "./contract";

const OPTION = /^(?:([❯›>▶▸●➤→])\s*)?(\d{1,2})[.)]\s+(.*\S)\s*$/;
/** box borders and rules the TUIs draw */
const BORDER = /^[\s│┃║|╭╮╰╯┌┐└┘├┤─━═╌┄┈]+|[\s│┃║|╭╮╰╯┌┐└┘├┤─━═╌┄┈]+$/g;
const RULE = /^[\s─━═╌┄┈\-_]*$/;

function cleanLine(l: string): string {
  return l.replace(/\s+$/, "").replace(BORDER, "").trim();
}

/** Drops hints like "(esc)" / "(y)" and checkbox marks from an option label. */
function cleanLabel(l: string): string {
  return l
    .replace(/^\[[ xX✓✔]\]\s*/, "")
    .replace(/^[☐☑☒◯◉○●]\s*/, "")
    .replace(/\s+\((?:esc|[a-z])\)$/i, "")
    .trim();
}

export function parsePrompt(screen: string, statusMsg?: string): ChatPrompt | null {
  const lines = screen.split("\n").map(cleanLine);
  type Opt = { line: number; n: number; label: string; raw: string; selected: boolean };
  const opts: Opt[] = [];
  lines.forEach((l, i) => {
    const m = OPTION.exec(l);
    if (m) opts.push({ line: i, n: Number(m[2]), label: m[3]!, raw: l, selected: !!m[1] });
  });
  if (!opts.length) return null;

  // the last run 1..n: walk up from the last option while numbers count down to 1
  let end = opts.length - 1;
  let menu: Opt[] | null = null;
  while (end >= 0 && !menu) {
    const run: Opt[] = [opts[end]!];
    for (let j = end - 1; j >= 0 && run[0]!.n > 1; j--) {
      if (opts[j]!.n === run[0]!.n - 1 && run[0]!.line - opts[j]!.line <= 8) run.unshift(opts[j]!);
      else if (opts[j]!.n >= run[0]!.n) break;
    }
    if (run[0]!.n === 1 && run.length >= 2) menu = run;
    else end--;
  }
  if (!menu) return null;

  let question = "";
  const first = menu[0]!.line;
  for (let i = first - 1; i >= Math.max(0, first - 12); i--) {
    const l = lines[i]!;
    if (!l || RULE.test(l)) continue;
    if (/\?\s*$/.test(l)) {
      question = l;
      break;
    }
  }
  if (!question) {
    for (let i = first - 1; i >= Math.max(0, first - 4); i--) {
      const l = lines[i]!;
      if (l && !RULE.test(l)) {
        question = l;
        break;
      }
    }
  }
  if (!question) question = statusMsg?.trim() || "The agent is waiting";

  const selectedIdx = Math.max(0, menu.findIndex((o) => o.selected));
  const options = menu.map((o, idx) => {
    let keys: string[];
    if (o.n <= 9) keys = [String(o.n)];
    else {
      const d = idx - selectedIdx;
      keys = [...Array(Math.abs(d)).fill(d > 0 ? "down" : "up"), "enter"];
    }
    return { label: cleanLabel(o.label), keys };
  });
  const hasCancel = menu.some((o) => /\(esc\)\s*$/i.test(o.label));
  if (!hasCancel) options.push({ label: "Cancel", keys: ["esc"] });
  return { question, options };
}

// ---------------------------------------------------------------------------------------------
// What a working agent shows (terminal.read, no history). Claude Code draws a spinner line above its
// input box, Codex a "Working" line:
//
//   ✻ Herding… (13s · ↓ 1.3k tokens · esc to interrupt)
//   ✶ Pondering… (esc to interrupt · ctrl+t to show todos)
//   ✻ Waiting for 3 background agents to finish
//   • Working (12s • esc to interrupt)
//
// Read bottom-up within the last 40 lines: the first line that starts with a spinner glyph and has an
// ellipsis, a "(… esc to interrupt …)" part, or starts with Working / Waiting. Inside the brackets,
// the time is `elapsed`, hints (esc to interrupt, ctrl+t ...) are dropped, the rest is `detail`.
// The running tool: the last "⏺ Name(args)" line above it whose result is still "Running…" or
// not there yet.

const SPIN = /^\s*([✻✶✳✢✽✺❋✦✧✱✲✴✵✷✸✹*·•∗⋅◐◓◑◒◴◵◶◷⣾⣽⣻⢿⡿⣟⣯⣷⠁-⣿])\s+(\S.*?)\s*$/;
const TOOL = /^\s*[⏺●]\s+([A-Za-z][\w.:-]*(?: - [\w .:-]+)?(?: \(MCP\))?\(.*)$/;
const RESULT = /^\s*⎿/;
const HINT = /esc to (?:interrupt|cancel)|ctrl\+\w+ to |shift\+\w+ to |press .* to /i;
const ELAPSED = /^\d+(?:\.\d+)?[hms](?:\s*\d+[ms])*$/;

export function parseActivity(screen: string): ChatActivity | null {
  const lines = screen.split("\n").map((l) => l.replace(/\s+$/, "").replace(/^[│┃|]\s?|\s?[│┃|]$/g, ""));
  let at = -1;
  let text = "";
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - 40); i--) {
    const m = SPIN.exec(lines[i]!);
    if (!m) continue;
    const rest = m[2]!;
    if (/…|\.\.\.|esc to interrupt/i.test(rest) || /^(?:Working|Waiting)\b/.test(rest)) {
      at = i;
      text = rest;
      break;
    }
  }
  if (at < 0) return null;

  const out: ChatActivity = { line: text };
  const paren = /^(.*?)\s*\(([^()]*)\)\s*$/.exec(text);
  if (paren) {
    out.line = paren[1]!.trim();
    const parts = paren[2]!
      .split(/\s+[·•]\s+/)
      .map((p) => p.trim())
      .filter((p) => p && !HINT.test(p));
    const elapsed = parts.find((p) => ELAPSED.test(p));
    if (elapsed) out.elapsed = elapsed;
    const detail = parts.filter((p) => p !== elapsed).join(" · ");
    if (detail) out.detail = detail;
  }
  if (!out.line) return null;

  // the tool running now: the last tool line above, whose result is "Running…" or not shown yet
  for (let i = at - 1; i >= Math.max(0, at - 60); i--) {
    const m = TOOL.exec(lines[i]!);
    if (!m) continue;
    const after = lines.slice(i + 1, at).filter((l) => l.trim());
    const result = after.find((l) => RESULT.test(l));
    if (!result || /Running…|Running\.\.\.|Waiting…/.test(result)) out.tool = oneLineTool(m[1]!);
    break;
  }
  return out;
}

function oneLineTool(s: string): string {
  const t = s.trim();
  return t.length > 120 ? t.slice(0, 119) + "…" : t;
}
