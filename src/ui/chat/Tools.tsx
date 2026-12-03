// Tool calls in the chat: compact rows (icon, name, one-line summary) joined into one card.
// Tap a row to see what went in and what came back; errors are red; a call still running spins.
// Desktop layout (Mac): no card, one thin line per call, and a finished run of several calls folds into one
// line ("4 Bash calls") that opens on a click.
import { Bot, Check, ChevronRight, ExternalLink, FilePen, FilePlus2, FileText, FolderSearch, Globe, ListTodo, Search, SquareTerminal, Wrench, X, type LucideIcon } from "lucide-react-native";
import { router } from "expo-router";
import { memo, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import Animated, { FadeIn, LinearTransition, useAnimatedStyle, withTiming } from "react-native-reanimated";
import type { ChatBlock } from "../../core/contract";
import { Spinner } from "../bits";
import { Tap } from "../kit";
import { isDesktop } from "../platform";
import { alpha, font, themed, useTheme } from "../theme";
import { useChat } from "./context";
import { DiffCount, DiffLines, lineDiff, patchLines, type DiffLine } from "./Diff";
import { CodeBlock } from "./Markdown";

export type ToolBlock = Extract<ChatBlock, { kind: "tool" }>;

const ICONS: Record<string, LucideIcon> = {
  Bash: SquareTerminal, BashOutput: SquareTerminal, KillShell: SquareTerminal,
  Read: FileText, NotebookRead: FileText,
  Edit: FilePen, MultiEdit: FilePen, NotebookEdit: FilePen,
  Write: FilePlus2,
  Grep: Search, Glob: FolderSearch, LS: FolderSearch,
  TodoWrite: ListTodo,
  WebFetch: Globe, WebSearch: Globe,
  Task: Bot, Agent: Bot,
  apply_patch: FilePen, ExitPlanMode: ListTodo, AskUserQuestion: Wrench,
};

const useStyles = themed((t) => ({
  group: { borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border, backgroundColor: t.colors.canvas, overflow: "hidden" },
  row: { minHeight: t.d(44, 25), flexDirection: "row", alignItems: "center", gap: t.d(10, 7), paddingLeft: t.d(12, 2), paddingRight: t.d(10, 4), paddingVertical: t.d(9, 2) },
  name: { color: t.colors.foreground, fontFamily: font.semibold, fontSize: t.d(14, 12.5) },
  summary: { flex: 1, color: t.colors.muted, fontFamily: font.mono, fontSize: t.d(12.5, 12) },
  deskDetail: { marginLeft: 20, marginVertical: 3, borderRadius: 7, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border, backgroundColor: t.colors.canvas, overflow: "hidden" },
  runText: { flex: 1, color: t.colors.muted, fontFamily: font.medium, fontSize: t.z(12.5) },
  sep: { height: StyleSheet.hairlineWidth, backgroundColor: t.colors.border, marginLeft: 38 },
  detail: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.colors.border },
  label: { color: t.colors.dim, fontFamily: font.medium, fontSize: 11.5, letterSpacing: 0.4, textTransform: "uppercase", paddingHorizontal: 13, paddingTop: 10, paddingBottom: 6 },
  sub: { color: t.colors.dim, fontFamily: font.regular, fontSize: t.d(12, 11.5), fontVariant: ["tabular-nums"] },
  fileHead: { flexDirection: "row", alignItems: "center", gap: 10, paddingLeft: 12, paddingRight: 8, height: t.d(36, 26), backgroundColor: t.colors.hover, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.colors.border },
  filePath: { flex: 1, color: t.colors.muted, fontFamily: font.mono, fontSize: t.d(12, 11.5) },
  openFile: { flexDirection: "row", alignItems: "center", gap: 5, height: 28, paddingHorizontal: 6 },
  openFileText: { color: t.colors.accent, fontFamily: font.medium, fontSize: t.d(12.5, 11.5) },
  path: { color: t.colors.muted, fontFamily: font.mono, fontSize: 12, paddingHorizontal: 13, paddingTop: 10, paddingBottom: 8 },
  todo: { flexDirection: "row", alignItems: "flex-start", gap: 10, paddingHorizontal: 13, paddingVertical: 5 },
  todoBox: { width: 17, height: 17, borderRadius: 5, borderWidth: 1.5, borderColor: t.colors.dim, alignItems: "center", justifyContent: "center", marginTop: 2 },
  todoText: { flex: 1, color: t.colors.foreground, fontFamily: font.regular, fontSize: t.d(14.5, 13), lineHeight: t.d(21, 19) },
  errText: { color: t.colors.blocked, fontFamily: font.mono, fontSize: t.d(12.5, 12), lineHeight: t.d(19, 17.5), padding: t.d(13, 9) },
}));

const str = (v: unknown) => (typeof v === "string" ? v : v === undefined || v === null ? "" : JSON.stringify(v, null, 2));
const field = (input: unknown, key: string): unknown => (input && typeof input === "object" ? (input as Record<string, unknown>)[key] : undefined);
const langOf = (path: string) => (/\.([a-z0-9]+)$/i.exec(path)?.[1] ?? "").toLowerCase();

