// Tool calls in the chat: compact rows (icon, name, one-line summary) joined into one card.
// Tap a row to see what went in and what came back; errors are red; a call still running spins.
import { Bot, Check, ChevronRight, FilePen, FilePlus2, FileText, FolderSearch, Globe, ListTodo, Search, SquareTerminal, Wrench, X, type LucideIcon } from "lucide-react-native";
import { memo, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import Animated, { FadeIn, LinearTransition, useAnimatedStyle, withTiming } from "react-native-reanimated";
import type { ChatBlock } from "../../core/contract";
import { Spinner } from "../bits";
import { Tap } from "../kit";
import { alpha, font, themed, useTheme } from "../theme";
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
};

const useStyles = themed((t) => ({
  group: { borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border, backgroundColor: t.colors.canvas, overflow: "hidden" },
  row: { minHeight: 44, flexDirection: "row", alignItems: "center", gap: 10, paddingLeft: 12, paddingRight: 10, paddingVertical: 9 },
  name: { color: t.colors.foreground, fontFamily: font.semibold, fontSize: 14 },
  summary: { flex: 1, color: t.colors.muted, fontFamily: font.mono, fontSize: 12.5 },
  sep: { height: StyleSheet.hairlineWidth, backgroundColor: t.colors.border, marginLeft: 38 },
  detail: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.colors.border },
  label: { color: t.colors.dim, fontFamily: font.medium, fontSize: 11.5, letterSpacing: 0.4, textTransform: "uppercase", paddingHorizontal: 13, paddingTop: 10, paddingBottom: 6 },
  diffLine: { fontFamily: font.mono, fontSize: 12.5, lineHeight: 19, paddingHorizontal: 13 },
  path: { color: t.colors.muted, fontFamily: font.mono, fontSize: 12, paddingHorizontal: 13, paddingTop: 10, paddingBottom: 8 },
  todo: { flexDirection: "row", alignItems: "flex-start", gap: 10, paddingHorizontal: 13, paddingVertical: 5 },
  todoBox: { width: 17, height: 17, borderRadius: 5, borderWidth: 1.5, borderColor: t.colors.dim, alignItems: "center", justifyContent: "center", marginTop: 2 },
  todoText: { flex: 1, color: t.colors.foreground, fontFamily: font.regular, fontSize: 14.5, lineHeight: 21 },
  errText: { color: t.colors.blocked, fontFamily: font.mono, fontSize: 12.5, lineHeight: 19, padding: 13 },
}));

const str = (v: unknown) => (typeof v === "string" ? v : v === undefined || v === null ? "" : JSON.stringify(v, null, 2));
const field = (input: unknown, key: string): unknown => (input && typeof input === "object" ? (input as Record<string, unknown>)[key] : undefined);
const langOf = (path: string) => (/\.([a-z0-9]+)$/i.exec(path)?.[1] ?? "").toLowerCase();

function Diff({ before, after }: { before: string; after: string }) {
  const s = useStyles();
  const t = useTheme();
  return (
    <View style={{ paddingBottom: 8 }}>
      {before.split("\n").map((l, i) => (
        <Text key={`-${i}`} style={[s.diffLine, { color: t.colors.ansi1, backgroundColor: alpha(t.colors.ansi1, 0.1) }]} selectable>- {l}</Text>
      ))}
      {after.split("\n").map((l, i) => (
        <Text key={`+${i}`} style={[s.diffLine, { color: t.colors.ansi2, backgroundColor: alpha(t.colors.ansi2, 0.1) }]} selectable>+ {l}</Text>
      ))}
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
  else if ((name === "Edit" || name === "MultiEdit") && field(input, "old_string") !== undefined)
    top = (
      <>
        <Text style={s.path} selectable>{path}</Text>
        <Diff before={str(field(input, "old_string"))} after={str(field(input, "new_string"))} />
      </>
    );
  else if (name === "Write") top = <CodeBlock flat code={str(field(input, "content"))} lang={langOf(path)} title={path} maxHeight={280} />;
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
    <Animated.View entering={FadeIn.duration(180)} style={s.detail}>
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
        <Icon size={16} color={error ? t.colors.blocked : t.colors.muted} strokeWidth={2} />
        <Text style={[s.name, error && { color: t.colors.blocked }]}>{tool.name}</Text>
        <Text style={[s.summary, error && { color: alpha(t.colors.blocked, 0.8) }]} numberOfLines={1}>{tool.summary}</Text>
        {!tool.result ? <Spinner size={14} /> : error ? <X size={15} color={t.colors.blocked} strokeWidth={2.4} /> : null}
        <Animated.View style={chevron}><ChevronRight size={15} color={t.colors.dim} /></Animated.View>
      </Tap>
      {open && <Detail tool={tool} />}
    </View>
  );
});

/** Consecutive tool calls of one message, joined in one card. */
export const ToolGroup = memo(function ToolGroup({ tools }: { tools: ToolBlock[] }) {
  const s = useStyles();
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
