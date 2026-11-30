// New agent: where (host, machine, space), the folder (one in use, typed, or browsed on the machine), the
// program, and an optional first prompt. Opens the new pane when it is there.
import { router, useLocalSearchParams } from "expo-router";
import { Check, CornerLeftUp, Folder, FolderOpen, FolderSearch, Plus, X } from "lucide-react-native";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { Platform, ScrollView, StyleSheet, Text, View } from "react-native";
import { KeyboardAwareScrollView, KeyboardStickyView } from "react-native-keyboard-controller";
import Animated, { FadeIn } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { FileEntry, HerdrSession, Program, Space, World } from "../core/contract";
import { ProgramTile, SpaceAvatar, Spinner } from "../ui/bits";
import { baseName, parentPath } from "../ui/format";
import * as haptics from "../ui/haptics";
import { Button, Card, Center, Field, Header, IconButton, Screen, SectionTitle, Separator, Tap } from "../ui/kit";
import { machineLabel, orderedMachines } from "../ui/machines";
import { LOCAL, useNav } from "../ui/nav";
import { usePrefs } from "../ui/prefs";
import { useHosts } from "../ui/session-context";
import { GUTTER, alpha, font, radius, themed, useTheme } from "../ui/theme";

type Kind = "claude" | "claude-resume" | "codex" | "shell";
const CLAUDE: Program = { key: "claude", name: "Claude Code", icon: "claude.svg", agent: true };
const PROGRAMS: { kind: Kind; title: string; sub: string; program: Program }[] = [
  { kind: "claude", title: "Claude Code", sub: "A new session", program: CLAUDE },
  { kind: "claude-resume", title: "Resume", sub: "A past session", program: CLAUDE },
  { kind: "codex", title: "Codex", sub: "A new session", program: { key: "codex", name: "Codex", icon: "codex.svg", agent: true } },
  { kind: "shell", title: "Shell", sub: "Just a terminal", program: { key: "shell", name: "Shell", icon: "shell.svg" } },
];
/** How long to wait for the new pane to show up in the world before opening it anyway. */
const APPEAR_MS = 4_000;

const useStyles = themed((t) => ({
  chips: { paddingHorizontal: GUTTER, gap: 8 },
  chip: { height: 38, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, borderRadius: 12, backgroundColor: t.colors.background, borderWidth: 1, borderColor: t.colors.border },
  chipOn: { borderColor: t.colors.accent, backgroundColor: alpha(t.colors.accent, 0.12) },
  chipText: { color: t.colors.muted, fontFamily: font.medium, fontSize: 14.5, maxWidth: 190 },
  chipTextOn: { color: t.colors.foreground },
  dot: { width: 7, height: 7, borderRadius: 4 },
  label: { color: t.colors.dim, fontFamily: font.medium, fontSize: 12.5, paddingHorizontal: GUTTER + 4, paddingTop: 14, paddingBottom: 7 },
  row: { minHeight: 50, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 14, paddingVertical: 8 },
  rowTitle: { color: t.colors.foreground, fontFamily: font.medium, fontSize: 15 },
  rowSub: { color: t.colors.dim, fontFamily: font.mono, fontSize: 11.5, marginTop: 2 },
  crumb: { flexDirection: "row", alignItems: "center", gap: 9, paddingHorizontal: 14, height: 42, backgroundColor: t.colors.hover, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.colors.border },
  crumbText: { flex: 1, color: t.colors.muted, fontFamily: font.mono, fontSize: 12 },
  note: { color: t.colors.dim, fontFamily: font.regular, fontSize: 13.5, lineHeight: 19, paddingHorizontal: 14, paddingVertical: 14 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 10, paddingHorizontal: GUTTER },
  tile: { flexGrow: 1, flexBasis: "46%", flexDirection: "row", alignItems: "center", gap: 11, padding: 11, borderRadius: radius.lg, backgroundColor: t.colors.background, borderWidth: 1, borderColor: t.colors.border },
  tileTitle: { color: t.colors.foreground, fontFamily: font.semibold, fontSize: 15 },
  tileSub: { color: t.colors.dim, fontFamily: font.regular, fontSize: 12.5, marginTop: 1 },
  error: { color: t.colors.blocked, fontFamily: font.regular, fontSize: 13.5, lineHeight: 19, paddingHorizontal: GUTTER + 4, marginTop: 14 },
  footer: { paddingHorizontal: GUTTER, paddingTop: 10, backgroundColor: t.colors.chrome, borderTopWidth: 1, borderTopColor: t.colors.border },
}));

