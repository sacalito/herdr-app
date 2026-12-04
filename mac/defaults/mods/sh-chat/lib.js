// What the chat view works out before it draws: no elements here, so bun can test it.
// Ported from the phone app's src/ui/chat/ (Diff.tsx, Tools.tsx, highlight.ts, MetaBar.tsx,
// Message.tsx, ChatView.tsx) and src/ui/format.ts; keep them alike.

/** #rrggbb (or #rrggbbaa) with a new alpha 0..1. */
export function alpha(color, a) {
  const hex = String(color).replace("#", "");
  const rgb = hex.length === 3 ? hex.split("").map((c) => c + c).join("") : hex.slice(0, 6);
  const base = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
  const v = Math.round(Math.max(0, Math.min(1, a * base)) * 255);
  return `#${rgb}${v.toString(16).padStart(2, "0")}`;
}

// -- time

const pad = (n) => String(n).padStart(2, "0");
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "14:05" today, "Dec 3" before. */
export function clockText(ms, now = Date.now()) {
  const d = new Date(ms);
  if (new Date(now).toDateString() === d.toDateString()) return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return `${MONTHS[d.getMonth()]} ${d.getDate()}`;
}

/** "Dec 3, 14:05": the line between messages more than 20 minutes apart. */
export const dividerText = (ms) => {
  const d = new Date(ms);
  return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

export const GAP_FOR_TIME = 20 * 60_000;

/** "42s", then "3m", "2h", "1d". */
export function elapsedText(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

// -- messages

/** One row per message: the time divider and the gap above it (6 = same speaker, 12 = a new turn). */
export function rowsFor(messages, from = 0) {
  const rows = [];
  for (let i = Math.max(0, from); i < messages.length; i++) {
    const m = messages[i];
    const older = messages[i - 1];
    rows.push({ key: m.id, message: m, divider: older && m.time - older.time > GAP_FOR_TIME ? dividerText(m.time) : null, gap: !older ? 0 : older.role === m.role ? 6 : 12 });
  }
  return rows;
}

/** Joins consecutive tool blocks, so they draw as one run; empty text blocks are left out. */
export function partsOf(blocks) {
  const out = [];
  blocks.forEach((b, i) => {
    const last = out[out.length - 1];
    if (b.kind === "tool") {
      if (last?.kind === "tools") last.tools.push(b);
      else out.push({ kind: "tools", tools: [b], key: `t${b.id}` });
    } else if (b.kind !== "text" || b.text.trim()) out.push({ kind: "block", block: b, key: `b${i}` });
  });
  return out;
}

export const messageText = (m) => m.blocks.map((b) => (b.kind === "text" ? b.text : "")).filter(Boolean).join("\n\n");

/** What the in-chat search looks through: the words and the tool lines. */
export const searchable = (m) => m.blocks.map((b) => (b.kind === "text" ? b.text : b.kind === "tool" ? `${b.name} ${b.summary}` : "")).join("\n").toLowerCase();

/** Ids of the messages that have `query` (2+ characters), newest first. */
export function findMatches(messages, query) {
  const q = String(query ?? "").trim().toLowerCase();
  if (q.length < 2) return [];
  const out = [];
  for (let i = messages.length - 1; i >= 0; i--) if (searchable(messages[i]).includes(q)) out.push(messages[i].id);
  return out;
}

/** Every [start, end) of `query` in `text`, case ignored. */
export function rangesOf(text, query) {
  const q = String(query ?? "").trim().toLowerCase();
  if (q.length < 2) return [];
  const low = text.toLowerCase();
  const out = [];
  for (let at = low.indexOf(q); at >= 0 && out.length < 50; at = low.indexOf(q, at + q.length)) out.push([at, at + q.length]);
  return out;
}

// -- markdown

/**
 * Markdown cut at its fenced code blocks: prose goes to the native Markdown element, code to our own
 * block (language, Copy, our colors). A single line break in prose is kept as a break, as the phone does.
 */
export function segments(text) {
  const out = [];
  const lines = String(text).split("\n");
  let buf = [];
  const flush = () => {
    const s = buf.join("\n").replace(/^\n+|\s+$/g, "");
    if (s.trim()) out.push({ kind: "md", text: s.replace(/([^\s])\n(?=[^\n])/g, "$1  \n") });
    buf = [];
  };
  for (let i = 0; i < lines.length; ) {
    const m = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)/.exec(lines[i]);
    if (!m) {
      buf.push(lines[i++]);
      continue;
    }
    const close = new RegExp(`^ {0,3}\\${m[1][0]}{${m[1].length},}\\s*$`);
    const code = [];
    let j = i + 1;
    for (; j < lines.length && !close.test(lines[j]); j++) code.push(lines[j]);
    flush();
    out.push({ kind: "code", lang: m[2].toLowerCase(), code: code.join("\n") });
    i = j + 1;
  }
  flush();
  return out;
}

// -- code colors (highlight.ts)

const KEYWORDS = new Set(
  "abstract as async await break case catch class const continue debugger default def del delete do elif else enum export extends final finally fn for from func function go if impl implements import in instanceof interface is lambda let match mod new not of or and package pass private protected pub public raise return self static struct super switch this throw trait try type typeof use var void while with yield then fi done esac echo local readonly SELECT FROM WHERE INSERT INTO UPDATE DELETE CREATE ALTER TABLE ADD COLUMN VALUES SET JOIN ON AND OR NOT NULL select from where insert into update create alter table add column values set join integer text".split(" "),
);
const LITERALS = new Set("true false null undefined None True False nil NaN".split(" "));
const HASH_COMMENT = new Set(["sh", "bash", "zsh", "shell", "py", "python", "rb", "ruby", "yaml", "yml", "toml", "dockerfile", "makefile", "conf", "ini", "r", "perl"]);
const PLAIN = new Set(["", "text", "txt", "plain", "console", "log", "output", "md", "markdown", "gitignore", "env", "csv"]);

/** Spans {text, color, italic?}; `c` = theme colors (terminal_foreground, ansi1..8). */
export function highlight(code, lang, c) {
  const l = String(lang ?? "").toLowerCase();
  const base = c.terminal_foreground;
  if (PLAIN.has(l)) return [{ text: code, color: base }];
  if (l === "diff" || l === "patch") {
    return code.split("\n").map((line, i, all) => ({
      text: line + (i < all.length - 1 ? "\n" : ""),
      color: line.startsWith("+") ? c.ansi2 : line.startsWith("-") ? c.ansi1 : line.startsWith("@@") ? c.ansi6 : base,
    }));
  }
  const hash = HASH_COMMENT.has(l);
  const comment = hash ? "#[^\\n]*" : l === "sql" ? "--[^\\n]*" : "\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/";
  const re = new RegExp(
    `(${comment})|("(?:\\\\.|[^"\\\\\\n])*"|'(?:\\\\.|[^'\\\\\\n])*'|\`(?:\\\\.|[^\`\\\\])*\`)|(\\b\\d[\\d_.]*\\b)|([A-Za-z_$][\\w$]*)(?=(\\s*\\()?)|(\\$[A-Za-z_][\\w]*|\\$\\{[^}]*\\})`,
    "g",
  );
  const out = [];
  let last = 0;
  for (let m = re.exec(code); m; m = re.exec(code)) {
    if (m[0] === "") {
      re.lastIndex++;
      continue;
    }
    if (m.index > last) out.push({ text: code.slice(last, m.index), color: base });
    const [all, com, str, num, word, call, variable] = m;
    if (com) out.push({ text: all, color: c.ansi8, italic: true });
    else if (str) out.push({ text: all, color: c.ansi2 });
    else if (num) out.push({ text: all, color: c.ansi3 });
    else if (variable) out.push({ text: all, color: c.ansi1 });
    else if (word) {
      if (KEYWORDS.has(word)) out.push({ text: all, color: c.ansi5 });
      else if (LITERALS.has(word)) out.push({ text: all, color: c.ansi3 });
      else if (call !== undefined) out.push({ text: all, color: c.ansi4 });
      else if (/^[A-Z][A-Za-z0-9]*$/.test(word) && word.length > 1) out.push({ text: all, color: c.ansi3 });
      else out.push({ text: all, color: base });
    }
    last = m.index + all.length;
  }
  if (last < code.length) out.push({ text: code.slice(last), color: base });
  return out;
}

/** above this a block is drawn without colors (one span per line) */
export const MAX_COLORED = 20_000;

/**
 * Code as lines of spans, neighbours of one color joined, tabs as two spaces; at most `max` lines
 * (`more` = how many were left out).
 */
export function codeLines(code, lang, c, max = 300) {
  const text = String(code).replace(/\t/g, "  ");
  const spans = text.length > MAX_COLORED ? [{ text, color: c.terminal_foreground }] : highlight(text, lang, c);
  const lines = [[]];
  for (const sp of spans) {
    const pieces = sp.text.split("\n");
    pieces.forEach((piece, i) => {
      if (i > 0) lines.push([]);
      if (!piece) return;
      const line = lines[lines.length - 1];
      const prev = line[line.length - 1];
      if (prev && prev.color === sp.color) prev.text += piece;
      else line.push({ text: piece, color: sp.color });
    });
  }
  const longest = lines.reduce((n, l) => Math.max(n, l.reduce((k, s) => k + s.text.length, 0)), 0);
  return lines.length > max ? { lines: lines.slice(0, max), more: lines.length - max, longest } : { lines, more: 0, longest };
}

// -- diffs (Diff.tsx)

const CONTEXT = 3;
const MAX_CELLS = 400_000;

/** Longest-common-subsequence line diff, folded into hunks with CONTEXT unchanged lines around each change. */
export function lineDiff(before, after) {
  const a = before === "" ? [] : before.split("\n");
  const b = after === "" ? [] : after.split("\n");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const n = endA - start;
  const m = endB - start;
  const middle = [];
  if (n * m > MAX_CELLS) {
    for (let i = start; i < endA; i++) middle.push({ kind: "-", text: a[i] });
    for (let j = start; j < endB; j++) middle.push({ kind: "+", text: b[j] });
  } else {
    const w = m + 1;
    const table = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) table[i * w + j] = a[start + i] === b[start + j] ? table[(i + 1) * w + j + 1] + 1 : Math.max(table[(i + 1) * w + j], table[i * w + j + 1]);
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (a[start + i] === b[start + j]) {
        middle.push({ kind: " ", text: a[start + i] });
        i++;
        j++;
      } else if (table[(i + 1) * w + j] >= table[i * w + j + 1]) middle.push({ kind: "-", text: a[start + i++] });
      else middle.push({ kind: "+", text: b[start + j++] });
    }
    while (i < n) middle.push({ kind: "-", text: a[start + i++] });
    while (j < m) middle.push({ kind: "+", text: b[start + j++] });
  }
  const all = [...a.slice(0, start).map((text) => ({ kind: " ", text })), ...middle, ...a.slice(endA).map((text) => ({ kind: " ", text }))];
  const keep = new Uint8Array(all.length);
  all.forEach((l, i) => {
    if (l.kind === " ") return;
    for (let k = Math.max(0, i - CONTEXT); k <= Math.min(all.length - 1, i + CONTEXT); k++) keep[k] = 1;
  });
  const out = [];
  let gap = false;
  all.forEach((l, i) => {
    if (!keep[i]) return void (gap = true);
    if (gap && out.length) out.push({ kind: "@", text: "" });
    gap = false;
    out.push(l);
  });
  return out;
}

