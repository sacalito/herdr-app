// The chat with one agent, like a chat app: its transcript (ChatFeed), newest at the bottom.
// It follows new output while you are at the bottom and stays put when you scroll up ("jump to latest" brings
// you back); older messages load when you reach the top; a blocked agent's question sits above the message box.
import { ArrowDown, ChevronDown, ChevronUp, MessagesSquare, Search, SquareTerminal, X } from "lucide-react-native";
import { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { FlatList, Platform, StyleSheet, Text, TextInput, View, type NativeScrollEvent, type NativeSyntheticEvent } from "react-native";
import { useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
import Animated, { FadeIn, FadeInDown, FadeOut, FadeOutDown, interpolate, useAnimatedStyle, useSharedValue, withRepeat, withSequence, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { Agent, ChatActivity, ChatFeed, ChatMessage, HerdrSession } from "../../core/contract";
import { Spinner } from "../bits";
import { duration, useNow } from "../format";
import * as haptics from "../haptics";
import { Button, IconButton, Tap } from "../kit";
import { isDesktop } from "../platform";
import { MAX_WIDTH, alpha, font, themed, useTheme } from "../theme";
import { clearRunning, closeResume, useResumeRequest, useRunning } from "./commands";
import { Composer } from "./Composer";
import { ChatContext, machineOf, useChat, useChatKey, type ChatCtx } from "./context";
import { ImageViewer } from "./ImageViewer";
import { Markdown } from "./Markdown";
import { Message, OutBubble } from "./Message";
import { MetaBar } from "./MetaBar";
import { PromptCard } from "./PromptCard";
import { ResumeSheet } from "./ResumeSheet";
import { SelectText } from "./SelectText";
import { splitKey } from "./key";
import { dropOut, reconcile, resumeOutbox, retryOut, setSearching, useOutbox, useSearching, type Out } from "./store";
import { TodoStrip } from "./TodoStrip";

/** desktop layout (Mac): the chat column is wider than a phone's reading width */

const useStyles = themed((t) => ({
  list: { paddingHorizontal: t.d(16, 20), paddingTop: 10, paddingBottom: t.d(18, 12) },
  // desktop (Mac): the chat fills the pane, side to side
  item: { width: "100%", maxWidth: isDesktop ? undefined : MAX_WIDTH, alignSelf: "center" },
  dock: { paddingHorizontal: t.d(10, 20), paddingTop: t.d(6, 4), gap: 8 },
  working: { alignSelf: "flex-start", maxWidth: "100%", gap: t.d(4, 2), paddingHorizontal: 2, paddingVertical: t.d(8, 3), marginBottom: t.d(4, 2) },
  workingRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  workingGlyph: { width: t.d(18, 14), textAlign: "center", fontFamily: font.mono, fontSize: t.d(17, 13), lineHeight: t.d(21, 17) },
  workingText: { fontFamily: font.mono, fontSize: t.d(14.5, 12.5), flexShrink: 1 },
  workingAge: { color: t.colors.dim, fontFamily: font.mono, fontSize: t.d(12.5, 11.5), fontVariant: ["tabular-nums"], flexShrink: 1 },
  workingTool: { flexDirection: "row", alignItems: "center", gap: 7, paddingLeft: 6 },
  workingToolMark: { color: t.colors.dim, fontFamily: font.mono, fontSize: t.d(12, 11.5) },
  workingToolText: { flexShrink: 1, color: t.colors.dim, fontFamily: font.mono, fontSize: t.d(12, 11.5) },
  partial: { opacity: 0.75, marginBottom: t.d(12, 6), paddingLeft: 12, borderLeftWidth: 2, borderLeftColor: alpha(t.colors.working, 0.45) },
  readError: { flexDirection: "row", alignItems: "center", gap: 9, paddingHorizontal: 14, paddingVertical: 8, backgroundColor: alpha(t.colors.working, 0.1), borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: alpha(t.colors.working, 0.3) },
  readErrorText: { flex: 1, color: t.colors.working, fontFamily: font.medium, fontSize: 13, lineHeight: 18 },
  searchBar: { flexDirection: "row", alignItems: "center", gap: 6, height: 46, paddingLeft: 14, paddingRight: 4, backgroundColor: t.colors.chrome, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.colors.border },
  searchInput: { flex: 1, minWidth: 60, height: 44, color: t.colors.foreground, fontFamily: font.regular, fontSize: 15.5, padding: 0, marginLeft: 3 },
  searchCount: { flexShrink: 0, minWidth: 52, textAlign: "right", color: t.colors.dim, fontFamily: font.medium, fontSize: 12.5, fontVariant: ["tabular-nums"] },
  searchBtn: { width: 36, height: 40 },
  searchOlder: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, minHeight: 34, paddingHorizontal: 14, backgroundColor: t.colors.hover },
  searchOlderText: { color: t.colors.muted, fontFamily: font.medium, fontSize: 12.5 },
  running: { flexDirection: "row", alignItems: "center", gap: 9, paddingVertical: 4, marginBottom: 4 },
  runningText: { color: t.colors.muted, fontFamily: font.medium, fontSize: t.d(14, 12.5) },
  pill: { position: "absolute", alignSelf: "center", bottom: 10, flexDirection: "row", alignItems: "center", gap: 6, height: t.d(36, 28), paddingHorizontal: t.d(13, 10), borderRadius: t.d(18, 8), backgroundColor: t.colors.raised, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border, shadowColor: "#000", shadowOpacity: 0.35, shadowRadius: 10, shadowOffset: { width: 0, height: 4 }, elevation: 8 },
  pillText: { color: t.colors.foreground, fontFamily: font.medium, fontSize: t.d(13.5, 12) },
  pillDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: t.colors.accent },
  empty: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 36, gap: 10 },
  emptyIcon: { width: 68, height: 68, borderRadius: 22, backgroundColor: t.colors.hover, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border, alignItems: "center", justifyContent: "center", marginBottom: 8 },
  emptyTitle: { color: t.colors.foreground, fontFamily: font.semibold, fontSize: 19, textAlign: "center" },
  emptyText: { color: t.colors.muted, fontFamily: font.regular, fontSize: 15, lineHeight: 22, textAlign: "center" },
  top: { alignItems: "center", paddingVertical: 16 },
  topText: { color: t.colors.dim, fontFamily: font.regular, fontSize: t.d(12.5, 11.5) },
  skel: { flex: 1, justifyContent: "flex-end", paddingHorizontal: 16, paddingBottom: 22 },
  skelBubble: { alignSelf: "flex-end", height: 44, borderRadius: 21, borderBottomRightRadius: 7, backgroundColor: t.colors.raised },
  skelLine: { height: 13, borderRadius: 7, backgroundColor: t.colors.hover },
  skelTool: { height: 44, borderRadius: 14, backgroundColor: t.colors.hover, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border },
  divider: { alignSelf: "center", color: t.colors.dim, fontFamily: font.medium, fontSize: t.d(12, 11), marginBottom: t.d(14, 8) },
  gapSame: { marginTop: t.d(12, 6) },
  gapTurn: { marginTop: t.d(22, 12) },
  gapLive: { marginTop: t.d(14, 8) },
}));

