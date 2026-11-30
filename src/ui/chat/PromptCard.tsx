// What a blocked agent is waiting on: its question and one big button per choice.
// A press sends that choice's keys to the terminal (session.keys).
import { ChevronDown, CircleHelp } from "lucide-react-native";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import Animated, { FadeInDown, FadeOutDown } from "react-native-reanimated";
import type { ChatPrompt } from "../../core/contract";
import * as haptics from "../haptics";
import { Tap } from "../kit";
import { alpha, font, themed, useTheme } from "../theme";

const useStyles = themed((t) => ({
  card: { borderRadius: 20, borderWidth: 1, borderColor: alpha(t.colors.blocked, 0.5), backgroundColor: t.colors.popover, padding: 13, gap: 9, shadowColor: "#000", shadowOpacity: 0.3, shadowRadius: 18, shadowOffset: { width: 0, height: 8 }, elevation: 10 },
  head: { flexDirection: "row", alignItems: "center", gap: 7 },
  needs: { color: t.colors.blocked, fontFamily: font.semibold, fontSize: 13 },
  foldedQuestion: { flex: 1, color: t.colors.muted, fontFamily: font.regular, fontSize: 13.5 },
  question: { color: t.colors.foreground, fontFamily: font.semibold, fontSize: 16.5, lineHeight: 23 },
  detailBox: { borderRadius: 10, backgroundColor: t.colors.chrome, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border, paddingHorizontal: 12, paddingVertical: 10 },
  detail: { color: t.colors.terminal_foreground, fontFamily: font.mono, fontSize: 13, lineHeight: 19 },
  option: { minHeight: 46, borderRadius: 14, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 12, paddingVertical: 8 },
  key: { width: 24, height: 24, borderRadius: 7, alignItems: "center", justifyContent: "center" },
  keyText: { fontFamily: font.monoMedium, fontSize: 12.5 },
  optionText: { flex: 1, fontFamily: font.semibold, fontSize: 15, lineHeight: 20 },
}));

export function PromptCard({ prompt, onPick }: { prompt: ChatPrompt; onPick: (keys: string[]) => Promise<void> | void }) {
  const s = useStyles();
  const t = useTheme();
  const [sent, setSent] = useState<number | null>(null);
  // folded = one line, so the conversation above can be read before answering
  const [folded, setFolded] = useState(false);
  const [question, ...rest] = prompt.question.split("\n");
  const detail = rest.join("\n").trim();
  return (
    <Animated.View entering={FadeInDown.springify().damping(20).stiffness(220)} exiting={FadeOutDown.duration(160)} style={s.card}>
      <Tap style={s.head} onPress={() => setFolded((f) => !f)} scale={0.99} hitSlop={8} accessibilityLabel={folded ? "Show the choices" : "Hide the choices"}>
        <CircleHelp size={15} color={t.colors.blocked} strokeWidth={2.2} />
        <Text style={s.needs}>Needs you</Text>
        {folded && <Text style={s.foldedQuestion} numberOfLines={1}>{question}</Text>}
        <View style={{ flex: folded ? 0 : 1 }} />
        <ChevronDown size={18} color={t.colors.dim} style={{ transform: [{ rotate: folded ? "180deg" : "0deg" }] }} />
      </Tap>
      {!folded && <Text style={s.question}>{question}</Text>}
      {!folded && !!detail && (
        <View style={s.detailBox}>
          <Text style={s.detail} selectable numberOfLines={5}>{detail}</Text>
        </View>
      )}
      {!folded && <View style={{ gap: 7, marginTop: 2 }}>
        {prompt.options.map((o, i) => {
          const primary = i === 0;
          const no = /^(no\b|cancel|deny|reject)/i.test(o.label);
          const bg = primary ? t.colors.solid : t.colors.hover;
          const fg = primary ? t.colors.solid_foreground : no ? t.colors.muted : t.colors.foreground;
          return (
            <Tap
              key={i}
              disabled={sent !== null}
              haptic={false}
              style={[s.option, { backgroundColor: bg }, !primary && { borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border }, sent !== null && sent !== i && { opacity: 0.4 }]}
              onPress={async () => {
                haptics.bump();
                setSent(i);
                try {
                  await onPick(o.keys);
                } finally {
                  setTimeout(() => setSent(null), 1200);
                }
              }}
            >
              <View style={[s.key, { backgroundColor: primary ? alpha(t.colors.solid_foreground, 0.12) : t.colors.hover }]}>
                <Text style={[s.keyText, { color: primary ? t.colors.solid_foreground : t.colors.dim }]}>{o.keys.length === 1 && o.keys[0]!.length === 1 ? o.keys[0] : i + 1}</Text>
              </View>
              <Text style={[s.optionText, { color: fg }]}>{o.label}</Text>
            </Tap>
          );
        })}
      </View>}
    </Animated.View>
  );
}
