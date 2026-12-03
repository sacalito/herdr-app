// A real line diff for file edits: what was removed and added, with a few unchanged lines around each change.
import { memo, useMemo } from "react";
import { ScrollView, Text, View } from "react-native";
import { alpha, font, themed, useTheme } from "../theme";

export type DiffLine = { kind: " " | "+" | "-" | "@"; text: string };

const CONTEXT = 3;
/** above this many cells the table is not built: the diff shows as all removed, then all added */
const MAX_CELLS = 400_000;

/** Longest-common-subsequence line diff, folded into hunks with CONTEXT unchanged lines around each change. */
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = before === "" ? [] : before.split("\n");
  const b = after === "" ? [] : after.split("\n");
  let all: DiffLine[] = [];
  // the same start and end are skipped first: most edits touch a few lines of a larger block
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
  const middle: DiffLine[] = [];
  if (n * m > MAX_CELLS) {
    for (let i = start; i < endA; i++) middle.push({ kind: "-", text: a[i]! });
    for (let j = start; j < endB; j++) middle.push({ kind: "+", text: b[j]! });
  } else {
    const w = m + 1;
    const table = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--)
      for (let j = m - 1; j >= 0; j--) table[i * w + j] = a[start + i] === b[start + j] ? table[(i + 1) * w + j + 1]! + 1 : Math.max(table[(i + 1) * w + j]!, table[i * w + j + 1]!);
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (a[start + i] === b[start + j]) {
        middle.push({ kind: " ", text: a[start + i]! });
        i++;
        j++;
      } else if (table[(i + 1) * w + j]! >= table[i * w + j + 1]!) middle.push({ kind: "-", text: a[start + i++]! });
      else middle.push({ kind: "+", text: b[start + j++]! });
    }
    while (i < n) middle.push({ kind: "-", text: a[start + i++]! });
    while (j < m) middle.push({ kind: "+", text: b[start + j++]! });
  }
  all = [...a.slice(0, start).map((text) => ({ kind: " " as const, text })), ...middle, ...a.slice(endA).map((text) => ({ kind: " " as const, text }))];

  // keep only the lines near a change
  const keep = new Uint8Array(all.length);
  all.forEach((l, i) => {
    if (l.kind === " ") return;
    for (let k = Math.max(0, i - CONTEXT); k <= Math.min(all.length - 1, i + CONTEXT); k++) keep[k] = 1;
  });
  const out: DiffLine[] = [];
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
export function patchLines(patch: string): DiffLine[] {
  return patch
    .split("\n")
    .filter((l) => !/^(\*\*\* (Begin|End) Patch|diff --git|index [0-9a-f]+\.\.|--- |\+\+\+ )/.test(l))
    .map((l): DiffLine => {
      if (/^\*\*\* (Update|Add|Delete) File: /.test(l)) return { kind: "@", text: l.replace(/^\*\*\* /, "") };
      if (l.startsWith("@@")) return { kind: "@", text: l.replace(/^@@+\s*/, "").replace(/\s*@@+.*$/, "") };
      if (l.startsWith("+")) return { kind: "+", text: l.slice(1) };
      if (l.startsWith("-")) return { kind: "-", text: l.slice(1) };
      return { kind: " ", text: l.startsWith(" ") ? l.slice(1) : l };
    });
}

const useStyles = themed((t) => ({
  line: { fontFamily: font.mono, fontSize: t.d(12.5, 12), lineHeight: t.d(19, 17.5), paddingHorizontal: 12, color: t.colors.terminal_foreground },
  hunk: { fontFamily: font.mono, fontSize: t.d(11.5, 11), lineHeight: t.d(20, 18), paddingHorizontal: 12, color: t.colors.dim, backgroundColor: t.colors.hover },
  count: { fontFamily: font.mono, fontSize: t.d(11.5, 11) },
}));

export const DiffLines = memo(function DiffLines({ lines, max = 400 }: { lines: DiffLine[]; max?: number }) {
  const s = useStyles();
  const t = useTheme();
  const shown = lines.length > max ? lines.slice(0, max) : lines;
  // one horizontally scrolling block, so long lines stay on one line and line up
  const width = Math.max(...shown.map((l) => l.text.length), 20) * 7.6 + 44;
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false}>
      <View style={{ minWidth: "100%", width, paddingVertical: 6 }}>
        {shown.map((l, i) =>
          l.kind === "@" ? (
            <Text key={i} style={s.hunk} numberOfLines={1}>{l.text ? `⋯ ${l.text}` : "⋯"}</Text>
          ) : (
            <Text key={i} style={[s.line, l.kind === "+" && { color: t.colors.ansi2, backgroundColor: alpha(t.colors.ansi2, 0.1) }, l.kind === "-" && { color: t.colors.ansi1, backgroundColor: alpha(t.colors.ansi1, 0.1) }]} numberOfLines={1} selectable>
              {l.kind === " " ? "  " : `${l.kind} `}
              {l.text || " "}
            </Text>
          ),
        )}
        {lines.length > max && <Text style={s.hunk}>⋯ {lines.length - max} more lines</Text>}
      </View>
    </ScrollView>
  );
});

/** "+12 −3" for a diff. */
export function DiffCount({ lines }: { lines: DiffLine[] }) {
  const s = useStyles();
  const t = useTheme();
  const added = lines.filter((l) => l.kind === "+").length;
  const removed = lines.filter((l) => l.kind === "-").length;
  return (
    <Text style={s.count}>
      <Text style={{ color: t.colors.ansi2 }}>+{added}</Text>
      <Text style={{ color: t.colors.dim }}> </Text>
      <Text style={{ color: t.colors.ansi1 }}>−{removed}</Text>
    </Text>
  );
}

export function DiffView({ before, after, max }: { before: string; after: string; max?: number }) {
  const lines = useMemo(() => lineDiff(before, after), [before, after]);
  return <DiffLines lines={lines} max={max} />;
}
