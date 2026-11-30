// The message box: multiline text, Send, Stop while the agent works, and attachments.
// An attachment (clipboard image, photo, file) is sent to the agent's machine right away (session.put),
// and shows as a chip; its path is added after the text when the message is sent.
import { Image } from "expo-image";
import { ArrowUp, Camera, ClipboardPaste, File as FileIcon, Image as ImageIcon, Paperclip, Plus, Square, X } from "lucide-react-native";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Platform, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import Animated, { FadeIn, FadeInDown, FadeOut, FadeOutDown, LinearTransition, ZoomIn, ZoomOut } from "react-native-reanimated";
import type { HerdrSession } from "../../core/contract";
import { Spinner } from "../bits";
import { setDraft, useDraft } from "../drafts";
import { quote } from "../format";
import * as haptics from "../haptics";
import { Tap } from "../kit";
import { sheet, toast } from "../overlay";
import { alpha, font, themed, useTheme } from "../theme";
import { SLASH_COMMANDS, clearRunning, openResume, resumeQuery, setRunning, slashCommand } from "./commands";
import { clipboardHasImage, clipboardImage, pickFiles, pickPhotos, takePhoto, type Picked } from "./attach";

type Chip = { id: number; name: string; preview?: string; path?: string; failed?: boolean };
let chipId = 0;

const useStyles = themed((t) => ({
  box: { borderRadius: 26, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border, backgroundColor: t.colors.popover, paddingHorizontal: 6, paddingVertical: 6, shadowColor: "#000", shadowOpacity: t.light ? 0.08 : 0.28, shadowRadius: 14, shadowOffset: { width: 0, height: 4 }, elevation: 6 },
  row: { flexDirection: "row", alignItems: "flex-end", gap: 4 },
  input: { flex: 1, minHeight: 40, maxHeight: 148, color: t.colors.foreground, fontFamily: font.regular, fontSize: 16.5, lineHeight: 22, paddingHorizontal: 6, paddingTop: 9, paddingBottom: 9 },
  round: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center" },
  chips: { gap: 8, paddingHorizontal: 6, paddingTop: 4, paddingBottom: 8 },
  chip: { width: 64, height: 64, borderRadius: 14, backgroundColor: t.colors.hover, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border, overflow: "hidden", alignItems: "center", justifyContent: "center" },
  chipFile: { width: 148, flexDirection: "row", gap: 8, paddingHorizontal: 10, justifyContent: "flex-start" },
  chipName: { flex: 1, color: t.colors.foreground, fontFamily: font.medium, fontSize: 12.5 },
  chipBusy: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, alignItems: "center", justifyContent: "center", backgroundColor: alpha(t.colors.chrome, 0.6) },
  chipX: { position: "absolute", top: 3, right: 3, width: 20, height: 20, borderRadius: 10, backgroundColor: alpha("#000000", 0.6), alignItems: "center", justifyContent: "center" },
  slashRow: { flexDirection: "row", gap: 7, marginBottom: 8, marginLeft: 4 },
  slash: { height: 32, paddingHorizontal: 11, borderRadius: 16, justifyContent: "center", backgroundColor: t.colors.popover, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border },
  slashText: { color: t.colors.muted, fontFamily: font.mono, fontSize: 13 },
  paste: { alignSelf: "flex-start", flexDirection: "row", alignItems: "center", gap: 7, height: 34, paddingHorizontal: 12, borderRadius: 17, backgroundColor: t.colors.popover, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border, marginBottom: 8, marginLeft: 4 },
  pasteText: { color: t.colors.foreground, fontFamily: font.medium, fontSize: 13.5 },
}));