/** A unified diff or a Codex apply_patch body, as lines. */
export function patchLines(patch) {
  return patch
    .split("\n")
    .filter((l) => !/^(\*\*\* (Begin|End) Patch|diff --git|index [0-9a-f]+\.\.|--- |\+\+\+ )/.test(l))
    .map((l) => {
      if (/^\*\*\* (Update|Add|Delete) File: /.test(l)) return { kind: "@", text: l.replace(/^\*\*\* /, "") };
      if (l.startsWith("@@")) return { kind: "@", text: l.replace(/^@@+\s*/, "").replace(/\s*@@+.*$/, "") };
      if (l.startsWith("+")) return { kind: "+", text: l.slice(1) };
      if (l.startsWith("-")) return { kind: "-", text: l.slice(1) };
      return { kind: " ", text: l.startsWith(" ") ? l.slice(1) : l };
    });
}

export const diffCount = (lines) => ({ added: lines.filter((l) => l.kind === "+").length, removed: lines.filter((l) => l.kind === "-").length });

// -- tools (Tools.tsx)

export const str = (v) => (typeof v === "string" ? v : v === undefined || v === null ? "" : JSON.stringify(v, null, 2));
export const field = (input, key) => (input && typeof input === "object" ? input[key] : undefined);
export const langOf = (path) => (/\.([a-z0-9]+)$/i.exec(path)?.[1] ?? "").toLowerCase();
export const pathOf = (tool) => str(field(tool.input, "file_path") ?? field(tool.input, "path") ?? field(tool.input, "notebook_path"));

