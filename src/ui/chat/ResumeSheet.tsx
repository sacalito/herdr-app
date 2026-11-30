// The resume picker: the agent's past sessions (session.sessions), searched and picked like a native sheet.
// A tap resumes right away (session.resume = `/resume <id>` on the agent); the chat follows within a second.
import { History, Search, X } from "lucide-react-native";
import { useCallback, useEffect, useMemo, useState } from "react";
import { FlatList, Modal, Platform, Pressable, RefreshControl, StyleSheet, Text, TextInput, View } from "react-native";
import Animated, { FadeIn, FadeOut, SlideInDown, SlideOutDown, useAnimatedStyle, useSharedValue, withRepeat, withSequence, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { HerdrSession, PastSession } from "../../core/contract";
import { duration, useNow } from "../format";
import * as haptics from "../haptics";
import { Button, IconButton, Tap } from "../kit";
import { toast } from "../overlay";
import { alpha, font, themed, useTheme } from "../theme";
import { clearRunning, setRunning } from "./commands";

const useStyles = themed((t) => ({
  scrim: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: "rgba(0,0,0,0.55)" },
  sheet: { flex: 1, backgroundColor: t.colors.popover, borderTopLeftRadius: 22, borderTopRightRadius: 22, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border, overflow: "hidden", width: "100%", maxWidth: 640, alignSelf: "center" },
  grab: { width: 38, height: 5, borderRadius: 3, backgroundColor: t.colors.border, alignSelf: "center", marginTop: 8 },
  head: { flexDirection: "row", alignItems: "center", paddingLeft: 18, paddingRight: 6, height: 50 },
  title: { flex: 1, color: t.colors.foreground, fontFamily: font.semibold, fontSize: 18 },
  search: { flexDirection: "row", alignItems: "center", gap: 9, height: 44, marginHorizontal: 14, marginBottom: 8, paddingHorizontal: 12, borderRadius: 12, backgroundColor: t.colors.background, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border },
  input: { flex: 1, height: 44, color: t.colors.foreground, fontFamily: font.regular, fontSize: 16, padding: 0 },
  row: { paddingHorizontal: 18, paddingVertical: 13, gap: 5 },
  rowTop: { flexDirection: "row", alignItems: "center", gap: 8 },
  rowTitle: { flex: 1, color: t.colors.foreground, fontFamily: font.semibold, fontSize: 15.5 },
  badge: { color: t.colors.accent, fontFamily: font.semibold, fontSize: 11.5, paddingHorizontal: 7, paddingVertical: 2, borderRadius: 6, backgroundColor: alpha(t.colors.accent, 0.14), overflow: "hidden" },
  prompt: { color: t.colors.muted, fontFamily: font.regular, fontSize: 14, lineHeight: 20 },
  meta: { color: t.colors.dim, fontFamily: font.regular, fontSize: 12.5 },
  sep: { height: StyleSheet.hairlineWidth, backgroundColor: t.colors.border, marginLeft: 18 },
  note: { alignItems: "center", gap: 10, paddingHorizontal: 36, paddingTop: 56 },
  noteTitle: { color: t.colors.foreground, fontFamily: font.semibold, fontSize: 17, textAlign: "center" },
  noteText: { color: t.colors.muted, fontFamily: font.regular, fontSize: 14.5, lineHeight: 21, textAlign: "center" },
  skelLine: { height: 13, borderRadius: 7, backgroundColor: t.colors.hover },
}));

function Skeleton() {
  const s = useStyles();
  const pulse = useSharedValue(0.45);
  useEffect(() => {
    pulse.value = withRepeat(withSequence(withTiming(1, { duration: 750 }), withTiming(0.45, { duration: 750 })), -1);
  }, [pulse]);
  const style = useAnimatedStyle(() => ({ opacity: pulse.value }));
  return (
    <Animated.View style={style} accessibilityLabel="Loading sessions">
      {[72, 54, 80, 61, 68].map((w, i) => (
        <View key={i} style={[s.row, { gap: 9 }]}>
          <View style={[s.skelLine, { width: `${w}%`, height: 15 }]} />
          <View style={[s.skelLine, { width: "92%" }]} />
          <View style={[s.skelLine, { width: "34%", height: 10 }]} />
        </View>
      ))}
    </Animated.View>
  );
}