/** The edits of a tool call as {path, before, after}: Edit, MultiEdit (edits[]), Write (a new file). */
export function editsOf(tool: ToolBlock): { path: string; before: string; after: string }[] {
  const { input, name } = tool;
  const path = str(field(input, "file_path") ?? field(input, "path") ?? field(input, "notebook_path"));
  if (name === "Write") return [{ path, before: "", after: str(field(input, "content")) }];
  const many = field(input, "edits");
  if (Array.isArray(many)) return many.map((e) => ({ path, before: str(field(e, "old_string")), after: str(field(e, "new_string")) }));
  if (field(input, "old_string") !== undefined || field(input, "new_string") !== undefined) return [{ path, before: str(field(input, "old_string")), after: str(field(input, "new_string")) }];
  return [];
}

/** A Codex apply_patch body (or any unified diff handed to a tool), else "". */
export function patchOf(tool: ToolBlock): string {
  const body = str(field(tool.input, "patch") ?? field(tool.input, "input") ?? (tool.name === "apply_patch" && typeof tool.input === "string" ? tool.input : ""));
  return /^\*\*\* Begin Patch|^@@ |^diff --git /m.test(body) ? body : "";
}

/** The header over a file's diff: its path, +/- counts, and "Open file" (the Files viewer on the agent's machine). */
function FileHead({ path, lines }: { path: string; lines: DiffLine[] }) {
  const s = useStyles();
  const t = useTheme();
  const chat = useChat();
  const absolute = path.startsWith("/") ? path : chat?.folder && path ? `${chat.folder}/${path}` : "";
  return (
    <View style={s.fileHead}>
      <Text style={s.filePath} numberOfLines={1} ellipsizeMode="head" selectable>{path}</Text>
      <DiffCount lines={lines} />
      {!!absolute && chat && (
        <Tap style={s.openFile} onPress={() => router.push({ pathname: "/file", params: { machine: chat.machine ?? "", path: absolute, address: chat.address } })} hitSlop={6} accessibilityLabel={`Open ${path}`}>
          <ExternalLink size={13} color={t.colors.accent} />
          <Text style={s.openFileText}>Open file</Text>
        </Tap>
      )}
    </View>
  );
}

/** What a tool call changes in files, as real line diffs. null when it is not an edit. */
export function ToolDiff({ tool, max }: { tool: ToolBlock; max?: number }) {
  const edits = editsOf(tool);
  const patch = edits.length ? "" : patchOf(tool);
  if (patch) {
    const lines = patchLines(patch);
    return (
      <View>
        <FileHead path={str(field(tool.input, "path")) || "patch"} lines={lines} />
        <DiffLines lines={lines} max={max} />
      </View>
    );
  }
  if (!edits.length) return null;
  return (
    <View>
      {edits.map((e, i) => {
        const lines = lineDiff(e.before, e.after);
        return (
          <View key={i}>
            {i === 0 ? <FileHead path={e.path} lines={edits.length > 1 ? edits.flatMap((x) => lineDiff(x.before, x.after)) : lines} /> : <View style={{ height: 1 }} />}
            <DiffLines lines={lines} max={max} />
          </View>
        );
      })}
    </View>
  );
}

function Detail({ tool }: { tool: ToolBlock }) {
  const s = useStyles();
  const t = useTheme();
  const { input, result, name } = tool;
  const path = str(field(input, "file_path") ?? field(input, "path") ?? field(input, "notebook_path"));
  let top = null;
  if (name === "Bash" || name === "BashOutput") top = <CodeBlock flat code={str(field(input, "command")) || tool.summary} lang="bash" title="command" />;
  else if (editsOf(tool).length || patchOf(tool)) top = <ToolDiff tool={tool} max={300} />;
  else if (name === "TodoWrite" && Array.isArray(field(input, "todos")))
    top = (
      <View style={{ paddingVertical: 8 }}>
        {(field(input, "todos") as { content?: string; status?: string }[]).map((todo, i) => {
          const done = todo.status === "completed";
          const doing = todo.status === "in_progress";
          return (
            <View key={i} style={s.todo}>
              {doing ? <View style={{ width: 17, height: 21, alignItems: "center", justifyContent: "center" }}><Spinner size={14} /></View> : <View style={[s.todoBox, done && { backgroundColor: t.colors.ansi2, borderColor: t.colors.ansi2 }]}>{done && <Check size={11} color={t.colors.background} strokeWidth={3.5} />}</View>}
              <Text style={[s.todoText, done && { color: t.colors.dim, textDecorationLine: "line-through" }]}>{todo.content}</Text>
            </View>
          );
        })}
      </View>
    );
  else if (name === "Read" && path) top = <Text style={s.path} selectable>{path}</Text>;
  else top = <CodeBlock flat code={str(input)} lang="json" title="input" maxHeight={220} />;

  const showResult = result && result.text.trim() && name !== "TodoWrite";
  return (
    <Animated.View entering={FadeIn.duration(180)} style={isDesktop ? s.deskDetail : s.detail}>
      {top}
      {showResult &&
        (result.isError ? (
          <View style={{ borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.colors.border, backgroundColor: alpha(t.colors.blocked, 0.07) }}>
            <Text style={s.errText} selectable>{result.text}</Text>
          </View>
        ) : (
          <View style={{ borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.colors.border }}>
            <CodeBlock flat code={result.text} lang={name === "Read" ? langOf(path) : ""} title={name === "Read" ? "contents" : "output"} maxHeight={280} />
          </View>
        ))}
      {!result && <Text style={[s.label, { paddingBottom: 12 }]}>Running…</Text>}
    </Animated.View>
  );
}