/** The edits of a tool call as {path, before, after}: Edit, MultiEdit (edits[]), Write (a new file). */
export function editsOf(tool) {
  const { input, name } = tool;
  const path = pathOf(tool);
  if (name === "Write") return [{ path, before: "", after: str(field(input, "content")) }];
  const many = field(input, "edits");
  if (Array.isArray(many)) return many.map((e) => ({ path, before: str(field(e, "old_string")), after: str(field(e, "new_string")) }));
  if (field(input, "old_string") !== undefined || field(input, "new_string") !== undefined) return [{ path, before: str(field(input, "old_string")), after: str(field(input, "new_string")) }];
  return [];
}

/** A Codex apply_patch body (or any unified diff handed to a tool), else "". */
export function patchOf(tool) {
  const body = str(field(tool.input, "patch") ?? field(tool.input, "input") ?? (tool.name === "apply_patch" && typeof tool.input === "string" ? tool.input : ""));
  return /^\*\*\* Begin Patch|^@@ |^diff --git /m.test(body) ? body : "";
}

/** The file diffs a tool call makes: [{path, lines, head}] (head = lines counted in the file's header); [] when it is not an edit. */
export function toolDiffs(tool) {
  const edits = editsOf(tool);
  const patch = edits.length ? "" : patchOf(tool);
  if (patch) {
    const lines = patchLines(patch);
    return [{ path: str(field(tool.input, "path")) || "patch", lines, head: lines }];
  }
  const each = edits.map((e) => lineDiff(e.before, e.after));
  const all = each.length > 1 ? each.flat() : each[0];
  return edits.map((e, i) => ({ path: e.path, lines: each[i], head: i === 0 ? all : null }));
}

