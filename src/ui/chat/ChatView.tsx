// The chat with one agent, like a chat app: its transcript (ChatFeed), newest at the bottom.
// It follows new output while you are at the bottom and stays put when you scroll up ("jump to latest" brings
// you back); older messages load when you reach the top; a blocked agent's question sits above the message box.
import { ArrowDown, MessagesSquare, SquareTerminal } from "lucide-react-native";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { FlatList, Platform, StyleSheet, Text, View, type NativeScrollEvent, type NativeSyntheticEvent } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import Animated, { FadeIn, FadeInDown, FadeOut, FadeOutDown, useAnimatedStyle, useSharedValue, withRepeat, withSequence, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { Agent, ChatFeed, ChatMessage, HerdrSession } from "../../core/contract";
import { Spinner } from "../bits";
import { duration, useNow } from "../format";
import * as haptics from "../haptics";
import { Button, Tap } from "../kit";
import { toast } from "../overlay";
import { MAX_WIDTH, font, themed, useTheme } from "../theme";
import { Composer } from "./Composer";
import { Message } from "./Message";
import { PromptCard } from "./PromptCard";

const useStyles = themed((t) => ({
  list: { paddingHorizontal: 16, paddingTop: 10, paddingBottom: 18 },
  item: { width: "100%", maxWidth: MAX_WIDTH, alignSelf: "center" },
  dock: { paddingHorizontal: 10, paddingTop: 6, gap: 8 },
  working: { flexDirection: "row", alignItems: "center", gap: 9, paddingTop: 2, paddingBottom: 6 },
  workingText: { color: t.colors.muted, fontFamily: font.medium, fontSize: 14.5 },
  workingAge: { color: t.colors.dim, fontFamily: font.regular, fontSize: 13, fontVariant: ["tabular-nums"] },
  pill: { position: "absolute", alignSelf: "center", bottom: 10, flexDirection: "row", alignItems: "center", gap: 6, height: 36, paddingHorizontal: 13, borderRadius: 18, backgroundColor: t.colors.raised, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border, shadowColor: "#000", shadowOpacity: 0.35, shadowRadius: 10, shadowOffset: { width: 0, height: 4 }, elevation: 8 },
  pillText: { color: t.colors.foreground, fontFamily: font.medium, fontSize: 13.5 },
  pillDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: t.colors.accent },
  empty: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 36, gap: 10 },
  emptyIcon: { width: 68, height: 68, borderRadius: 22, backgroundColor: t.colors.hover, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border, alignItems: "center", justifyContent: "center", marginBottom: 8 },
  emptyTitle: { color: t.colors.foreground, fontFamily: font.semibold, fontSize: 19, textAlign: "center" },
  emptyText: { color: t.colors.muted, fontFamily: font.regular, fontSize: 15, lineHeight: 22, textAlign: "center" },
  top: { alignItems: "center", paddingVertical: 16 },
  topText: { color: t.colors.dim, fontFamily: font.regular, fontSize: 12.5 },
  divider: { alignSelf: "center", color: t.colors.dim, fontFamily: font.medium, fontSize: 12, marginBottom: 14 },
}));