/** The feed's messages / prompt / available, re-read on every change. */
function useFeed(feed: ChatFeed) {
  const version = useRef(0);
  const v = useSyncExternalStore(
    useCallback((fn: () => void) => feed.subscribe(() => (version.current++, fn())), [feed]),
    () => version.current,
    () => 0,
  );
  return useMemo(() => ({ messages: feed.messages, prompt: feed.prompt, available: feed.available, loading: feed.loading, activity: feed.activity, meta: feed.meta, todos: feed.todos, partial: feed.partial, readError: feed.readError ?? null }), [feed, v]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** Claude Code's own spinner: its glyphs, back and forth, in its orange (as its terminal draws them) */
const CLAUDE_ORANGE = "#D77757";
const SPINNER = ["·", "✢", "✳", "✶", "✻", "✽", "✻", "✶", "✳", "✢"];

/**
 * The live line under the conversation while the agent works, drawn like Claude Code's own: the spinner glyph,
 * the verb from its screen ("Channeling…") in its orange, then (time · tokens) dimmed; the running tool under it.
 * No activity read yet = "Working…" with the time since the turn began. Codex: same line in the working color.
 */
function Working({ activity, since, claude }: { activity: ChatActivity | null; since: number; claude: boolean }) {
  const s = useStyles();
  const t = useTheme();
  const now = useNow(1000);
  const [frame, setFrame] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setFrame((f) => (f + 1) % SPINNER.length), 120);
    return () => clearInterval(id);
  }, []);
  const pulse = useSharedValue(0.55);
  useEffect(() => {
    pulse.value = withRepeat(withSequence(withTiming(1, { duration: 900 }), withTiming(0.55, { duration: 900 })), -1);
  }, [pulse]);
  const glow = useAnimatedStyle(() => ({ opacity: pulse.value }));
  const color = claude ? CLAUDE_ORANGE : t.colors.working;
  const secs = Math.max(0, Math.floor((now - since) / 1000));
  const elapsed = activity?.elapsed ?? (since > 0 ? (secs < 60 ? `${secs}s` : duration(now - since)) : "");
  const meta = [elapsed, activity?.detail].filter(Boolean).join(" · ");
  return (
    <Animated.View entering={FadeIn.duration(200)} exiting={FadeOut.duration(150)} style={s.working} accessibilityLabel={`Working. ${activity?.line ?? ""} ${meta}`}>
      <View style={s.workingRow}>
        <Text style={[s.workingGlyph, { color }]}>{SPINNER[frame]}</Text>
        <Animated.Text style={[s.workingText, { color }, glow]} numberOfLines={1}>{activity?.line || "Working…"}</Animated.Text>
        {!!meta && <Text style={s.workingAge} numberOfLines={1}>({meta})</Text>}
      </View>
      {!!activity?.tool && (
        <View style={s.workingTool}>
          <Text style={s.workingToolMark}>⎿</Text>
          <Text style={s.workingToolText} numberOfLines={1}>{activity.tool}</Text>
        </View>
      )}
    </Animated.View>
  );
}

