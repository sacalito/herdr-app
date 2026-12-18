// The message box: multiline text, Send, Stop while the agent works, attachments, and the helpers around
// typing: the slash menu (the agent's own commands and skills), @file completion from its folder, the prompt
// history and saved snippets.
// An attachment (clipboard image, photo, file) is sent to the agent's machine right away (session.put) and
// shows as a chip; its path is added after the text when the message is sent.
// A sent message goes to the outbox (store.ts): it is on screen at once and the box is free again. A failed
// send stays there as a bubble with Retry, so it never comes back over what was typed since.
import * as Clipboard from "expo-clipboard";
import { Image } from "expo-image";
import { ArrowUp, BookMarked, BookmarkPlus, Camera, ClipboardPaste, CornerDownLeft, Eraser, File as FileIcon, Folder, History, Image as ImageIcon, Paperclip, Plus, RotateCw, Square, Trash2, Undo2, X } from "lucide-react-native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, Platform, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import Animated, { FadeIn, FadeInDown, FadeOut, FadeOutDown, LinearTransition, ZoomIn, ZoomOut } from "react-native-reanimated";
import { onPasteImage } from "../../../modules/sacherd-paste";
import type { ChatFeed, FileEntry, HerdrSession, SlashCommand } from "../../core/contract";
import { Spinner } from "../bits";
import { setDraft, useDraft } from "../drafts";
import { quote } from "../format";
import * as haptics from "../haptics";
import { Tap } from "../kit";
import { confirm, sheet, toast } from "../overlay";
import { clearAgent } from "../push-clear";
import { alpha, font, themed, useTheme } from "../theme";
import { clipboardHasImage, clipboardImage, pastedImage, pickFiles, pickPhotos, sendBeside, takePhoto, voiceNote, type Picked } from "./attach";
import { SLASH_COMMANDS, clearRunning, openResume, resumeQuery, setRunning, slashCommand } from "./commands";
import { machineOf } from "./context";
import { draftSent, draftTyped, useInputSync } from "./input-sync";
import type { ChatKey } from "./key";
import { PickSheet } from "./PickSheet";
import { loadHistory, loadSnippets, nextChipId, removeSnippet, saveSnippet, sendMessage, setChips, useChips, useHistory, useSnippets, type Chip } from "./store";
import { VoiceNote } from "./VoiceNote";

// the agent's commands and its folders' listings, fetched once per chat visit (per host + address)
/** iOS 16+: Apple's paste button, which pastes without asking (Clipboard.isPasteButtonAvailable). */
const SYSTEM_PASTE = Platform.OS === "ios" && Clipboard.isPasteButtonAvailable;
const commandCache = new Map<ChatKey, SlashCommand[]>();
/** what each chip was made from, so a failed upload can be tried again (chip id -> picked) */
const pickedOf = new Map<number, Picked>();
const LINK_WAIT_MS = 30_000;

/** Resolves once the session is connected (at once when it is), false after `ms` without it. */
function whenConnected(session: HerdrSession, ms = LINK_WAIT_MS): Promise<boolean> {
  if (session.state.kind === "connected") return Promise.resolve(true);
  return new Promise((done) => {
    const off = session.subscribe(() => {
      if (session.state.kind !== "connected") return;
      clearTimeout(timer);
      off();
      done(true);
    });
    const timer = setTimeout(() => (off(), done(false)), ms);
  });
}
const lsCache = new Map<string, FileEntry[]>();

/** "@src/ro" at the end of the text -> { dir: "src/", prefix: "ro" }; null when no @ is being typed. */
function atToken(text: string): { dir: string; prefix: string; start: number } | null {
  const m = /(?:^|\s)@([^\s@]*)$/.exec(text);
  if (!m) return null;
  const typed = m[1]!;
  const cut = typed.lastIndexOf("/") + 1;
  return { dir: typed.slice(0, cut), prefix: typed.slice(cut).toLowerCase(), start: text.length - typed.length };
}

