// One chat message: user bubbles on the right, the assistant's text across the width (markdown),
// thinking folded, tool calls as rows, images as thumbnails.
import { Image } from "expo-image";
import * as Clipboard from "expo-clipboard";
import { ChevronRight, Copy, Ellipsis, FileCode2, Lightbulb, Quote, RotateCcw, Share as ShareIcon, TextSelect } from "lucide-react-native";
import { memo, useState } from "react";
import { Platform, Pressable, Share, Text, View } from "react-native";
import Animated, { FadeIn, useAnimatedStyle, withTiming } from "react-native-reanimated";
import type { ChatBlock, ChatMessage } from "../../core/contract";
import { Spinner } from "../bits";
import { getDraft, setDraft } from "../drafts";
import { clock } from "../format";
import * as haptics from "../haptics";
import { Tap } from "../kit";
import { sheet, toast } from "../overlay";
import { alpha, font, themed, useTheme } from "../theme";
import { useChat } from "./context";
import { Markdown } from "./Markdown";
import { stale } from "./outbox-logic";
import { openSelectText } from "./SelectText";
import { openImage, sendMessage, type Out } from "./store";
import { ToolGroup, type ToolBlock } from "./Tools";

const useStyles = themed((t) => ({
  user: { alignSelf: "flex-end", maxWidth: "86%", alignItems: "flex-end", gap: 6 },
  bubble: { backgroundColor: t.colors.raised, borderRadius: 21, borderBottomRightRadius: 7, paddingHorizontal: 15, paddingVertical: 10 },
  userText: { color: t.colors.foreground, fontFamily: font.regular, fontSize: 16, lineHeight: 23 },
  assistant: { gap: 12 },
  more: { alignSelf: "flex-start", paddingVertical: 2, marginTop: -4 },
  system: { alignSelf: "center", color: t.colors.dim, fontFamily: font.medium, fontSize: 12.5, paddingVertical: 2 },
  time: { color: t.colors.dim, fontFamily: font.regular, fontSize: 11.5, alignSelf: "flex-end", marginRight: 4 },
  think: { flexDirection: "row", alignItems: "center", gap: 7, alignSelf: "flex-start", paddingVertical: 3 },
  thinkLabel: { color: t.colors.dim, fontFamily: font.medium, fontSize: 14 },
  thinkBody: { borderLeftWidth: 2, borderLeftColor: t.colors.border, paddingLeft: 12, marginTop: 6, marginLeft: 6 },
  outAction: { color: t.colors.muted, fontFamily: font.semibold, fontSize: 12.5 },
  found: { borderWidth: 1.5, borderColor: t.colors.working },
  foundWide: { borderRadius: 12, backgroundColor: alpha(t.colors.working, 0.1), marginHorizontal: -8, paddingHorizontal: 8, paddingVertical: 6 },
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
          <Markdown text={text} dim selectable />
        </Animated.View>
      )}
    </View>
  );
}

function Picture({ block }: { block: Extract<ChatBlock, { kind: "image" }> }) {
  const s = useStyles();
  if (!block.base64) return <Text style={s.imageMissing}>Image</Text>;
  const uri = `data:${block.mediaType};base64,${block.base64}`;
  return (
    <Tap onPress={() => openImage(uri)} scale={0.98} accessibilityLabel="Open the image">
      <Image source={{ uri }} style={s.image} contentFit="cover" transition={150} />
    </Tap>
  );
}

/** A message's words: its text blocks joined (markdown as written). */
export const messageText = (m: ChatMessage) => m.blocks.map((b) => (b.kind === "text" ? b.text : "")).filter(Boolean).join("\n\n");