/** The pane screen wants the new terminal in the world: give the next refresh a moment (it opens anyway after). */
async function appears(session: HerdrSession, address: string) {
  const until = Date.now() + APPEAR_MS;
  while (Date.now() < until && !session.world.panes.some((p) => p.id === address) && !session.world.agents.some((a) => a.address === address)) await new Promise((r) => setTimeout(r, 150));
}

/** Folders in use on this machine: the picked space's first, then the rest, each once. */
function recentFolders(world: World | undefined, machine: string | null, space: Space | undefined) {
  if (!world) return [];
  const inSpace = new Set(space?.tabs.map((tab) => tab.id));
  const here = world.panes.filter((p) => machineOf(p.id) === machine && p.path);
  const seen = new Set<string>();
  return [...here.filter((p) => inSpace.has(p.tab)), ...here.filter((p) => !inSpace.has(p.tab))].flatMap((p) => (seen.has(p.path) ? [] : (seen.add(p.path), [{ path: p.path, cwd: p.cwd }]))).slice(0, 6);
}

/** the machine a terminal address is on: "server-1/t7" -> "server-1", "t7" -> null (the host itself) */
const machineOf = (address: string) => (address.includes("/") ? address.split("/")[0]! : null);

export default function AgentNew() {
  const s = useStyles();
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const nav = useNav();
  const hosts = useHosts();
  const { machineOrder } = usePrefs();
  const params = useLocalSearchParams<{ profile?: string; machine?: string; space?: string }>();

  const [hostId, setHostId] = useState(params.profile ?? hosts[0]?.profile.id ?? "");
  const host = hosts.find((h) => h.profile.id === hostId) ?? hosts[0];
  const world = host?.world;
  const session = host?.session;
  const machines = useMemo(() => (world ? orderedMachines(world, machineOrder[hostId]).filter((m) => m.connected) : []), [world, machineOrder, hostId]);

  const [where, setWhere] = useState<{ machine: string | null; space?: string }>(() => {
    const space = world?.spaces.find((x) => x.id === params.space);
    if (space) return { machine: space.machine, space: space.id };
    if (params.machine !== undefined) return { machine: params.machine === LOCAL ? null : params.machine };
    return { machine: machines[0]?.name ?? null };
  });
  const machine = machines.some((m) => m.name === where.machine) ? where.machine : (machines[0]?.name ?? null);
  const spaces = world?.spaces.filter((x) => x.machine === machine) ?? [];
  const space = spaces.find((x) => x.id === where.space);

  const recent = recentFolders(world, machine, space);

  // null = not touched: the first folder in use is offered
  const [typed, setTyped] = useState<string | null>(null);
  const folder = typed ?? recent[0]?.path ?? "";
  const [kind, setKind] = useState<Kind>("claude");
  const [first, setFirst] = useState("");
  const [browsing, setBrowsing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const pickWhere = (next: { machine: string | null; space?: string }) => {
    haptics.select();
    setWhere(next);
    // another machine has other folders
    if (next.machine !== machine) {
      setTyped(null);
      setBrowsing(null);
    }
  };

  const takesPrompt = kind === "claude" || kind === "codex";
  const ready = !!session && !!world?.connected && machines.length > 0 && folder.trim().length > 0;

  const start = async () => {
    if (!session || !host || !ready) return;
    setBusy(true);
    setError("");
    try {
      if (typeof (session as Partial<HerdrSession>).startAgent !== "function") throw new Error("This build cannot start agents yet.");
      const address = await session.startAgent({ space: space?.id, machine, folder: folder.trim(), program: kind, prompt: takesPrompt && first.trim() ? first.trim() : undefined });
      await appears(session, address);
      haptics.success();
      router.back();
      setTimeout(() => nav.pane(host.profile.id, address, kind === "shell" || kind === "claude-resume" ? "terminal" : undefined), 0);
    } catch (e) {
      haptics.fail();
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  return (
    <Screen>
      <Header title="New agent" back={false} left={<IconButton icon={X} label="Close" color={t.colors.foreground} onPress={() => router.back()} />} />
      <KeyboardAwareScrollView bottomOffset={110} keyboardShouldPersistTaps="handled" keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"} contentContainerStyle={{ paddingBottom: 28 }} showsVerticalScrollIndicator={false}>
        <Center>
          <SectionTitle>Where</SectionTitle>
          {hosts.length > 1 && (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={[s.chips, { paddingBottom: 8 }]} keyboardShouldPersistTaps="handled">
              {hosts.map((h) => (
                <Chip key={h.profile.id} on={h.profile.id === host?.profile.id} label={h.profile.name} onPress={() => (haptics.select(), setHostId(h.profile.id), setTyped(null), setBrowsing(null))} />
              ))}
            </ScrollView>
          )}
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.chips} keyboardShouldPersistTaps="handled">
            {machines.map((m) => (
              <Chip key={m.name ?? ""} on={m.name === machine} label={machineLabel(m)} left={<View style={[s.dot, { backgroundColor: t.colors.ansi2 }]} />} onPress={() => pickWhere({ machine: m.name })} />
            ))}
          </ScrollView>
          {machines.length === 0 && <Text style={s.note}>{world?.connected ? "No machine is online." : "Not connected to the host yet."}</Text>}

          {machines.length > 0 && (
            <>
              <Text style={s.label}>Space</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.chips} keyboardShouldPersistTaps="handled">
                <Chip on={!space} label="New space" left={<Plus size={15} color={!space ? t.colors.accent : t.colors.muted} strokeWidth={2.4} />} onPress={() => pickWhere({ machine })} />
                {spaces.map((x) => (
                  <Chip key={x.id} on={x.id === space?.id} label={x.name} left={<SpaceAvatar name={x.name} color={x.color} size={20} />} onPress={() => pickWhere({ machine, space: x.id })} />
                ))}
              </ScrollView>
            </>
          )}

          <SectionTitle>Folder</SectionTitle>
          {browsing !== null && session ? (
            <Browser session={session} machine={machine} dir={browsing} onDir={setBrowsing} onUse={(path) => (haptics.select(), setTyped(path), setBrowsing(null))} onCancel={() => setBrowsing(null)} />
          ) : (
            <>
              <View style={{ paddingHorizontal: GUTTER, marginBottom: -6 }}>
                <Field mono placeholder="/home/you/project" value={folder} onChangeText={setTyped} keyboardType="url" />
              </View>
              <Card>
                {recent.map((r, i) => (
                  <View key={r.path}>
                    {i > 0 && <Separator inset={45} />}
                    <Tap style={s.row} scale={0.985} onPress={() => (haptics.select(), setTyped(r.path))}>
                      <Folder size={19} color={t.colors.muted} />
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Text style={s.rowTitle} numberOfLines={1}>{baseName(r.path)}</Text>
                        <Text style={s.rowSub} numberOfLines={1} ellipsizeMode="head">{r.cwd || r.path}</Text>
                      </View>
                      {r.path === folder && <Check size={18} color={t.colors.accent} strokeWidth={2.4} />}
                    </Tap>
                  </View>
                ))}
                {recent.length > 0 && <Separator inset={45} />}
                <Tap style={s.row} scale={0.985} disabled={!session || machines.length === 0} onPress={() => setBrowsing(folder.trim() || recent[0]?.path || "/")}>
                  <FolderSearch size={19} color={t.colors.accent} />
                  <Text style={[s.rowTitle, { color: t.colors.accent, flex: 1 }]}>Browse on {machines.find((m) => m.name === machine) ? machineLabel(machines.find((m) => m.name === machine)!) : "the machine"}…</Text>
                </Tap>
              </Card>
            </>
          )}

          <SectionTitle>Program</SectionTitle>
          <View style={s.grid}>
            {PROGRAMS.map((p) => {
              const on = p.kind === kind;
              return (
                <Tap key={p.kind} style={[s.tile, on && s.chipOn]} scale={0.97} onPress={() => (haptics.select(), setKind(p.kind))} accessibilityRole="radio" accessibilityState={{ selected: on }}>
                  <ProgramTile program={p.program} size={36} />
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={s.tileTitle} numberOfLines={1}>{p.title}</Text>
                    <Text style={s.tileSub} numberOfLines={1}>{p.sub}</Text>
                  </View>
                </Tap>
              );
            })}
          </View>

          {takesPrompt && (
            <Animated.View entering={FadeIn.duration(160)}>
              <SectionTitle>First prompt (optional)</SectionTitle>
              <View style={{ paddingHorizontal: GUTTER, marginBottom: -16 }}>
                <Field multiline placeholder="What should it work on?" value={first} onChangeText={setFirst} autoCapitalize="sentences" autoCorrect style={{ minHeight: 96 }} />
              </View>
            </Animated.View>
          )}
          {!!error && <Text style={s.error} selectable>{error}</Text>}
        </Center>
      </KeyboardAwareScrollView>
      <KeyboardStickyView offset={{ closed: 0, opened: Math.max(insets.bottom, 12) - 10 }}>
        <View style={[s.footer, { paddingBottom: Math.max(insets.bottom, 12) }]}>
          <Center>
            <Button label={kind === "shell" ? "Open the shell" : kind === "claude-resume" ? "Open and resume" : "Start the agent"} onPress={start} busy={busy} disabled={!ready} />
          </Center>
        </View>
      </KeyboardStickyView>
    </Screen>
  );
}

function Chip({ label, on, left, onPress }: { label: string; on: boolean; left?: ReactNode; onPress: () => void }) {
  const s = useStyles();
  return (
    <Tap style={[s.chip, on && s.chipOn]} scale={0.96} haptic={false} onPress={onPress} accessibilityRole="radio" accessibilityState={{ selected: on }}>
      {left}
      <Text style={[s.chipText, on && s.chipTextOn]} numberOfLines={1}>{label}</Text>
    </Tap>
  );
}

/** The machine's folders, one level at a time: tap one to go in, "Use this folder" to take the one shown. */
function Browser({ session, machine, dir, onDir, onUse, onCancel }: { session: HerdrSession; machine: string | null; dir: string; onDir: (dir: string) => void; onUse: (dir: string) => void; onCancel: () => void }) {
  const s = useStyles();
  const t = useTheme();
  const [listing, setListing] = useState<{ dir: string; folders: FileEntry[]; error: string | null } | null>(null);
  const folders = listing?.dir === dir ? listing.folders : null;
  const error = listing?.dir === dir ? listing.error : null;

  useEffect(() => {
    let stop = false;
    session.ls(machine, dir).then(
      (list) => !stop && setListing({ dir, folders: list.filter((e) => e.dir && !e.name.startsWith(".")).sort((a, b) => a.name.localeCompare(b.name)), error: null }),
      (e) => !stop && setListing({ dir, folders: [], error: e instanceof Error ? e.message : String(e) }),
    );
    return () => {
      stop = true;
    };
  }, [session, machine, dir]);

  return (
    <>
      <Card>
        <View style={s.crumb}>
          <FolderOpen size={16} color={t.colors.muted} />
          <Text style={s.crumbText} numberOfLines={1} ellipsizeMode="head">{dir}</Text>
          {!folders && <Spinner size={14} color={t.colors.dim} />}
        </View>
        {dir !== "/" && (
          <Tap style={s.row} scale={0.985} onPress={() => onDir(parentPath(dir))}>
            <CornerLeftUp size={18} color={t.colors.muted} />
            <Text style={[s.rowTitle, { color: t.colors.muted }]}>Up</Text>
          </Tap>
        )}
        {folders?.map((e) => (
          <View key={e.path}>
            <Separator inset={45} />
            <Tap style={s.row} scale={0.985} onPress={() => onDir(e.path)}>
              <Folder size={19} color={t.colors.muted} />
              <Text style={[s.rowTitle, { flex: 1 }]} numberOfLines={1}>{e.name}</Text>
            </Tap>
          </View>
        ))}
        {!!error && <Text style={[s.note, { color: t.colors.blocked }]}>{error}</Text>}
        {folders && !error && folders.length === 0 && <Text style={s.note}>No folders in here.</Text>}
      </Card>
      <View style={{ flexDirection: "row", gap: 10, paddingHorizontal: GUTTER, marginTop: 12 }}>
        <Button label="Cancel" kind="ghost" small style={{ flex: 1, height: 46 }} onPress={onCancel} />
        <Button label="Use this folder" kind="solid" small style={{ flex: 1.4, height: 46 }} onPress={() => onUse(dir)} />
      </View>
    </>
  );
}