const ToolRow = memo(function ToolRow({ tool }: { tool: ToolBlock }) {
  const s = useStyles();
  const t = useTheme();
  const [open, setOpen] = useState(false);
  const Icon = ICONS[tool.name] ?? Wrench;
  const error = tool.result?.isError;
  const chevron = useAnimatedStyle(() => ({ transform: [{ rotate: withTiming(open ? "90deg" : "0deg", { duration: 160 }) }] }));
  return (
    <View>
      <Tap style={s.row} scale={0.99} onPress={() => setOpen((o) => !o)} accessibilityLabel={`${tool.name} ${tool.summary}`}>
        <Icon size={t.d(16, 13)} color={error ? t.colors.blocked : t.colors.muted} strokeWidth={2} />
        <Text style={[s.name, error && { color: t.colors.blocked }]}>{tool.name}</Text>
        <Text style={[s.summary, error && { color: alpha(t.colors.blocked, 0.8) }]} numberOfLines={1}>{tool.summary}</Text>
        {/* a subagent (Task / Agent): how far it is */}
        {tool.subagent && (
          <Text style={s.sub} numberOfLines={1}>
            {tool.subagent.messages} {tool.subagent.messages === 1 ? "step" : "steps"}{!tool.subagent.done && tool.subagent.lastTool ? ` · ${tool.subagent.lastTool}` : ""}
          </Text>
        )}
        {!tool.result || (tool.subagent && !tool.subagent.done) ? <Spinner size={t.d(14, 11)} /> : error ? <X size={t.d(15, 12)} color={t.colors.blocked} strokeWidth={2.4} /> : null}
        <Animated.View style={chevron}><ChevronRight size={t.d(15, 12)} color={t.colors.dim} /></Animated.View>
      </Tap>
      {open && <Detail tool={tool} />}
    </View>
  );
});

/** Consecutive tool calls of one message, joined in one card. */
export const ToolGroup = memo(function ToolGroup({ tools }: { tools: ToolBlock[] }) {
  const s = useStyles();
  if (isDesktop) return <DesktopTools tools={tools} />;
  return (
    <Animated.View layout={LinearTransition.duration(180)} style={s.group}>
      {tools.map((tool, i) => (
        <View key={tool.id}>
          {i > 0 && <View style={s.sep} />}
          <ToolRow tool={tool} />
        </View>
      ))}
    </Animated.View>
  );
});

/** This many finished calls in a row fold into one line on the desktop layout. */
const FOLD_FROM = 3;

/** "4 Bash calls", or "6 tool calls: Bash x3, Read x2, Edit". */
export function runLabel(tools: { name: string }[]): string {
  const counts = new Map<string, number>();
  for (const tool of tools) counts.set(tool.name, (counts.get(tool.name) ?? 0) + 1);
  if (counts.size === 1) return `${tools.length} ${tools[0]!.name} ${tools.length === 1 ? "call" : "calls"}`;
  return `${tools.length} tool calls: ${[...counts].map(([name, n]) => (n > 1 ? `${name} x${n}` : name)).join(", ")}`;
}

/** Desktop layout: thin rows, no card. A finished run of FOLD_FROM or more is one line until it is clicked. */
function DesktopTools({ tools }: { tools: ToolBlock[] }) {
  const s = useStyles();
  const t = useTheme();
  const [open, setOpen] = useState(false);
  const running = tools.some((tool) => !tool.result || (tool.subagent && !tool.subagent.done));
  const folds = tools.length >= FOLD_FROM && !running;
  const errors = tools.filter((tool) => tool.result?.isError).length;
  return (
    <View>
      {folds && (
        <Tap style={s.row} scale={0.99} haptic={false} onPress={() => setOpen((o) => !o)} accessibilityLabel={runLabel(tools)} accessibilityState={{ expanded: open }}>
          <Wrench size={t.z(13)} color={t.colors.dim} strokeWidth={2} />
          <Text style={s.runText} numberOfLines={1}>{runLabel(tools)}</Text>
          {errors > 0 && <Text style={[s.sub, { color: t.colors.blocked }]}>{errors} failed</Text>}
          <ChevronRight size={t.z(12)} color={t.colors.dim} style={{ transform: [{ rotate: open ? "90deg" : "0deg" }] }} />
        </Tap>
      )}
      {(!folds || open) && (
        <View style={folds && { marginLeft: 12 }}>
          {tools.map((tool) => (
            <ToolRow key={tool.id} tool={tool} />
          ))}
        </View>
      )}
    </View>
  );
}