/** The feed's messages / prompt / available, re-read on every change. */
function useFeed(feed: ChatFeed) {
  const version = useRef(0);
  const v = useSyncExternalStore(
    useCallback((fn: () => void) => feed.subscribe(() => (version.current++, fn())), [feed]),
    () => version.current,
    () => 0,
  );
  return useMemo(() => ({ messages: feed.messages, prompt: feed.prompt, available: feed.available }), [feed, v]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** Three dots breathing while the agent works. */
function Working({ since }: { since: number }) {
  const s = useStyles();
  const now = useNow(1000);
  const pulse = useSharedValue(0.55);
  useEffect(() => {
    pulse.value = withRepeat(withSequence(withTiming(1, { duration: 700 }), withTiming(0.55, { duration: 700 })), -1);
  }, [pulse]);
  const style = useAnimatedStyle(() => ({ opacity: pulse.value }));
  const secs = Math.max(0, Math.floor((now - since) / 1000));
  return (
    <Animated.View entering={FadeIn.duration(200)} exiting={FadeOut.duration(150)} style={s.working}>
      <Spinner size={15} />
      <Animated.Text style={[s.workingText, style]}>Working</Animated.Text>
      {since > 0 && <Text style={s.workingAge}>{secs < 60 ? `${secs}s` : duration(now - since)}</Text>}
    </Animated.View>
  );
}

const GAP_FOR_TIME = 20 * 60_000;

export function ChatView({ session, address, agent, onOpenTerminal }: { session: HerdrSession; address: string; agent?: Agent; onOpenTerminal: () => void }) {
  const s = useStyles();
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const feed = useMemo(() => session.chat(address), [session, address]);
  const { messages, prompt, available } = useFeed(feed);
  const now = useNow();
  const list = useRef<FlatList<ChatMessage>>(null);
  const [away, setAway] = useState(false);
  const [fresh, setFresh] = useState(false);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [more, setMore] = useState(true);
  const awayRef = useRef(false);
  const newest = useRef(messages[messages.length - 1]?.id);

  // newest first: the list is inverted, so index 0 sits at the bottom
  const data = useMemo(() => [...messages].reverse(), [messages]);

  // a new message at the bottom while scrolled up (older ones loading at the top do not count)
  const newestId = messages[messages.length - 1]?.id;
  useEffect(() => {
    if (newestId !== newest.current && awayRef.current) setFresh(true);
    newest.current = newestId;
  }, [newestId]);

  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const far = e.nativeEvent.contentOffset.y > 260;
    if (far !== awayRef.current) {
      awayRef.current = far;
      setAway(far);
      if (!far) setFresh(false);
    }
  };

  const jump = () => {
    haptics.tap();
    list.current?.scrollToOffset({ offset: 0, animated: true });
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

  const working = agent?.status === "working";

  if (!available) {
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

  const body = (
    <>
      <View style={{ flex: 1 }}>
        {messages.length === 0 ? (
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
            keyExtractor={(m) => m.id}
            renderItem={({ item, index }) => {
              const older = data[index + 1];
              const showTime = !older || item.time - older.time > GAP_FOR_TIME;
              const sameSide = older && older.role === item.role;
              return (
                <View style={[s.item, { marginTop: sameSide ? 12 : 22 }]}>
                  {showTime && older && <Text style={s.divider}>{new Date(item.time).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false })}</Text>}
                  <Message message={item} now={now} />
                </View>
              );
            }}
            contentContainerStyle={s.list}
            onScroll={onScroll}
            scrollEventThrottle={32}
            onEndReached={loadEarlier}
            onEndReachedThreshold={0.4}
            maintainVisibleContentPosition={{ minIndexForVisible: 0, autoscrollToTopThreshold: 120 }}
            keyboardDismissMode="interactive"
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
            initialNumToRender={12}
            windowSize={9}
            ListHeaderComponent={working ? <View style={[s.item, { marginTop: 14 }]}><Working since={agent?.since ?? 0} /></View> : undefined}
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
      <View style={[s.dock, { paddingBottom: Math.max(insets.bottom, 10) }]}>
        <View style={[s.item, { gap: 8 }]}>
          {prompt && <PromptCard key={prompt.question} prompt={prompt} onPick={(keys) => session.keys(address, keys).catch((e) => toast(`Answer: ${e instanceof Error ? e.message : String(e)}`))} />}
          <Composer session={session} address={address} working={working} placeholder={prompt ? "Or tell it what to do instead" : agent ? `Message ${agent.program.name}` : "Message"} onSent={() => list.current?.scrollToOffset({ offset: 0, animated: true })} />
        </View>
      </View>
    </>
  );

  if (Platform.OS === "web") return <View style={{ flex: 1 }}>{body}</View>;
  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior="translate-with-padding">
      {body}
    </KeyboardAvoidingView>
  );
}
