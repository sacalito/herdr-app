// The agent's todo list (its latest TodoWrite), pinned above the message box: one line when folded
// ("2 of 5 · what it is on now"), the whole list when open.
import { Check, ChevronUp, ListTodo } from "lucide-react-native";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import Animated, { FadeIn, LinearTransition } from "react-native-reanimated";
import type { TodoItem } from "../../core/contract";
import { Spinner } from "../bits";
import { Tap } from "../kit";
import { font, themed, useTheme } from "../theme";

const useStyles = themed((t) => ({
  box: { borderRadius: t.d(16, 9), borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border, backgroundColor: t.colors.popover, overflow: "hidden" },
  head: { flexDirection: "row", alignItems: "center", gap: 9, height: t.d(40, 30), paddingHorizontal: 12 },
  count: { color: t.colors.muted, fontFamily: font.semibold, fontSize: t.d(13, 12), fontVariant: ["tabular-nums"] },
  now: { flex: 1, color: t.colors.foreground, fontFamily: font.regular, fontSize: t.d(13.5, 12.5) },
  bar: { height: 2, backgroundColor: t.colors.hover },
  fill: { height: 2, backgroundColor: t.colors.ansi2 },
  row: { flexDirection: "row", alignItems: "flex-start", gap: 10, paddingHorizontal: 13, paddingVertical: 5 },
  box17: { width: 17, height: 17, borderRadius: 5, borderWidth: 1.5, borderColor: t.colors.dim, alignItems: "center", justifyContent: "center", marginTop: 2 },
  text: { flex: 1, color: t.colors.foreground, fontFamily: font.regular, fontSize: t.d(14, 13), lineHeight: t.d(21, 19) },
}));

export function TodoStrip({ todos, working }: { todos: TodoItem[]; working: boolean }) {
  const s = useStyles();
  const t = useTheme();
  const [open, setOpen] = useState(false);
  const done = todos.filter((x) => x.status === "completed").length;
  const current = todos.find((x) => x.status === "in_progress") ?? todos.find((x) => x.status === "pending");
  if (!todos.length || done === todos.length) return null;
  return (
    <Animated.View layout={LinearTransition.duration(180)} style={s.box}>
      <Tap style={s.head} scale={0.99} onPress={() => setOpen((o) => !o)} accessibilityLabel={`Todos: ${done} of ${todos.length} done. ${open ? "Hide" : "Show"} the list`}>
        {working && current?.status === "in_progress" ? <Spinner size={14} /> : <ListTodo size={15} color={t.colors.muted} />}
        <Text style={s.count}>{done} of {todos.length}</Text>
        <Text style={s.now} numberOfLines={1}>{open ? "Todos" : current?.text}</Text>
        <ChevronUp size={16} color={t.colors.dim} style={{ transform: [{ rotate: open ? "180deg" : "0deg" }] }} />
      </Tap>
      <View style={s.bar}>
        <View style={[s.fill, { width: `${(done / todos.length) * 100}%` }]} />
      </View>
      {open && (
        <Animated.View entering={FadeIn.duration(160)} style={{ paddingVertical: 7 }}>
          {todos.map((todo, i) => {
            const isDone = todo.status === "completed";
            return (
              <View key={i} style={s.row}>
                {todo.status === "in_progress" ? (
                  <View style={{ width: 17, height: 21, alignItems: "center", justifyContent: "center" }}><Spinner size={14} /></View>
                ) : (
                  <View style={[s.box17, isDone && { backgroundColor: t.colors.ansi2, borderColor: t.colors.ansi2 }]}>{isDone && <Check size={11} color={t.colors.background} strokeWidth={3.5} />}</View>
                )}
                <Text style={[s.text, isDone && { color: t.colors.dim, textDecorationLine: "line-through" }]}>{todo.text}</Text>
              </View>
            );
          })}
        </Animated.View>
      )}
    </Animated.View>
  );
}