export function ResumeSheet({ session, address, query, feedKey, onClose }: { session: HerdrSession; address: string; /** search words to start with */ query: string; /** what the conversation looks like now (for the "Resuming…" state) */ feedKey: string; onClose: () => void }) {
  const s = useStyles();
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const now = useNow();
  const [search, setSearch] = useState(query);
  const [state, setState] = useState<{ list: PastSession[] | null; error: string | null }>({ list: null, error: null });
  const [tick, setTick] = useState(0);
  const [pulled, setPulled] = useState(false);
  const [loadedTick, setLoadedTick] = useState(-1);

  useEffect(() => {
    let stop = false;
    session.sessions(address).then(
      (list) => !stop && (setState({ list: [...list].sort((a, b) => b.mtime - a.mtime), error: null }), setLoadedTick(tick)),
      (e) => !stop && (setState((old) => ({ list: old.list, error: e instanceof Error ? e.message : String(e) })), setLoadedTick(tick)),
    );
    return () => {
      stop = true;
    };
  }, [session, address, tick]);

  const shown = useMemo(() => {
    const words = search.toLowerCase().split(/\s+/).filter(Boolean);
    if (!state.list || !words.length) return state.list ?? [];
    return state.list.filter((p) => {
      const hay = `${p.title} ${p.lastPrompt ?? ""} ${p.id}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    });
  }, [state.list, search]);

  const pick = useCallback(
    async (p: PastSession) => {
      if (p.current) return;
      haptics.bump();
      setRunning(address, "Resuming…", feedKey);
      onClose();
      try {
        await session.resume(address, p.id);
      } catch (e) {
        clearRunning(address);
        toast(`Resume: ${e instanceof Error ? e.message : String(e)}`);
      }
    },
    [session, address, feedKey, onClose],
  );

  return (
    <Modal visible transparent animationType="none" statusBarTranslucent navigationBarTranslucent onRequestClose={onClose}>
      <View style={{ flex: 1 }}>
        <Animated.View entering={FadeIn.duration(160)} exiting={FadeOut.duration(140)} style={s.scrim}>
          <Pressable style={{ flex: 1 }} onPress={onClose} accessibilityLabel="Close" />
        </Animated.View>
        <Animated.View entering={SlideInDown.springify().damping(22).stiffness(240).mass(0.8)} exiting={SlideOutDown.duration(180)} style={{ flex: 1, marginTop: insets.top + 28 }}>
          <View style={s.sheet}>
            <View style={s.grab} />
            <View style={s.head}>
              <Text style={s.title}>Resume a session</Text>
              <IconButton icon={X} label="Close" onPress={onClose} />
            </View>
            <View style={s.search}>
              <Search size={17} color={t.colors.dim} />
              <TextInput
                style={[s.input, Platform.OS === "web" && ({ outlineStyle: "none" } as object)]}
                value={search}
                onChangeText={setSearch}
                placeholder="Search sessions"
                placeholderTextColor={t.colors.dim}
                selectionColor={t.colors.accent}
                keyboardAppearance={t.light ? "light" : "dark"}
                autoCapitalize="none"
                autoCorrect={false}
                returnKeyType="search"
                clearButtonMode="while-editing"
                accessibilityLabel="Search sessions"
              />
            </View>
            {state.list === null && !state.error ? (
              <Skeleton />
            ) : (
              <FlatList
                data={shown}
                keyExtractor={(p) => p.id}
                keyboardShouldPersistTaps="handled"
                keyboardDismissMode="on-drag"
                contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
                ItemSeparatorComponent={() => <View style={s.sep} />}
                refreshControl={
                  <RefreshControl
                    refreshing={pulled && loadedTick !== tick}
                    tintColor={t.colors.muted}
                    colors={[t.colors.accent]}
                    progressBackgroundColor={t.colors.raised}
                    onRefresh={() => {
                      setPulled(true);
                      setTick((x) => x + 1);
                    }}
                  />
                }
                ListEmptyComponent={
                  <View style={s.note}>
                    <History size={30} color={t.colors.dim} />
                    {state.error ? (
                      <>
                        <Text style={s.noteTitle}>Could not list the sessions</Text>
                        <Text style={[s.noteText, { color: t.colors.blocked }]}>{state.error}</Text>
                        <Button label="Try again" kind="ghost" small onPress={() => setTick((x) => x + 1)} style={{ marginTop: 6 }} />
                      </>
                    ) : search.trim() ? (
                      <>
                        <Text style={s.noteTitle}>Nothing matches</Text>
                        <Text style={s.noteText}>No past session has “{search.trim()}” in its title or last prompt.</Text>
                      </>
                    ) : (
                      <>
                        <Text style={s.noteTitle}>No past sessions</Text>
                        <Text style={s.noteText}>Sessions of this agent&apos;s folder show up here once there are some.</Text>
                      </>
                    )}
                  </View>
                }
                renderItem={({ item: p }) => (
                  <Tap style={[s.row, p.current && { opacity: 0.6 }]} scale={0.99} disabled={p.current} onPress={() => pick(p)} haptic={false} accessibilityLabel={`Resume ${p.title}`}>
                    <View style={s.rowTop}>
                      <Text style={s.rowTitle} numberOfLines={1}>{p.title}</Text>
                      {p.current && <Text style={s.badge}>Current</Text>}
                    </View>
                    {!!p.lastPrompt && <Text style={s.prompt} numberOfLines={2}>{p.lastPrompt}</Text>}
                    <Text style={s.meta}>
                      {duration(now - p.mtime)} ago{p.messages ? ` · ${p.messages} ${p.messages === 1 ? "message" : "messages"}` : ""}
                    </Text>
                  </Tap>
                )}
              />
            )}
          </View>
        </Animated.View>
      </View>
    </Modal>
  );
}