type Suggestion = { key: string; name: string; hint?: string; badge?: string; dir?: boolean; fill: string };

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
  chipPct: { color: t.colors.foreground, fontFamily: font.semibold, fontSize: 13, fontVariant: ["tabular-nums"] },
  chipX: { position: "absolute", top: 3, right: 3, width: 20, height: 20, borderRadius: 10, backgroundColor: alpha("#000000", 0.6), alignItems: "center", justifyContent: "center" },
  suggest: { maxHeight: 222, marginBottom: 8, borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border, backgroundColor: t.colors.popover, overflow: "hidden" },
  suggestRow: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 44, paddingHorizontal: 13, paddingVertical: 7 },
  suggestName: { color: t.colors.foreground, fontFamily: font.monoMedium, fontSize: 13.5 },
  suggestHint: { flex: 1, color: t.colors.dim, fontFamily: font.regular, fontSize: 13 },
  suggestBadge: { color: t.colors.dim, fontFamily: font.medium, fontSize: 10.5, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 5, backgroundColor: t.colors.hover, overflow: "hidden" },
  suggestSep: { height: StyleSheet.hairlineWidth, backgroundColor: t.colors.border, marginLeft: 13 },
  instead: { alignSelf: "flex-start", flexDirection: "row", alignItems: "center", gap: 7, height: 34, paddingHorizontal: 12, borderRadius: 17, backgroundColor: t.colors.popover, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border, marginBottom: 8, marginLeft: 4 },
  paste: { alignSelf: "flex-start", flexDirection: "row", alignItems: "center", gap: 7, height: 34, paddingHorizontal: 12, borderRadius: 17, backgroundColor: t.colors.popover, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border, marginBottom: 8, marginLeft: 4 },
  systemPaste: { alignSelf: "flex-start", height: 34, width: 104, marginBottom: 8, marginLeft: 4 },
  pasteText: { color: t.colors.foreground, fontFamily: font.medium, fontSize: 13.5 },
}));