/** This many finished calls in a row fold into one line. */
export const FOLD_FROM = 3;

export const toolRunning = (tool) => !tool.result || Boolean(tool.subagent && !tool.subagent.done);

/** "4 Bash calls", or "6 tool calls: Bash x3, Read x2, Edit". */
export function runLabel(tools) {
  const counts = new Map();
  for (const tool of tools) counts.set(tool.name, (counts.get(tool.name) ?? 0) + 1);
  if (counts.size === 1) return `${tools.length} ${tools[0].name} ${tools.length === 1 ? "call" : "calls"}`;
  return `${tools.length} tool calls: ${[...counts].map(([name, n]) => (n > 1 ? `${name} x${n}` : name)).join(", ")}`;
}

export const TOOL_ICONS = {
  Bash: "square-terminal", BashOutput: "square-terminal", KillShell: "square-terminal",
  Read: "file-text", NotebookRead: "file-text",
  Edit: "file-pen", MultiEdit: "file-pen", NotebookEdit: "file-pen",
  Write: "file-plus-2",
  Grep: "search", Glob: "folder-search", LS: "folder-search",
  TodoWrite: "list-todo",
  WebFetch: "globe", WebSearch: "globe",
  Task: "bot", Agent: "bot",
  apply_patch: "file-pen", ExitPlanMode: "list-todo", AskUserQuestion: "wrench",
};

// -- meta bar (MetaBar.tsx)

/** "claude-opus-5-5" -> "Opus 5.5" */
export function modelName(model) {
  const m = /^claude-([a-z]+)-(\d+(?:-\d+)?)/.exec(model);
  if (!m) return model.replace(/^claude-/, "");
  return `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2].replace("-", ".")}`;
}

const EFFORTS = { low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Max" };
export const effortTitle = (e) => EFFORTS[e] ?? e;

export const MODES = {
  default: { label: "Asks first", icon: "shield", tone: "muted" },
  acceptEdits: { label: "Accepts edits", icon: "shield-check", tone: "accent" },
  plan: { label: "Plan mode", icon: "map", tone: "working" },
  auto: { label: "Auto", icon: "sparkles", tone: "accent" },
  bypassPermissions: { label: "Bypasses permissions", icon: "shield-off", tone: "blocked" },
};
export const modeOf = (key) => (key ? MODES[key] ?? { label: key, icon: "shield", tone: "muted" } : null);

/** The context ring drawn for a percent: icons/ring-<n>.svg exist for every 5. */
export const ringStep = (pct) => Math.max(0, Math.min(100, Math.round(pct / 5) * 5));

/** Todos as the strip shows them; null when there is nothing left to show. */
export function todoState(todos) {
  if (!todos?.length) return null;
  const done = todos.filter((x) => x.status === "completed").length;
  if (done === todos.length) return null;
  return { done, total: todos.length, current: todos.find((x) => x.status === "in_progress") ?? todos.find((x) => x.status === "pending") };
}

/** A small memo: the newest `max` results by key. */
export function memo(max = 300) {
  const map = new Map();
  return (key, make) => {
    let v = map.get(key);
    if (v === undefined) {
      v = make();
      if (map.size >= max) for (const k of [...map.keys()].slice(0, Math.ceil(max / 4))) map.delete(k);
      map.set(key, v);
    }
    return v;
  };
}
