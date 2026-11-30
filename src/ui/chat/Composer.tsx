// The message box: multiline text, Send, Stop while the agent works, and attachments.
// An attachment (clipboard image, photo, file) is sent to the agent's machine right away (session.put),
// and its path is written into the message, as herdr-web does on paste and drop. No Enter until Send.
import { Image } from "expo-image";
import { ArrowUp, Camera, ClipboardPaste, File as FileIcon, Image as ImageIcon, Paperclip, Plus, Square, X } from "lucide-react-native";
import { useCallback, useEffect, useState } from "react";
import { AppState, Platform, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import Animated, { FadeIn, FadeInDown, FadeOut, FadeOutDown, LinearTransition, ZoomIn, ZoomOut } from "react-native-reanimated";
import type { HerdrSession } from "../../core/contract";
import { Spinner } from "../bits";
import { getDraft, setDraft, useDraft } from "../drafts";
import { quote } from "../format";
import * as haptics from "../haptics";
import { Tap } from "../kit";
import { sheet, toast } from "../overlay";
import { alpha, font, themed, useTheme } from "../theme";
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
  paste: { alignSelf: "flex-start", flexDirection: "row", alignItems: "center", gap: 7, height: 34, paddingHorizontal: 12, borderRadius: 17, backgroundColor: t.colors.popover, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border, marginBottom: 8, marginLeft: 4 },
  pasteText: { color: t.colors.foreground, fontFamily: font.medium, fontSize: 13.5 },
}));

export function Composer({ session, address, working, placeholder = "Message", onSent }: { session: HerdrSession; address: string; working: boolean; placeholder?: string; onSent?: () => void }) {
  const s = useStyles();
  const t = useTheme();
  const text = useDraft(address);
  const [chips, setChips] = useState<Chip[]>([]);
  const [canPaste, setCanPaste] = useState(false);
  const [sending, setSending] = useState(false);
  // the box grows with its text, up to about six lines
  const [height, setHeight] = useState(40);

  // an image on the clipboard: offer it (looked at when the app comes forward and when the box gets focus)
  const lookAtClipboard = useCallback(() => {
    clipboardHasImage().then(setCanPaste);
  }, []);
  useEffect(() => {
    lookAtClipboard();
    const sub = AppState.addEventListener("change", (st) => st === "active" && lookAtClipboard());
    return () => sub.remove();
  }, [lookAtClipboard]);

  const add = useCallback(
    async (picked: Picked[]) => {
      for (const p of picked) {
        const id = ++chipId;
        setChips((c) => [...c, { id, name: p.name, preview: p.preview }]);
        try {
          const path = await session.put(address, p.name, p.bytes);
          const q = quote(path);
          const now = getDraft(address);
          setDraft(address, `${now}${now && !/\s$/.test(now) ? " " : ""}${q} `);
          setChips((c) => c.map((x) => (x.id === id ? { ...x, path: q } : x)));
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
      setCanPaste(false);
      if (!img) throw new Error("There is no image on the clipboard");
      return [img];
    });

  const attach = () =>
    sheet({
      title: "Attach",
      message: "It is sent to this agent's machine, and its path goes into your message.",
      actions: [
        { label: "Paste image", icon: ClipboardPaste, onPress: paste },
        { label: "Photos", icon: ImageIcon, onPress: () => run("Photos", pickPhotos) },
        ...(Platform.OS !== "web" ? [{ label: "Take a photo", icon: Camera, onPress: () => run("Camera", takePhoto) }] : []),
        { label: "Files", icon: Paperclip, onPress: () => run("Files", pickFiles) },
      ],
    });

  const removeChip = (chip: Chip) => {
    setChips((c) => c.filter((x) => x.id !== chip.id));
    if (chip.path) setDraft(address, getDraft(address).replace(`${chip.path} `, "").replace(chip.path, ""));
  };

  const uploading = chips.some((c) => !c.path && !c.failed);
  const canSend = text.trim().length > 0 && !uploading && !sending;

  const send = async () => {
    if (!canSend) return;
    const body = text.trim();
    haptics.bump();
    setSending(true);
    setDraft(address, "");
    setChips([]);
    try {
      await session.send(address, body);
      onSent?.();
    } catch (e) {
      setDraft(address, body);
      toast(`Send: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSending(false);
    }
  };

  const stop = () => {
    haptics.warn();
    session.interrupt(address).catch((e) => toast(`Stop: ${e instanceof Error ? e.message : String(e)}`));
  };

  const showStop = working && !text.trim();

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
            placeholder={working ? "Type to queue a message" : placeholder}
            placeholderTextColor={t.colors.dim}
            selectionColor={t.colors.accent}
            keyboardAppearance={t.light ? "light" : "dark"}
            multiline
            textAlignVertical="center"
            scrollEnabled={height > 148}
            accessibilityLabel="Message"
          />
          {showStop ? (
            <Animated.View key="stop" entering={FadeIn.duration(140)} exiting={FadeOut.duration(100)}>
              <Tap style={[s.round, { backgroundColor: t.colors.solid }]} onPress={stop} scale={0.88} haptic={false} accessibilityLabel="Stop">
                <Square size={14} color={t.colors.solid_foreground} fill={t.colors.solid_foreground} />
              </Tap>
            </Animated.View>
          ) : (
            <Animated.View key="send" entering={FadeIn.duration(140)} exiting={FadeOut.duration(100)}>
              <Tap style={[s.round, { backgroundColor: canSend ? t.colors.accent : t.colors.hover }]} onPress={send} disabled={!canSend} scale={0.88} haptic={false} accessibilityLabel="Send">
                {uploading ? <Spinner size={16} color={t.colors.muted} /> : <ArrowUp size={21} color={canSend ? t.colors.accent_foreground : t.colors.dim} strokeWidth={2.6} />}
              </Tap>
            </Animated.View>
          )}
        </View>
      </Animated.View>
    </View>
  );
}