export function Composer({ active, session, feed, address, chatKey, working, promptOpen, placeholder = "Message", feedKey, folder, onSent }: { active: boolean; session: HerdrSession; feed: ChatFeed; address: string; /** this host's agent (key.ts) */ chatKey: ChatKey; working: boolean; /** a menu is open on the agent: Send says "no, do this instead" */ promptOpen: boolean; placeholder?: string; /** what the conversation looks like now (a slash command shows as running until it changes) */ feedKey: string; /** the agent's folder, absolute (for @file) */ folder?: string; onSent?: () => void }) {
  const s = useStyles();
  const t = useTheme();
  const text = useDraft(chatKey);
  const chips = useChips(chatKey);
  const history = useHistory(chatKey);
  const snippets = useSnippets();
  const [recording, setRecording] = useState(false);
  const [canPaste, setCanPaste] = useState(false);
  const [picker, setPicker] = useState<"history" | "snippets" | null>(null);
  // web preview only: the text's height (phones size the box natively, see the TextInput below)
  const [height, setHeight] = useState(40);
  const machine = machineOf(address);
  // the draft and the agent's input box in the terminal, both ways
  useInputSync(session, feed, address, chatKey);

  useEffect(() => {
    loadHistory(chatKey);
    loadSnippets();
  }, [chatKey]);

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
  // Coming back from the camera or the photo picker, the link is often being checked or redialed: the upload waits
  // for it (30 s) and tries once more after a failure. A chip that still fails stays red, blocks Send, and a tap
  // tries it again (2026-12-18: a failed photo was dropped by Send and only the words went).
  const upload = useCallback(
    async (id: number, p: Picked) => {
      const progress = (done: number) => setChips(chatKey, (c) => c.map((x) => (x.id === id ? { ...x, progress: done } : x)));
      const once = async () => {
        if (!(await whenConnected(session))) throw new Error("not connected to the machine");
        return sendBeside(session, address, p, progress);
      };
      try {
        let path: string;
        try {
          path = await once();
        } catch {
          path = await once();
        }
        setChips(chatKey, (c) => c.map((x) => (x.id === id ? { ...x, path: quote(path), progress: undefined } : x)));
        pickedOf.delete(id);
        haptics.success();
      } catch (e) {
        setChips(chatKey, (c) => c.map((x) => (x.id === id ? { ...x, failed: true, progress: undefined } : x)));
        toast(`Send ${p.name}: ${e instanceof Error ? e.message : String(e)}. Tap it to try again.`);
      }
    },
    [session, address, chatKey],
  );

  const add = useCallback(
    async (picked: Picked[]) => {
      for (const p of picked) {
        const id = nextChipId();
        pickedOf.set(id, p);
        setChips(chatKey, (c) => [...c, { id, name: p.name, preview: p.preview }]);
        await upload(id, p);
      }
    },
    [upload, chatKey],
  );

  const retryChip = (chip: Chip) => {
    const p = pickedOf.get(chip.id);
    if (!p) return toast(`${chip.name} cannot be sent again: remove it and add it once more`);
    haptics.tap();
    setChips(chatKey, (c) => c.map((x) => (x.id === chip.id ? { ...x, failed: undefined } : x)));
    void upload(chip.id, p);
  };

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

  // Rewind = Esc twice, Claude Code's own way back to an earlier point of the conversation
  const rewind = async () => {
    if (!(await confirm({ title: "Rewind the conversation?", message: "Presses Esc twice on the agent: Claude Code then lets you go back to an earlier message. Finish picking it in the terminal.", confirm: "Rewind" }))) return;
    session.keys(address, ["esc", "esc"]).catch((e) => toast(`Rewind: ${e instanceof Error ? e.message : String(e)}`));
  };

  // a slash command goes as typed; it shows as "Running /x…" until the conversation changes
  const runCommand = (command: string, body: string) => {
    setRunning(address, `Running ${command}…`, feedKey);
    session.send(address, body).then(
      // /clear = a new conversation: this agent's notifications on the phone are over
      () => (command.toLowerCase() === "/clear" ? clearAgent(address, session.coreId ?? undefined).catch(() => {}) : undefined),
      (e) => {
        clearRunning(address);
        toast(`${command}: ${e instanceof Error ? e.message : String(e)}`);
      },
    );
  };

  // no confirm: Clear sends /clear at once (the old conversation stays in /resume)
  const clearChat = () => {
    haptics.bump();
    runCommand("/clear", "/clear");
    onSent?.();
  };

  const more = () =>
    sheet({
      title: "Add",
      message: "A photo or file is sent to this agent's machine; its path goes at the end of your message.",
      actions: [
        { label: "Paste image", icon: ClipboardPaste, onPress: paste },
        { label: "Photos", icon: ImageIcon, onPress: () => run("Photos", pickPhotos) },
        { label: "Files", icon: Paperclip, onPress: () => run("Files", pickFiles) },
        { label: "Prompt history", icon: History, hint: history.length ? String(history.length) : undefined, onPress: () => setPicker("history") },
        { label: "Snippets", icon: BookMarked, hint: snippets.length ? String(snippets.length) : undefined, onPress: () => setPicker("snippets") },
        { label: "Rewind", icon: Undo2, hint: "esc esc", onPress: () => void rewind() },
        { label: "Clear", icon: Eraser, hint: "/clear", onPress: () => void clearChat() },
      ],
    });

  const removeChip = (chip: Chip) => {
    pickedOf.delete(chip.id);
    setChips(chatKey, (c) => c.filter((x) => x.id !== chip.id));
  };

  // iOS: Apple's paste button (UIPasteControl) reads the clipboard without the "Allow Paste" question each time
  const systemPaste = (data: Clipboard.PasteEventPayload) =>
    run("Paste", async () => {
      pasted.current = true;
      setCanPaste(false);
      if (data.type !== "image") throw new Error("There is no image on the clipboard");
      return [pastedImage(data.data)];
    });

  // the box's own menu (long press -> Paste) with an image on the clipboard: only the focused box takes it
  const focused = useRef(false);
  useEffect(
    () =>
      onPasteImage((data) => {
        if (!focused.current) return;
        pasted.current = true;
        setCanPaste(false);
        void add([pastedImage(data)]);
      }),
    [add],
  );

  const uploading = chips.some((c) => !c.path && !c.failed);
  // a failed attachment is never dropped by Send: tap it to try again, or remove it
  const failed = chips.some((c) => c.failed);
  const paths = chips.flatMap((c) => (c.path ? [c.path] : []));
  const canSend = (text.trim().length > 0 || paths.length > 0) && !uploading && !failed;

  /** The message as it goes out: the words first, then the attachments' paths (already quoted) on their own line. */
  const compose = () => [text.trim(), paths.join(" ")].filter(Boolean).join("\n");
  const clear = () => {
    draftSent(chatKey);
    setDraft(chatKey, "");
    for (const c of chips) pickedOf.delete(c.id);
    setChips(chatKey, () => []);
  };

  const deliver = (body: string, words?: string) => {
    void sendMessage(session, feed, chatKey, body, { busy: working, viaPrompt: promptOpen, words });
    onSent?.();
  };

  // A voice note goes straight to the outbox. Leave any draft or chips that arrived meanwhile alone.
  const sendVoice = async (uri: string) => {
    const path = await sendBeside(session, address, voiceNote(uri));
    haptics.bump();
    deliver(quote(path));
  };

  const send = () => {
    if (!canSend) return;
    // /resume is the app's own picker: nothing is sent until a session is chosen
    const resume = resumeQuery(text);
    if (resume !== null && !paths.length) {
      haptics.tap();
      setDraft(chatKey, "");
      return openResume(address, resume);
    }
    const body = compose();
    // the typed words alone, when attachment paths follow them: the transcript may show the paths as images
    const words = paths.length ? text.trim() : undefined;
    haptics.bump();
    clear();
    const command = paths.length || promptOpen ? null : slashCommand(body);
    if (command) {
      runCommand(command, body);
      onSent?.();
    } else deliver(body, words);
  };

  const stop = () => {
    haptics.warn();
    session.interrupt(address).catch((e) => toast(`Stop: ${e instanceof Error ? e.message : String(e)}`));
  };

  // "Stop and send this instead": the turn is interrupted, then the message goes as a fresh prompt
  const instead = async () => {
    if (!canSend) return;
    const body = compose();
    const words = paths.length ? text.trim() : undefined;
    haptics.warn();
    clear();
    onSent?.();
    try {
      await session.interrupt(address);
      await new Promise((r) => setTimeout(r, 500));
    } catch (e) {
      toast(`Stop: ${e instanceof Error ? e.message : String(e)}`);
    }
    void sendMessage(session, feed, chatKey, body, { busy: false, words });
  };

  // -- suggestions: "/" = the agent's commands and skills; "@" = files in its folder
  const slash = /^\/[\w-]*$/.test(text) ? text.toLowerCase() : null;
  const at = useMemo(() => (slash === null ? atToken(text) : null), [text, slash]);
  const [, bump] = useState(0);
  useEffect(() => {
    if (slash === null || commandCache.has(chatKey)) return;
    commandCache.set(chatKey, []);
    session.commands(address).then(
      (list) => (commandCache.set(chatKey, list), bump((n) => n + 1)),
      () => commandCache.delete(chatKey),
    );
  }, [slash, session, address, chatKey]);
  const lsKey = at && folder ? `${chatKey}\n${at.dir}` : null;
  useEffect(() => {
    if (!lsKey || !at || !folder || lsCache.has(lsKey)) return;
    lsCache.set(lsKey, []);
    session.ls(machine, `${folder}/${at.dir}`.replace(/\/+$/, "") || "/").then(
      (list) => (lsCache.set(lsKey, list), bump((n) => n + 1)),
      () => lsCache.delete(lsKey),
    );
  }, [lsKey, at, folder, session, machine]);

  let suggestions: Suggestion[] = [];
  if (slash !== null) {
    const known = commandCache.get(chatKey);
    // the agent's list names them without the "/" (clear, compact, a skill's folder name)
    const all: SlashCommand[] = known?.length ? known.map((c) => (c.name.startsWith("/") ? c : { ...c, name: `/${c.name}` })) : SLASH_COMMANDS.map((c) => ({ name: c.name, description: c.hint, source: "builtin" }));
    suggestions = all
      .filter((c) => c.name.toLowerCase().startsWith(slash) && c.name.toLowerCase() !== slash)
      .map((c) => ({ key: c.name, name: c.name, hint: c.description, badge: c.source === "builtin" ? undefined : c.source, fill: c.name === "/resume" || c.name === "/model" ? `${c.name} ` : c.name }));
  } else if (at && lsKey) {
    suggestions = (lsCache.get(lsKey) ?? [])
      .filter((e) => e.name.toLowerCase().startsWith(at.prefix) && (at.prefix || !e.name.startsWith(".")))
      .slice(0, 30)
      .map((e) => ({ key: e.path, name: e.name, dir: e.dir, fill: `${text.slice(0, at.start)}${at.dir}${e.name}${e.dir ? "/" : " "}` }));
  }

  // while the agent works Stop is always there; with something to send, Send (it queues) sits beside it
  const hasContent = text.trim().length > 0 || chips.length > 0;
  // phones: the camera stays while typing (a photo can join the words); the mic only on an empty box (it turns into Send)
  const phone = Platform.OS !== "web";
  const showMic = phone && !hasContent;

  return (
    <View>
      {!recording && canPaste && (
        <Animated.View entering={FadeInDown.duration(200)} exiting={FadeOutDown.duration(140)}>
          {SYSTEM_PASTE ? (
            <Clipboard.ClipboardPasteButton
              style={s.systemPaste}
              onPress={systemPaste}
              acceptedContentTypes={["image"]}
              imageOptions={{ format: "png" }}
              backgroundColor={t.colors.popover}
              foregroundColor={t.colors.foreground}
              cornerStyle="capsule"
              displayMode="iconAndLabel"
              accessibilityLabel="Paste image"
            />
          ) : (
            <Tap style={s.paste} onPress={paste}>
              <ClipboardPaste size={15} color={t.colors.accent} />
              <Text style={s.pasteText}>Paste image</Text>
            </Tap>
          )}
        </Animated.View>
      )}
      {!recording && working && canSend && !promptOpen && (
        <Animated.View entering={FadeInDown.duration(180)} exiting={FadeOutDown.duration(120)}>
          <Tap style={s.instead} onPress={instead} haptic={false} accessibilityLabel="Stop the agent and send this message instead">
            <CornerDownLeft size={14} color={t.colors.working} />
            <Text style={s.pasteText}>Stop and send this instead</Text>
          </Tap>
        </Animated.View>
      )}
      {!recording && suggestions.length > 0 && (
        <Animated.View entering={FadeInDown.duration(160)} exiting={FadeOutDown.duration(120)} style={s.suggest}>
          <ScrollView keyboardShouldPersistTaps="always" nestedScrollEnabled showsVerticalScrollIndicator={false}>
            {suggestions.map((c, i) => (
              <View key={c.key}>
                {i > 0 && <View style={s.suggestSep} />}
                <Tap style={s.suggestRow} scale={0.99} onPress={() => (setDraft(chatKey, c.fill), draftTyped(chatKey))} accessibilityLabel={`${c.name}${c.hint ? `: ${c.hint}` : ""}`}>
                  {c.dir !== undefined && (c.dir ? <Folder size={15} color={t.colors.accent} /> : <FileIcon size={15} color={t.colors.muted} />)}
                  <Text style={s.suggestName} numberOfLines={1}>{c.name}</Text>
                  <Text style={s.suggestHint} numberOfLines={1}>{c.hint ?? ""}</Text>
                  {!!c.badge && <Text style={s.suggestBadge}>{c.badge}</Text>}
                </Tap>
              </View>
            ))}
          </ScrollView>
        </Animated.View>
      )}
      <Animated.View layout={LinearTransition.duration(160)} style={s.box}>
        {!recording && chips.length > 0 && (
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
                {c.failed && (
                  <Tap style={s.chipBusy} onPress={() => retryChip(c)} accessibilityLabel={`Send ${c.name} again`}>
                    <RotateCw size={20} color={t.colors.foreground} />
                  </Tap>
                )}
                {!c.path && !c.failed && (
                  <View style={s.chipBusy}>
                    {c.progress === undefined ? <Spinner size={18} color={t.colors.foreground} /> : <Text style={s.chipPct}>{Math.round(c.progress * 100)}%</Text>}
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
          {!recording && (
            <Tap style={s.round} onPress={more} scale={0.88} accessibilityLabel="Add: attachments, history, snippets">
              <Plus size={23} color={t.colors.muted} strokeWidth={2.1} />
            </Tap>
          )}
          <TextInput
            // On phones the box sizes itself: a multiline input grows with its text between the style's minHeight
            // (one line) and maxHeight (about six), then scrolls. No height is set from JS there. It used to be
            // (height = content height + 18, with scrolling off below the max), and on iOS a text view that cannot
            // scroll reports its own frame as its content size: each report made the box taller, until the max
            // turned scrolling on, the real (small) size came back, the box shrank, and round again.
            // Only the web preview needs the height worked out (a textarea does not grow by itself).
            // Recording changes nothing here (the voice bar is drawn over it): hiding or disabling the focused box
            // made iOS drop the keyboard, and the mic moved down from under the finger (2026-12-18).
            style={[s.input, Platform.OS === "web" && ({ height: text ? Math.max(40, Math.min(148, height)) : 40, outlineStyle: "none" } as object)]}
            onContentSizeChange={Platform.OS === "web" ? (e) => setHeight(Math.ceil(e.nativeEvent.contentSize.height)) : undefined}
            value={text}
            onChangeText={(v) => {
              setDraft(chatKey, v);
              draftTyped(chatKey);
            }}
            onFocus={() => {
              focused.current = true;
              lookAtClipboard();
            }}
            onBlur={() => {
              focused.current = false;
            }}
            placeholder={working ? "Message to queue…" : placeholder}
            placeholderTextColor={t.colors.dim}
            selectionColor={t.colors.accent}
            keyboardAppearance={t.light ? "light" : "dark"}
            autoCapitalize="none"
            multiline
            textAlignVertical="center"
            accessibilityLabel="Message"
          />
          {!recording && !hasContent && !working && history.length > 0 && (
            <Tap style={s.round} onPress={() => setPicker("history")} scale={0.88} accessibilityLabel="Prompt history">
              <History size={19} color={t.colors.dim} />
            </Tap>
          )}
          {working && (
            <Animated.View entering={FadeIn.duration(140)} exiting={FadeOut.duration(100)}>
              <Tap style={[s.round, { backgroundColor: hasContent ? t.colors.hover : t.colors.solid }, hasContent && { borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border }]} onPress={stop} scale={0.88} haptic={false} accessibilityLabel="Stop">
                <Square size={14} color={hasContent ? t.colors.foreground : t.colors.solid_foreground} fill={hasContent ? t.colors.foreground : t.colors.solid_foreground} />
              </Tap>
            </Animated.View>
          )}
          {phone && !recording && (
            <Animated.View entering={FadeIn.duration(140)} exiting={FadeOut.duration(100)}>
              <Tap style={s.round} onPress={() => run("Camera", takePhoto)} scale={0.88} accessibilityLabel="Take a photo">
                <Camera size={21} color={t.colors.muted} />
              </Tap>
            </Animated.View>
          )}
          {(showMic || recording) && (
            <VoiceNote active={active} round={s.round} onRecording={setRecording} onSend={sendVoice} />
          )}
          {!recording && !showMic && (!working || hasContent) && (
            <Animated.View entering={FadeIn.duration(140)} exiting={FadeOut.duration(100)}>
              <Tap style={[s.round, { backgroundColor: canSend ? t.colors.accent : t.colors.hover }]} onPress={send} disabled={!canSend} scale={0.88} haptic={false} accessibilityLabel={working ? "Queue message" : "Send"}>
                {uploading ? <Spinner size={16} color={t.colors.muted} /> : <ArrowUp size={21} color={canSend ? t.colors.accent_foreground : t.colors.dim} strokeWidth={2.6} />}
              </Tap>
            </Animated.View>
          )}
        </View>
      </Animated.View>
      {picker === "history" && (
        <PickSheet
          title="Prompt history"
          searchable
          empty="What you send to this agent shows up here, newest first (the last 50, kept on this phone)."
          rows={history.map((h, i) => ({ key: `${i}:${h}`, title: h, action: { icon: BookmarkPlus, label: "Save as a snippet", onPress: () => (saveSnippet(h), haptics.success(), toast("Saved as a snippet", "ok")) } }))}
          onClose={() => setPicker(null)}
          onPick={(row) => {
            setDraft(chatKey, row.title);
            draftTyped(chatKey);
            setPicker(null);
          }}
        />
      )}
      {picker === "snippets" && (
        <PickSheet
          title="Snippets"
          searchable
          empty="Save prompts you use often: type one and save it here, or save one from the prompt history."
          rows={snippets.map((sn) => ({ key: sn, title: sn, action: { icon: Trash2, label: "Delete this snippet", danger: true, onPress: () => removeSnippet(sn) } }))}
          onClose={() => setPicker(null)}
          onPick={(row) => {
            setDraft(chatKey, text.trim() ? `${text.trimEnd()} ${row.title}` : row.title);
            draftTyped(chatKey);
            setPicker(null);
          }}
          footer={
            text.trim() ? (
              <Tap style={[s.instead, { alignSelf: "stretch", justifyContent: "center", height: 44, marginLeft: 0 }]} onPress={() => (saveSnippet(text), haptics.success())}>
                <BookmarkPlus size={15} color={t.colors.accent} />
                <Text style={s.pasteText}>Save what I typed as a snippet</Text>
              </Tap>
            ) : undefined
          }
        />
      )}
    </View>
  );
}
