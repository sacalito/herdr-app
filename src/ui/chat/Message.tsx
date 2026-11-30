// One chat message: user bubbles on the right, the assistant's text across the width (markdown),
// thinking folded, tool calls as rows, images as thumbnails.
import { Image } from "expo-image";
import { ChevronRight, Lightbulb } from "lucide-react-native";
import { memo, useState } from "react";
import { Text, View } from "react-native";
import Animated, { FadeIn, useAnimatedStyle, withTiming } from "react-native-reanimated";
import type { ChatBlock, ChatMessage } from "../../core/contract";
import { clock } from "../format";
import { Tap } from "../kit";
import { font, themed, useTheme } from "../theme";
import { Markdown } from "./Markdown";
import { ToolGroup, type ToolBlock } from "./Tools";

const useStyles = themed((t) => ({
  user: { alignSelf: "flex-end", maxWidth: "86%", alignItems: "flex-end", gap: 6 },
  bubble: { backgroundColor: t.colors.raised, borderRadius: 21, borderBottomRightRadius: 7, paddingHorizontal: 15, paddingVertical: 10 },
  userText: { color: t.colors.foreground, fontFamily: font.regular, fontSize: 16, lineHeight: 23 },
  assistant: { gap: 12 },
  system: { alignSelf: "center", color: t.colors.dim, fontFamily: font.medium, fontSize: 12.5, paddingVertical: 2 },
  time: { color: t.colors.dim, fontFamily: font.regular, fontSize: 11.5, alignSelf: "flex-end", marginRight: 4 },
  think: { flexDirection: "row", alignItems: "center", gap: 7, alignSelf: "flex-start", paddingVertical: 3 },
  thinkLabel: { color: t.colors.dim, fontFamily: font.medium, fontSize: 14 },
  thinkBody: { borderLeftWidth: 2, borderLeftColor: t.colors.border, paddingLeft: 12, marginTop: 6, marginLeft: 6 },
  image: { width: 220, height: 134, borderRadius: 16, backgroundColor: t.colors.raised },
  imageMissing: { color: t.colors.dim, fontFamily: font.regular, fontSize: 13, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 12, backgroundColor: t.colors.hover, overflow: "hidden" },
}));

function Thinking({ text }: { text: string }) {
  const s = useStyles();
  const t = useTheme();
  const [open, setOpen] = useState(false);
  const chevron = useAnimatedStyle(() => ({ transform: [{ rotate: withTiming(open ? "90deg" : "0deg", { duration: 160 }) }] }));
  return (
    <View>
      <Tap style={s.think} onPress={() => setOpen((o) => !o)} scale={0.98} hitSlop={6}>
        <Lightbulb size={15} color={t.colors.dim} />
        <Text style={s.thinkLabel}>Thought</Text>
        <Animated.View style={chevron}><ChevronRight size={14} color={t.colors.dim} /></Animated.View>
      </Tap>
      {open && (
        <Animated.View entering={FadeIn.duration(180)} style={s.thinkBody}>
          <Markdown text={text} dim />
        </Animated.View>
      )}
    </View>
  );
}

function Picture({ block }: { block: Extract<ChatBlock, { kind: "image" }> }) {
  const s = useStyles();
  if (!block.base64) return <Text style={s.imageMissing}>Image</Text>;
  return <Image source={{ uri: `data:${block.mediaType};base64,${block.base64}` }} style={s.image} contentFit="cover" transition={150} />;
}

type Part = { kind: "tools"; tools: ToolBlock[]; key: string } | { kind: "block"; block: Exclude<ChatBlock, { kind: "tool" }>; key: string };

/** Joins consecutive tool blocks, so they draw as one card. */
function parts(blocks: ChatBlock[]): Part[] {
  const out: Part[] = [];
  blocks.forEach((b, i) => {
    const last = out[out.length - 1];
    if (b.kind === "tool") {
      if (last?.kind === "tools") last.tools.push(b);
      else out.push({ kind: "tools", tools: [b], key: `t${b.id}` });
    } else if (b.kind !== "text" || b.text.trim()) out.push({ kind: "block", block: b, key: `b${i}` });
  });
  return out;
}

export const Message = memo(function Message({ message: m, now }: { message: ChatMessage; now: number }) {
  const s = useStyles();
  if (m.role === "system") {
    const text = m.blocks.map((b) => (b.kind === "text" ? b.text : "")).join(" ").trim();
    return text ? <Text style={s.system}>{text}</Text> : null;
  }
  if (m.role === "user") {
    const text = m.blocks.map((b) => (b.kind === "text" ? b.text : "")).filter(Boolean).join("\n\n");
    const images = m.blocks.filter((b): b is Extract<ChatBlock, { kind: "image" }> => b.kind === "image");
    return (
      <View style={s.user}>
        {images.map((b, i) => <Picture key={i} block={b} />)}
        {!!text && (
          <View style={s.bubble}>
            <Text style={s.userText} selectable>{text}</Text>
          </View>
        )}
        <Text style={s.time}>{clock(m.time, now)}</Text>
      </View>
    );
  }
  return (
    <View style={s.assistant}>
      {parts(m.blocks).map((p) =>
        p.kind === "tools" ? (
          <ToolGroup key={p.key} tools={p.tools} />
        ) : p.block.kind === "text" ? (
          <Markdown key={p.key} text={p.block.text} />
        ) : p.block.kind === "thinking" ? (
          <Thinking key={p.key} text={p.block.text} />
        ) : (
          <Picture key={p.key} block={p.block} />
        ),
      )}
    </View>
  );
});
