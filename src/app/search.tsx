// Search across every agent's conversations (session.search greps their transcripts on their machines).
// A result opens that agent's chat.
import { router } from "expo-router";
import { Search as SearchIcon, TextSearch } from "lucide-react-native";
import { useEffect, useState } from "react";
import { FlatList, Platform, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { SearchHit } from "../core/contract";
import { ProgramTile, Spinner } from "../ui/bits";
import { duration, useNow } from "../ui/format";
import { Center, Header, Screen, Tap } from "../ui/kit";
import { toast } from "../ui/overlay";
import { useSession, useWorld } from "../ui/session-context";
import { GUTTER, font, themed, useTheme } from "../ui/theme";

const useStyles = themed((t) => ({
  search: { flexDirection: "row", alignItems: "center", gap: 9, height: 46, marginHorizontal: GUTTER, marginTop: 12, marginBottom: 6, paddingHorizontal: 12, borderRadius: 13, backgroundColor: t.colors.background, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border },
  input: { flex: 1, height: 46, color: t.colors.foreground, fontFamily: font.regular, fontSize: 16, padding: 0 },
  row: { flexDirection: "row", alignItems: "flex-start", gap: 12, paddingHorizontal: GUTTER + 2, paddingVertical: 12 },
  title: { flex: 1, color: t.colors.foreground, fontFamily: font.semibold, fontSize: 15 },
  age: { color: t.colors.dim, fontFamily: font.regular, fontSize: 12.5 },
  text: { color: t.colors.muted, fontFamily: font.regular, fontSize: 14, lineHeight: 20, marginTop: 3 },
  hit: { color: t.colors.foreground, fontFamily: font.semibold, backgroundColor: t.colors.selection },
  meta: { color: t.colors.dim, fontFamily: font.regular, fontSize: 12, marginTop: 4 },
  sep: { height: StyleSheet.hairlineWidth, backgroundColor: t.colors.border, marginLeft: GUTTER + 2 + 38 + 12 },
  note: { alignItems: "center", gap: 10, paddingHorizontal: 40, paddingTop: 70 },
  noteText: { color: t.colors.dim, fontFamily: font.regular, fontSize: 14.5, lineHeight: 21, textAlign: "center" },
}));

/** The text with the searched words set off. */
function Marked({ text, query }: { text: string; query: string }) {
  const s = useStyles();
  const q = query.trim();
  const at = q ? text.toLowerCase().indexOf(q.toLowerCase()) : -1;
  if (at < 0) return <Text style={s.text} numberOfLines={3}>{text}</Text>;
  return (
    <Text style={s.text} numberOfLines={3}>
      {text.slice(0, at)}
      <Text style={s.hit}>{text.slice(at, at + q.length)}</Text>
      {text.slice(at + q.length)}
    </Text>
  );
}

export default function SearchScreen() {
  const s = useStyles();
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const session = useSession();
  const world = useWorld();
  const now = useNow();
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<{ query: string; hits: SearchHit[] } | null>(null);
  const q = query.trim();
  const waiting = q.length >= 2 && result?.query !== q;

  // searches a moment after the typing stops
  useEffect(() => {
    if (!session || q.length < 2) return;
    let stop = false;
    const id = setTimeout(() => {
      session.search(q, { limit: 60 }).then(
        (hits) => !stop && setResult({ query: q, hits }),
        (e) => {
          if (stop) return;
          setResult({ query: q, hits: [] });
          toast(`Search: ${e instanceof Error ? e.message : String(e)}`);
        },
      );
    }, 350);
    return () => {
      stop = true;
      clearTimeout(id);
    };
  }, [session, q]);

  const hits = q.length >= 2 && result?.query === q ? result.hits : [];

  return (
    <Screen>
      <Header title="Search all agents" />
      <Center>
        <View style={s.search}>
          <SearchIcon size={17} color={t.colors.dim} />
          <TextInput style={[s.input, Platform.OS === "web" && ({ outlineStyle: "none" } as object)]} value={query} onChangeText={setQuery} placeholder="Words from any conversation" placeholderTextColor={t.colors.dim} selectionColor={t.colors.accent} keyboardAppearance={t.light ? "light" : "dark"} autoFocus autoCapitalize="none" autoCorrect={false} returnKeyType="search" clearButtonMode="while-editing" accessibilityLabel="Search all agents" />
          {waiting && <Spinner size={15} color={t.colors.dim} />}
        </View>
      </Center>
      <FlatList
        data={hits}
        keyExtractor={(h, i) => `${h.address ?? h.sessionId}:${h.time}:${i}`}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={{ paddingBottom: insets.bottom + 30 }}
        ItemSeparatorComponent={() => <Center><View style={s.sep} /></Center>}
        ListEmptyComponent={
          <View style={s.note}>
            <TextSearch size={30} color={t.colors.dim} />
            <Text style={s.noteText}>{q.length < 2 ? "Type a word or two. Every agent's conversation is searched on its own machine." : waiting ? "Searching…" : `Nothing found for “${q}”.`}</Text>
          </View>
        }
        renderItem={({ item: h }) => {
          const agent = world.agents.find((a) => a.address === h.address);
          const pane = world.panes.find((p) => p.id === h.address);
          return (
            <Center>
              <Tap style={s.row} scale={0.99} disabled={!h.address} onPress={() => h.address && router.push({ pathname: "/pane", params: { address: h.address, view: "chat" } })}>
                <ProgramTile program={agent?.program ?? pane?.program} size={38} />
                <View style={{ flex: 1, minWidth: 0 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <Text style={s.title} numberOfLines={1}>{h.title ?? agent?.detail ?? "A past session"}</Text>
                    <Text style={s.age}>{duration(now - h.time)}</Text>
                  </View>
                  <Marked text={h.text} query={q} />
                  <Text style={s.meta} numberOfLines={1}>{[agent?.spaceName, h.machine, h.address ? "" : "not open now"].filter(Boolean).join(" · ")}</Text>
                </View>
              </Tap>
            </Center>
          );
        }}
      />
    </Screen>
  );
}