const GAP_FOR_TIME = 20 * 60_000;

/** One row of the list: a message of the transcript, or one just sent that the transcript does not have yet. */
type Row = { key: string; kind: "msg"; message: ChatMessage; divider: string | null; gap: number; found: boolean } | { key: string; kind: "out"; out: Out };

const dividerOf = (time: number) => new Date(time).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
const searchable = (m: ChatMessage) => m.blocks.map((b) => (b.kind === "text" ? b.text : b.kind === "tool" ? `${b.name} ${b.summary}` : "")).join("\n").toLowerCase();

const RowView = memo(function RowView({ row, now }: { row: Row; now: number }) {
  const s = useStyles();
  const chat = useChat();
  if (row.kind === "out")
    return (
      <View style={[s.item, s.gapLive]}>
        <OutBubble out={row.out} now={now} onRetry={() => chat && void retryOut(chat.session, chat.key, row.out.id)} onDrop={() => chat && dropOut(chat.key, row.out.id)} />
      </View>
    );
  return (
    <View style={[s.item, row.gap === 12 ? s.gapSame : s.gapTurn]}>
      {row.divider && <Text style={s.divider}>{row.divider}</Text>}
      <Message message={row.message} now={now} found={row.found} />
    </View>
  );
});

export function ChatView({ session, address, agent, folder, onOpenTerminal, active = true }: { session: HerdrSession; address: string; agent?: Agent; /** the pane's folder, absolute (for @file and "Open file") */ folder?: string; onOpenTerminal: () => void; /** on screen now (chat view picked, screen focused, app in the foreground): the feed reads fast only then */ active?: boolean }) {
  const s = useStyles();
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const feed = useMemo(() => session.chat(address), [session, address]);
  // watched only while on screen: hidden behind the terminal, another screen or the app in the background = slow reads
  useEffect(() => {
    feed.watch(active);
    return () => feed.watch(false);
  }, [feed, active]);
  const { messages, prompt, available, loading, activity, meta, todos, partial, readError } = useFeed(feed);
  // this host's agent: chips, drafts, the outbox and the rest are kept under host + address
  const key = useChatKey(session, address);
  const outbox = useOutbox(key);
  // what was waiting for the connection (or cut off when the app stopped) is read back and sent
  useEffect(() => resumeOutbox(splitKey(key).profileId, session), [key, session]);
  const now = useNow();
  const list = useRef<FlatList<Row>>(null);
  const [away, setAway] = useState(false);
  const [fresh, setFresh] = useState(false);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [more, setMore] = useState(true);
  const awayRef = useRef(false);
  const newest = useRef(messages[messages.length - 1]?.id);
  const working = agent?.status === "working";

  // -- search in this chat (opened from the pane's menu): the messages loaded so far, with next / previous
  const searching = useSearching(key);
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!searching || q.length < 2) return [] as string[];
    // newest first, as the eye goes: the first match is the latest one
    return messages.filter((m) => searchable(m).includes(q)).map((m) => m.id).reverse();
  }, [messages, query, searching]);
  const foundId = matches.length ? matches[Math.min(cursor, matches.length - 1)] : undefined;

  // newest first: the list is inverted, so index 0 sits at the bottom. What each row needs (the time divider,
  // the gap above it) is worked out here once, so a row only draws again when its own message changes.
  const data = useMemo(() => {
    const rows: Row[] = [];
    for (let i = outbox.length - 1; i >= 0; i--) rows.push({ key: outbox[i]!.id, kind: "out", out: outbox[i]! });
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i]!;
      const older = messages[i - 1];
      rows.push({ key: m.id, kind: "msg", message: m, divider: older && m.time - older.time > GAP_FOR_TIME ? dividerOf(m.time) : null, gap: older && older.role === m.role ? 12 : 22, found: m.id === foundId });
    }
    return rows;
  }, [messages, outbox, foundId]);

  // the transcript now has a message that was in the outbox: the bubble hands over to the real one
  useEffect(() => reconcile(key, messages), [key, messages]);

  // a new message at the bottom while scrolled up (older ones loading at the top do not count)
  const newestId = messages[messages.length - 1]?.id;
  useEffect(() => {
    if (newestId !== newest.current && awayRef.current) setFresh(true);
    newest.current = newestId;
  }, [newestId]);

  const onScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const far = e.nativeEvent.contentOffset.y > 260;
    if (far !== awayRef.current) {
      awayRef.current = far;
      setAway(far);
      if (!far) setFresh(false);
    }
  }, []);

  const toBottom = useCallback(() => list.current?.scrollToOffset({ offset: 0, animated: true }), []);
  const jump = () => {
    haptics.tap();
    toBottom();
  };

  const loadEarlier = async () => {
    if (loadingEarlier || !more || !messages.length) return;
    setLoadingEarlier(true);
    try {
      setMore(await feed.loadEarlier());
    } catch {
      setMore(false);
    } finally {
      setLoadingEarlier(false);
    }
  };

  // the search moved to another match: bring it into view
  useEffect(() => {
    if (!foundId) return;
    const index = data.findIndex((r) => r.key === foundId);
    if (index >= 0) list.current?.scrollToIndex({ index, viewPosition: 0.5, animated: true });
  }, [foundId]); // eslint-disable-line react-hooks/exhaustive-deps

  // a slash command or a resume on its way: shown until the conversation changes
  const feedKey = `${messages.length}:${messages[0]?.id ?? ""}:${messages[messages.length - 1]?.id ?? ""}`;
  const running = useRunning(address);
  useEffect(() => {
    if (running && running.seen !== feedKey) clearRunning(address);
  }, [running, feedKey, address]);
  const resume = useResumeRequest(address);

  // The keyboard: this view's bottom edge is the bottom of the screen, so padding it by the keyboard's height
  // puts the message box right on top of the keyboard and makes the list shorter (the newest message stays in
  // view: the list is inverted). Nothing is moved or laid over the header, so its buttons keep working.
  // (KeyboardAvoidingView is not used: it measures from its own top, which sits under the header here, and its
  // "translate" mode slides the whole view up over the header.)
  const keyboard = useReanimatedKeyboardAnimation();
  const restInset = Math.max(insets.bottom, 10);
  // desktop (Mac): no on-screen keyboard, but UIKit may still report one (a strip at the bottom): ignored
  const lift = useAnimatedStyle(() => ({ paddingBottom: isDesktop ? 0 : Math.max(0, -keyboard.height.value) }));
  // with the keyboard up there is no home indicator to clear: the box sits 8 px above the keys
  const dockInset = useAnimatedStyle(() => ({ paddingBottom: isDesktop ? restInset : interpolate(keyboard.progress.value, [0, 1], [restInset, 8], "clamp") }));

  const ctx = useMemo<ChatCtx>(() => ({ session, feed, address, key, machine: machineOf(address), folder }), [session, feed, address, key, folder]);
  const renderItem = useCallback(({ item }: { item: Row }) => <RowView row={item} now={now} />, [now]);

  // no transcript at all (and not because it cannot be read right now): this pane has no chat
  // (a Claude Code on its sign-in / first-run screens has no transcript yet, but a question: it is shown)
  if (!available && !loading && !readError && !prompt) {
    return (
      <View style={s.empty}>
        <View style={s.emptyIcon}>
          <MessagesSquare size={28} color={t.colors.muted} />
        </View>
        <Text style={s.emptyTitle}>No chat for this pane</Text>
        <Text style={s.emptyText}>Chat reads an agent&apos;s own transcript, and there is none here yet. It works with Claude Code; everything else is in the terminal.</Text>
        <Button label="Open the terminal" icon={SquareTerminal} kind="ghost" small onPress={onOpenTerminal} style={{ marginTop: 10, height: 44 }} />
      </View>
    );
  }

  const empty = data.length === 0;

  return (
    <ChatContext.Provider value={ctx}>
      <Animated.View style={[{ flex: 1 }, lift]}>
        {meta && (meta.model || meta.mode || meta.contextPct !== undefined) && <MetaBar meta={meta} session={session} address={address} feedKey={feedKey} working={working} />}
        {searching && (
          <Animated.View entering={FadeInDown.duration(160)} style={s.searchBar}>
            <View style={{ width: 18 }}><Search size={16} color={t.colors.dim} /></View>
            <TextInput
              style={[s.searchInput, Platform.OS === "web" && ({ outlineStyle: "none" } as object)]}
              value={query}
              onChangeText={(v) => (setQuery(v), setCursor(0))}
              placeholder="Search this chat"
              placeholderTextColor={t.colors.dim}
              selectionColor={t.colors.accent}
              keyboardAppearance={t.light ? "light" : "dark"}
              autoFocus
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="search"
              onSubmitEditing={() => matches.length && setCursor((c) => (c + 1) % matches.length)}
              accessibilityLabel="Search this chat"
            />
            <Text style={s.searchCount} numberOfLines={1}>{query.trim().length < 2 ? "" : matches.length ? `${Math.min(cursor, matches.length - 1) + 1} of ${matches.length}` : "None"}</Text>
            <IconButton icon={ChevronUp} size={19} label="Older match" disabled={matches.length < 2} onPress={() => setCursor((c) => (c + 1) % matches.length)} style={s.searchBtn} />
            <IconButton icon={ChevronDown} size={19} label="Newer match" disabled={matches.length < 2} onPress={() => setCursor((c) => (c - 1 + matches.length) % matches.length)} style={s.searchBtn} />
            <IconButton icon={X} size={19} label="Close the search" onPress={() => (setSearching(key, false), setQuery(""))} style={s.searchBtn} />
          </Animated.View>
        )}
        {searching && more && query.trim().length >= 2 && (
          <Tap style={s.searchOlder} onPress={loadEarlier} disabled={loadingEarlier} accessibilityLabel="Load older messages to search them too">
            {loadingEarlier ? <Spinner size={13} color={t.colors.dim} /> : null}
            <Text style={s.searchOlderText}>{loadingEarlier ? "Loading older messages…" : "Only the loaded messages are searched. Load older ones"}</Text>
          </Tap>
        )}
        {!!readError && (
          <Animated.View entering={FadeIn.duration(180)} exiting={FadeOut.duration(150)} style={s.readError}>
            <Spinner size={13} color={t.colors.working} />
            <Text style={s.readErrorText} numberOfLines={2}>Can&apos;t read the transcript, retrying. {readError}</Text>
          </Animated.View>
        )}
        <View style={{ flex: 1 }}>
          {(loading || (!!readError && !available)) && empty ? (
            <Skeleton />
          ) : empty ? (
            <View style={s.empty}>
              <View style={s.emptyIcon}>
                <MessagesSquare size={28} color={t.colors.muted} />
              </View>
              <Text style={s.emptyTitle}>Nothing said yet</Text>
              <Text style={s.emptyText}>Send a message to get this agent going.</Text>
            </View>
          ) : (
            <FlatList
              ref={list}
              data={data}
              inverted
              keyExtractor={(r) => r.key}
              renderItem={renderItem}
              contentContainerStyle={s.list}
              onScroll={onScroll}
              scrollEventThrottle={32}
              onEndReached={loadEarlier}
              onEndReachedThreshold={0.4}
              onScrollToIndexFailed={(info) => list.current?.scrollToOffset({ offset: info.averageItemLength * info.index, animated: true })}
              maintainVisibleContentPosition={{ minIndexForVisible: 0, autoscrollToTopThreshold: 120 }}
              keyboardDismissMode="interactive"
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
              initialNumToRender={10}
              maxToRenderPerBatch={8}
              windowSize={9}
              removeClippedSubviews={Platform.OS === "android"}
              ListHeaderComponent={
                running ? (
                  <View style={[s.item, s.gapLive]}>
                    <Animated.View entering={FadeIn.duration(180)} exiting={FadeOut.duration(150)} style={s.running}>
                      <Spinner size={14} color={t.colors.muted} />
                      <Text style={s.runningText}>{running.label}</Text>
                    </Animated.View>
                  </View>
                ) : working ? (
                  <View style={[s.item, s.gapLive]}>
                    {/* what the agent is writing right now, read from its screen: the transcript gets it when the turn ends */}
                    {!!partial && (
                      <View style={s.partial}>
                        <Markdown text={partial} dim />
                      </View>
                    )}
                    <Working activity={activity} since={agent?.since ?? 0} claude={agent?.program.key !== "codex"} />
                  </View>
                ) : undefined
              }
              ListFooterComponent={
                <View style={s.top}>
                  {loadingEarlier ? <Spinner size={16} color={t.colors.dim} /> : !more ? <Text style={s.topText}>The start of this conversation</Text> : null}
                </View>
              }
            />
          )}
          {away && (
            <Animated.View entering={FadeInDown.duration(180)} exiting={FadeOutDown.duration(140)} style={s.pill}>
              <Tap style={{ flexDirection: "row", alignItems: "center", gap: 6 }} onPress={jump} haptic={false} hitSlop={10}>
                {fresh && <View style={s.pillDot} />}
                <Text style={s.pillText}>{fresh ? "New messages" : "Jump to latest"}</Text>
                <ArrowDown size={15} color={t.colors.foreground} strokeWidth={2.4} />
              </Tap>
            </Animated.View>
          )}
        </View>
        <Animated.View style={[s.dock, dockInset]}>
          <View style={[s.item, { gap: 8 }]}>
            {todos && !prompt && <TodoStrip todos={todos} working={working} />}
            {prompt && <PromptCard key={prompt.question} prompt={prompt} feed={feed} session={session} address={address} />}
            <Composer session={session} feed={feed} address={address} chatKey={key} working={working} promptOpen={!!prompt} feedKey={feedKey} folder={folder} placeholder={prompt ? "Or tell it what to do instead" : agent ? `Message ${agent.program.name}` : "Message"} onSent={toBottom} />
          </View>
        </Animated.View>
        {resume && <ResumeSheet key={resume.n} session={session} address={address} query={resume.query} feedKey={feedKey} onClose={closeResume} />}
        <ImageViewer />
        <SelectText />
      </Animated.View>
    </ChatContext.Provider>
  );
}

/** The chat while its first read is on the way: grey bubbles breathing where messages will be. */
function Skeleton() {
  const s = useStyles();
  const pulse = useSharedValue(0.45);
  useEffect(() => {
    pulse.value = withRepeat(withSequence(withTiming(1, { duration: 750 }), withTiming(0.45, { duration: 750 })), -1);
  }, [pulse]);
  const style = useAnimatedStyle(() => ({ opacity: pulse.value }));
  const line = (w: `${number}%`, key: number) => <View key={key} style={[s.skelLine, { width: w }]} />;
  return (
    <Animated.View style={[s.skel, style]} accessibilityLabel="Loading the conversation">
      <View style={[s.item, { gap: 22 }]}>
        <View style={[s.skelBubble, { width: "62%" }]} />
        <View style={{ gap: 10 }}>{[line("92%", 0), line("84%", 1), line("56%", 2)]}</View>
        <View style={s.skelTool} />
        <View style={{ gap: 10 }}>{[line("88%", 3), line("70%", 4)]}</View>
        <View style={[s.skelBubble, { width: "44%" }]} />
        <View style={{ gap: 10 }}>{[line("80%", 5), line("38%", 6)]}</View>
      </View>
    </Animated.View>
  );
}