/** Markdown with its marks taken off, for a plain copy. */
const plain = (md: string) =>
  md
    .replace(/```[a-z]*\n?/gi, "")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");

/** Long-press on a message: copy, share, quote it into the message box, send a prompt again. */
function useActions(m: ChatMessage) {
  const chat = useChat();
  return () => {
    const body = messageText(m);
    if (!body) return;
    haptics.bump();
    sheet({
      title: m.role === "user" ? "Your message" : "The agent's answer",
      message: body.length > 140 ? `${body.slice(0, 140).trim()}…` : body,
      actions: [
        { label: "Copy", icon: Copy, onPress: () => void Clipboard.setStringAsync(m.role === "user" ? body : plain(body)).then(() => toast("Copied", "ok")) },
        { label: "Select text", icon: TextSelect, onPress: () => openSelectText(m.role === "user" ? body : plain(body)) },
        ...(m.role === "assistant" ? [{ label: "Copy as Markdown", icon: FileCode2, onPress: () => void Clipboard.setStringAsync(body).then(() => toast("Copied", "ok")) }] : []),
        ...(Platform.OS !== "web" ? [{ label: "Share", icon: ShareIcon, onPress: () => void Share.share({ message: body }).catch(() => {}) }] : []),
        ...(chat
          ? [
              {
                label: "Quote in my message",
                icon: Quote,
                onPress: () => {
                  const quoted = body.split("\n").map((l) => `> ${l}`).join("\n");
                  const now = getDraft(chat.key);
                  setDraft(chat.key, `${now ? `${now.trimEnd()}\n\n` : ""}${quoted}\n\n`);
                },
              },
              ...(m.role === "user" ? [{ label: "Send this prompt again", icon: RotateCcw, onPress: () => void sendMessage(chat.session, chat.key, body) }] : []),
            ]
          : []),
      ],
    });
  };
}

/** What a message on its way says under it, and what can be done with it. */
function outStatus(out: Out, now: number, online: boolean): { label: string; busy?: boolean; alert?: "bad" | "warn"; action?: string; canDrop?: boolean; canPush?: boolean } {
  switch (out.state) {
    case "sending":
      return { label: now - (out.sentAt ?? out.time) > 5000 ? "Still sending…" : "Sending…", busy: true };
    case "queued":
      return { label: "Queued: it reads this when the turn ends", canDrop: true, canPush: true };
    case "sent":
      return { label: "Sent", canDrop: true };
    case "waiting":
      // never sent by itself after 10 minutes: the agent may have moved on
      return stale(out, now) ? { label: "Not sent yet", alert: "warn", action: "Send now", canDrop: true } : { label: !online ? "Waiting for the connection" : out.error ? `Waiting: ${out.error}` : "Waiting to be sent", canDrop: true };
    case "unsure":
      // it settles by itself (outbox-logic.ts verdict); the person is only asked when it cannot
      if (!out.ask) return online ? { label: "Checking if it arrived…", busy: true, canDrop: true } : { label: "Waiting for the connection", canDrop: true };
      return { label: out.error ? `May not have arrived. ${out.error}` : "May not have arrived", alert: "warn", action: "Send again", canDrop: true };
    case "failed":
      return { label: `Not sent${out.error ? `: ${out.error}` : ""}`, alert: "bad", action: "Retry", canDrop: true };
  }
}

/** A message that was just sent and is not in the transcript yet, with where it is. */
export const OutBubble = memo(function OutBubble({ out, now, online, onRetry, onDrop, onPush }: { out: Out; now: number; /** the host is connected */ online: boolean; onRetry: () => void; onDrop: () => void; /** queued: ctrl+enter, like the terminal */ onPush?: () => void }) {
  const s = useStyles();
  const t = useTheme();
  const st = outStatus(out, now, online);
  const color = st.alert === "bad" ? t.colors.blocked : st.alert === "warn" ? t.colors.working : undefined;
  return (
    <View style={s.user}>
      <View style={[s.bubble, { opacity: color ? 1 : 0.72 }, !!color && { borderWidth: 1, borderColor: color }]}>
        <Text style={s.userText} selectable>{out.text}</Text>
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: st.action || st.canDrop || st.canPush ? 12 : 6, marginRight: 4 }}>
        {st.busy && <Spinner size={11} color={t.colors.dim} />}
        <Text style={[s.time, color && { color }, { flexShrink: 1 }]} numberOfLines={3}>{st.label}</Text>
        {!!st.action && (
          <Tap onPress={onRetry} hitSlop={10} accessibilityLabel={st.action === "Send now" ? "Send this message now" : "Check the chat, then send it if it is not there"}>
            <Text style={[s.outAction, { color: t.colors.accent }]}>{st.action}</Text>
          </Tap>
        )}
        {/* Claude Code's ctrl+enter: the queued message is read now (ctrl+b left it queued, 2026-12-22) */}
        {st.canPush && !!onPush && (
          <Tap onPress={onPush} hitSlop={10} accessibilityLabel="Send it now: ctrl+enter, the agent reads it without waiting for the turn to end">
            <Text style={[s.outAction, { color: t.colors.accent }]}>Send now</Text>
          </Tap>
        )}
        {st.canDrop && (
          <Tap onPress={onDrop} hitSlop={10} accessibilityLabel="Delete this message">
            <Text style={s.outAction}>Delete</Text>
          </Tap>
        )}
      </View>
    </View>
  );
});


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

export const Message = memo(function Message({ message: m, now, found }: { message: ChatMessage; now: number; /** the in-chat search is on this message */ found?: boolean }) {
  const s = useStyles();
  const t = useTheme();
  const actions = useActions(m);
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
          <Pressable style={[s.bubble, found && s.found]} onLongPress={actions} delayLongPress={350}>
            <Text style={s.userText}>{text}</Text>
          </Pressable>
        )}
        <Text style={s.time}>{clock(m.time, now)}</Text>
      </View>
    );
  }
  const shown = parts(m.blocks);
  const last = shown[shown.length - 1];
  return (
    // No Pressable here: on iOS a pressed Pressable is the JS responder, and React Native then stops every scroll view
    // inside it (code, diffs, tables). A long press selects text; the actions are the ⋯ under the answer.
    <View style={[s.assistant, found && s.foundWide]}>
      {shown.map((p) =>
        p.kind === "tools" ? (
          <ToolGroup key={p.key} tools={p.tools} />
        ) : p.block.kind === "text" ? (
          <Markdown key={p.key} text={p.block.text} selectable />
        ) : p.block.kind === "thinking" ? (
          <Thinking key={p.key} text={p.block.text} />
        ) : (
          <Picture key={p.key} block={p.block} />
        ),
      )}
      {last?.kind === "block" && last.block.kind === "text" && (
        <Tap style={s.more} onPress={actions} haptic={false} hitSlop={8} accessibilityLabel="Copy, share or quote this answer">
          <Ellipsis size={17} color={t.colors.dim} />
        </Tap>
      )}
    </View>
  );
});
