// A tall bottom sheet with a list to pick from (prompt history, snippets, models): optional search,
// rows with a title and a dim second line, an optional action on the right of each row.
import { Search, X, type LucideIcon } from "lucide-react-native";
import { useMemo, useState, type ReactNode } from "react";
import { FlatList, Modal, Platform, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import Animated, { FadeIn, FadeOut, SlideInDown, SlideOutDown } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { IconButton, Tap } from "../kit";
import { font, themed, useTheme } from "../theme";

export type PickRow = { key: string; title: string; sub?: string; mono?: boolean; badge?: string; action?: { icon: LucideIcon; label: string; onPress: () => void; danger?: boolean } };

const useStyles = themed((t) => ({
  scrim: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: "rgba(0,0,0,0.55)" },
  sheet: { backgroundColor: t.colors.popover, borderTopLeftRadius: 22, borderTopRightRadius: 22, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border, overflow: "hidden", width: "100%", maxWidth: 640, alignSelf: "center" },
  grab: { width: 38, height: 5, borderRadius: 3, backgroundColor: t.colors.border, alignSelf: "center", marginTop: 8 },
  head: { flexDirection: "row", alignItems: "center", paddingLeft: 18, paddingRight: 6, height: 50 },
  title: { flex: 1, color: t.colors.foreground, fontFamily: font.semibold, fontSize: 18 },
  search: { flexDirection: "row", alignItems: "center", gap: 9, height: 44, marginHorizontal: 14, marginBottom: 8, paddingHorizontal: 12, borderRadius: 12, backgroundColor: t.colors.background, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border },
  input: { flex: 1, height: 44, color: t.colors.foreground, fontFamily: font.regular, fontSize: 16, padding: 0 },
  row: { flexDirection: "row", alignItems: "center", gap: 10, paddingLeft: 18, paddingRight: 8, minHeight: 54, paddingVertical: 10 },
  rowTitle: { color: t.colors.foreground, fontFamily: font.medium, fontSize: 15, lineHeight: 21 },
  rowSub: { color: t.colors.dim, fontFamily: font.regular, fontSize: 13, marginTop: 2 },
  badge: { color: t.colors.dim, fontFamily: font.medium, fontSize: 11, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 5, backgroundColor: t.colors.hover, overflow: "hidden" },
  sep: { height: StyleSheet.hairlineWidth, backgroundColor: t.colors.border, marginLeft: 18 },
  empty: { color: t.colors.dim, fontFamily: font.regular, fontSize: 14.5, lineHeight: 21, textAlign: "center", paddingHorizontal: 36, paddingTop: 48 },
}));

function Row({ r, onPick }: { r: PickRow; onPick: (row: PickRow) => void }) {
  const s = useStyles();
  const t = useTheme();
  return (
    <Tap style={s.row} scale={0.99} onPress={() => onPick(r)}>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={[s.rowTitle, r.mono && { fontFamily: font.mono, fontSize: 13.5 }]} numberOfLines={3}>{r.title}</Text>
        {!!r.sub && <Text style={s.rowSub} numberOfLines={2}>{r.sub}</Text>}
      </View>
      {!!r.badge && <Text style={s.badge}>{r.badge}</Text>}
      {r.action && <IconButton icon={r.action.icon} size={18} label={r.action.label} color={r.action.danger ? t.colors.blocked : undefined} onPress={r.action.onPress} />}
    </Tap>
  );
}

export function PickSheet({ title, rows, onPick, onClose, searchable, empty, footer, tall = true }: { title: string; rows: PickRow[]; onPick: (row: PickRow) => void; onClose: () => void; searchable?: boolean; empty: string; footer?: ReactNode; tall?: boolean }) {
  const s = useStyles();
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const [search, setSearch] = useState("");
  const shown = useMemo(() => {
    const words = search.toLowerCase().split(/\s+/).filter(Boolean);
    return words.length ? rows.filter((r) => words.every((w) => `${r.title} ${r.sub ?? ""}`.toLowerCase().includes(w))) : rows;
  }, [rows, search]);
  return (
    <Modal visible transparent animationType="none" statusBarTranslucent navigationBarTranslucent onRequestClose={onClose}>
      <View style={{ flex: 1, justifyContent: "flex-end" }}>
        <Animated.View entering={FadeIn.duration(160)} exiting={FadeOut.duration(140)} style={s.scrim}>
          <Pressable style={{ flex: 1 }} onPress={onClose} accessibilityLabel="Close" />
        </Animated.View>
        <Animated.View entering={SlideInDown.springify().damping(22).stiffness(240).mass(0.8)} exiting={SlideOutDown.duration(180)} style={tall ? { flex: 1, marginTop: insets.top + 28 } : undefined}>
          <View style={[s.sheet, tall && { flex: 1 }]}>
            <View style={s.grab} />
            <View style={s.head}>
              <Text style={s.title}>{title}</Text>
              <IconButton icon={X} label="Close" onPress={onClose} />
            </View>
            {searchable && (
              <View style={s.search}>
                <Search size={17} color={t.colors.dim} />
                <TextInput style={[s.input, Platform.OS === "web" && ({ outlineStyle: "none" } as object)]} value={search} onChangeText={setSearch} placeholder="Search" placeholderTextColor={t.colors.dim} selectionColor={t.colors.accent} keyboardAppearance={t.light ? "light" : "dark"} autoCapitalize="none" autoCorrect={false} clearButtonMode="while-editing" accessibilityLabel="Search" />
              </View>
            )}
            {tall ? (
              <FlatList
                data={shown}
                keyExtractor={(r) => r.key}
                keyboardShouldPersistTaps="handled"
                keyboardDismissMode="on-drag"
                  contentContainerStyle={{ paddingBottom: insets.bottom + 20 }}
                ItemSeparatorComponent={() => <View style={s.sep} />}
                ListEmptyComponent={<Text style={s.empty}>{search.trim() ? "Nothing matches." : empty}</Text>}
                ListFooterComponent={footer ? <View style={{ paddingHorizontal: 14, paddingTop: 12 }}>{footer}</View> : undefined}
                renderItem={({ item: r }) => <Row r={r} onPick={onPick} />}
              />
            ) : (
              // a short list sizes itself to its rows
              <View style={{ paddingBottom: insets.bottom + 16 }}>
                {shown.map((r, i) => (
                  <View key={r.key}>
                    {i > 0 && <View style={s.sep} />}
                    <Row r={r} onPick={onPick} />
                  </View>
                ))}
                {footer}
              </View>
            )}
          </View>
        </Animated.View>
      </View>
    </Modal>
  );
}