export function Composer({ session, address, working, placeholder = "Message", feedKey, onSent }: { session: HerdrSession; address: string; working: boolean; placeholder?: string; /** what the conversation looks like now (a slash command shows as running until it changes) */ feedKey: string; onSent?: () => void }) {
  const s = useStyles();
  const t = useTheme();
  const text = useDraft(address);
  const [chips, setChips] = useState<Chip[]>([]);
  const [canPaste, setCanPaste] = useState(false);
  const [sending, setSending] = useState(false);
  // the box grows with its text, up to about six lines
  const [height, setHeight] = useState(40);

  // an image on the clipboard: offer it (looked at when the app comes forward and when the box gets focus)
  const pasted = useRef(false);
  const lookAtClipboard = useCallback(() => {
    clipboardHasImage().then((has) => setCanPaste(has && !pasted.current));
  }, []);
  useEffect(() => {
    lookAtClipboard();
    const sub = AppState.addEventListener("change", (st) => {
      if (st !== "active") return;
      pasted.current = false;
      lookAtClipboard();
    });
    return () => sub.remove();
  }, [lookAtClipboard]);

  // An attachment is sent to the agent's machine right away and stays a chip. Its path is NOT typed into the
  // box (typing next to it used to land inside the path): the paths are added after the text when it is sent.
  const add = useCallback(
    async (picked: Picked[]) => {
      for (const p of picked) {
        const id = ++chipId;
        setChips((c) => [...c, { id, name: p.name, preview: p.preview }]);
        try {
          const path = await session.put(address, p.name, p.bytes);
          setChips((c) => c.map((x) => (x.id === id ? { ...x, path: quote(path) } : x)));
          haptics.success();
        } catch (e) {
          setChips((c) => c.map((x) => (x.id === id ? { ...x, failed: true } : x)));
          toast(`Send ${p.name}: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    },
    [session, address],
  );

  const run = async (what: string, pick: () => Promise<Picked[]>) => {
    try {
      await add(await pick());
    } catch (e) {
      toast(`${what}: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const paste = () =>
    run("Paste", async () => {
      const img = await clipboardImage();
      // used: the pill stays away until the app comes forward again (when something new may have been copied)
      pasted.current = true;
      setCanPaste(false);
      if (!img) throw new Error("There is no image on the clipboard");
      return [img];
    });

  const attach = () =>
    sheet({
      title: "Attach",
      message: "It is sent to this agent's machine. Its path is added at the end of your message when you send it.",
      actions: [
        { label: "Paste image", icon: ClipboardPaste, onPress: paste },
        { label: "Photos", icon: ImageIcon, onPress: () => run("Photos", pickPhotos) },
        ...(Platform.OS !== "web" ? [{ label: "Take a photo", icon: Camera, onPress: () => run("Camera", takePhoto) }] : []),
        { label: "Files", icon: Paperclip, onPress: () => run("Files", pickFiles) },
      ],
    });

  const removeChip = (chip: Chip) => setChips((c) => c.filter((x) => x.id !== chip.id));

  const uploading = chips.some((c) => !c.path && !c.failed);
  const paths = chips.flatMap((c) => (c.path ? [c.path] : []));
  const canSend = (text.trim().length > 0 || paths.length > 0) && !uploading && !sending;

  const send = async () => {
    if (!canSend) return;
    // /resume is the app's own picker: nothing is sent until a session is chosen
    const resume = resumeQuery(text);
    if (resume !== null && !paths.length) {
      haptics.tap();
      setDraft(address, "");
      return openResume(address, resume);
    }
    // the words first, then the attachments' paths (already quoted) on their own line
    const body = [text.trim(), paths.join(" ")].filter(Boolean).join("\n");
    const kept = { text, chips };
    haptics.bump();
    setSending(true);
    setDraft(address, "");
    setChips([]);
    try {
      const command = paths.length ? null : slashCommand(body);
      if (command) setRunning(address, `Running ${command}…`, feedKey);
      await session.send(address, body);
      onSent?.();
    } catch (e) {
      clearRunning(address);
      setDraft(address, kept.text);
      setChips(kept.chips);
      toast(`Send: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSending(false);
    }
  };

  // typing "/" offers the commands that start that way (a tap fills the box)
  const typed = /^\/[a-z]*$/i.test(text) ? text.toLowerCase() : null;
  const suggestions = typed === null ? [] : SLASH_COMMANDS.filter((c) => c.name.startsWith(typed) && c.name !== typed);

  const stop = () => {
    haptics.warn();
    session.interrupt(address).catch((e) => toast(`Stop: ${e instanceof Error ? e.message : String(e)}`));
  };

  // while the agent works Stop is always there; with something to send, Send (it queues) sits beside it
  const hasContent = text.trim().length > 0 || chips.length > 0;

  return (
    <View>
      {canPaste && (
        <Animated.View entering={FadeInDown.duration(200)} exiting={FadeOutDown.duration(140)}>
          <Tap style={s.paste} onPress={paste}>
            <ClipboardPaste size={15} color={t.colors.accent} />
            <Text style={s.pasteText}>Paste image</Text>
          </Tap>
        </Animated.View>
      )}
      {suggestions.length > 0 && (
        <Animated.View entering={FadeInDown.duration(160)} exiting={FadeOutDown.duration(120)} style={s.slashRow}>
          {suggestions.map((c) => (
            <Tap key={c.name} style={s.slash} onPress={() => setDraft(address, c.name === "/resume" ? "/resume " : c.name)} accessibilityLabel={`${c.name}: ${c.hint}`}>
              <Text style={s.slashText}>{c.name}</Text>
            </Tap>
          ))}
        </Animated.View>
      )}
      <Animated.View layout={LinearTransition.duration(160)} style={s.box}>
        {chips.length > 0 && (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.chips} keyboardShouldPersistTaps="handled">
            {chips.map((c) => (
              <Animated.View key={c.id} entering={ZoomIn.duration(160)} exiting={ZoomOut.duration(120)} style={[s.chip, !c.preview && s.chipFile, c.failed && { borderColor: t.colors.blocked }]}>
                {c.preview ? (
                  <Image source={{ uri: c.preview }} style={{ width: 64, height: 64 }} contentFit="cover" />
                ) : (
                  <>
                    <FileIcon size={18} color={t.colors.muted} />
                    <Text style={s.chipName} numberOfLines={2}>{c.name}</Text>
                  </>
                )}
                {!c.path && !c.failed && (
                  <View style={s.chipBusy}>
                    <Spinner size={18} color={t.colors.foreground} />
                  </View>
                )}
                <Tap style={s.chipX} onPress={() => removeChip(c)} hitSlop={8} accessibilityLabel={`Remove ${c.name}`}>
                  <X size={12} color="#fff" strokeWidth={3} />
                </Tap>
              </Animated.View>
            ))}
          </ScrollView>
        )}
        <View style={s.row}>
          <Tap style={s.round} onPress={attach} scale={0.88} accessibilityLabel="Attach">
            <Plus size={23} color={t.colors.muted} strokeWidth={2.1} />
          </Tap>
          <TextInput
            style={[s.input, { height: text ? Math.max(40, Math.min(148, height)) : 40 }, Platform.OS === "web" && ({ outlineStyle: "none" } as object)]}
            onContentSizeChange={(e) => setHeight(Math.ceil(e.nativeEvent.contentSize.height) + (Platform.OS === "ios" ? 18 : 0))}
            value={text}
            onChangeText={(v) => setDraft(address, v)}
            onFocus={lookAtClipboard}
            placeholder={working ? "Message to queue…" : placeholder}
            placeholderTextColor={t.colors.dim}
            selectionColor={t.colors.accent}
            keyboardAppearance={t.light ? "light" : "dark"}
            multiline
            textAlignVertical="center"
            scrollEnabled={height > 148}
            accessibilityLabel="Message"
          />
          {working && (
            <Animated.View entering={FadeIn.duration(140)} exiting={FadeOut.duration(100)}>
              <Tap style={[s.round, { backgroundColor: hasContent ? t.colors.hover : t.colors.solid }, hasContent && { borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border }]} onPress={stop} scale={0.88} haptic={false} accessibilityLabel="Stop">
                <Square size={14} color={hasContent ? t.colors.foreground : t.colors.solid_foreground} fill={hasContent ? t.colors.foreground : t.colors.solid_foreground} />
              </Tap>
            </Animated.View>
          )}
          {(!working || hasContent) && (
            <Animated.View entering={FadeIn.duration(140)} exiting={FadeOut.duration(100)}>
              <Tap style={[s.round, { backgroundColor: canSend ? t.colors.accent : t.colors.hover }]} onPress={send} disabled={!canSend} scale={0.88} haptic={false} accessibilityLabel={working ? "Queue message" : "Send"}>
                {uploading ? <Spinner size={16} color={t.colors.muted} /> : <ArrowUp size={21} color={canSend ? t.colors.accent_foreground : t.colors.dim} strokeWidth={2.6} />}
              </Tap>
            </Animated.View>
          )}
        </View>
      </Animated.View>
    </View>
  );
}
