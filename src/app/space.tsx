// One space: its tabs, each drawn with its split tree (the panes, laid out as on the desktop).
// Tap a pane to open it. Tabs: new, rename, move, close (asks). Panes: swap two inside a tab.
import { router, useLocalSearchParams } from "expo-router";
import { ArrowDown, ArrowLeftRight, ArrowUp, Ellipsis, FolderOpen, GitBranch, Pencil, Plus, X } from "lucide-react-native";
import { useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import Animated, { FadeIn, LinearTransition } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { HerdrSession, LayoutNode, Pane, Space, Tab } from "../core/contract";
import { ProgramIcon, SpaceAvatar, StatusDot, StatusMark } from "../ui/bits";
import { gitTail } from "../ui/format";
import * as haptics from "../ui/haptics";
import { Button, Center, Header, IconButton, Screen, Tap } from "../ui/kit";
import { machineLabel } from "../ui/machines";
import { tabTitle } from "../ui/names";
import { attempt, confirm, prompt, sheet, toast } from "../ui/overlay";
import { useSession, useWorld } from "../ui/session-context";
import { GUTTER, alpha, font, radius, themed, useTheme } from "../ui/theme";

const useStyles = themed((t) => ({
  title: { color: t.colors.foreground, fontFamily: font.semibold, fontSize: 17 },
  sub: { color: t.colors.dim, fontFamily: font.regular, fontSize: 12.5 },
  tab: { marginHorizontal: GUTTER, marginTop: 14, backgroundColor: t.colors.background, borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border, overflow: "hidden" },
  tabHead: { height: 48, flexDirection: "row", alignItems: "center", gap: 9, paddingLeft: 14, paddingRight: 4 },
  tabName: { color: t.colors.foreground, fontFamily: font.semibold, fontSize: 15.5, flexShrink: 1 },
  tabCount: { color: t.colors.dim, fontFamily: font.regular, fontSize: 13 },
  canvas: { backgroundColor: t.colors.canvas, padding: 7, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.colors.border },
  pane: { flex: 1, minHeight: 58, borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border, backgroundColor: t.colors.background, paddingHorizontal: 10, paddingVertical: 9, justifyContent: "space-between", gap: 6 },
  paneTop: { flexDirection: "row", alignItems: "center", gap: 7 },
  paneTitle: { flex: 1, color: t.colors.foreground, fontFamily: font.medium, fontSize: 13.5 },
  paneCwd: { color: t.colors.dim, fontFamily: font.mono, fontSize: 11 },
  swapBar: { marginHorizontal: GUTTER, marginTop: 14, borderRadius: radius.md, padding: 12, flexDirection: "row", alignItems: "center", gap: 10, backgroundColor: alpha(t.colors.accent, 0.1), borderWidth: StyleSheet.hairlineWidth, borderColor: alpha(t.colors.accent, 0.4) },
  swapText: { flex: 1, color: t.colors.foreground, fontFamily: font.medium, fontSize: 14 },
  gone: { flex: 1, alignItems: "center", justifyContent: "center", gap: 12, padding: 32 },
  goneText: { color: t.colors.muted, fontFamily: font.regular, fontSize: 15.5, textAlign: "center" },
}));

type Swap = { pane: string; tab: string } | null;

function leaves(n: LayoutNode): string[] {
  return n.terminal ? [n.terminal] : (n.children ?? []).flatMap(leaves);
}

/** A tab's splits: rows lay children side by side, columns stack them, sized by weight. */
function Split({ node, panes, depth, swap, onPane, onHold }: { node: LayoutNode; panes: Map<string, Pane>; depth: number; swap: Swap; onPane: (id: string) => void; onHold: (id: string) => void }) {
  const s = useStyles();
  const t = useTheme();
  if (node.terminal) {
    const pane = panes.get(node.terminal);
    const picked = swap?.pane === node.terminal;
    return (
      <Tap style={[s.pane, { flexGrow: node.weight || 1 }, swap && !picked && { borderColor: t.colors.accent, borderStyle: "dashed", borderWidth: 1 }, picked && { opacity: 0.5 }]} scale={0.97} onPress={() => onPane(node.terminal!)} onLongPress={() => onHold(node.terminal!)}>
        <View style={s.paneTop}>
          <ProgramIcon program={pane?.program} size={15} />
          <Text style={s.paneTitle} numberOfLines={1}>{pane?.title ?? "Gone"}</Text>
          {pane?.status === "blocked" ? <StatusDot status="blocked" size={8} /> : <StatusMark status={pane?.status} size={13} />}
        </View>
        {!!pane && <Text style={s.paneCwd} numberOfLines={1}>{pane.cwd}</Text>}
      </Tap>
    );
  }
  const kids = node.children ?? [];
  if (!kids.length) return null;
  // phones are narrow: a row deeper than the first level stacks, so no pane gets too thin to read
  const row = node.type !== "column" && depth === 0 && kids.length <= 2;
  return (
    <View style={{ flex: 1, flexGrow: node.weight || 1, flexDirection: row ? "row" : "column", gap: 7 }}>
      {kids.map((c) => (
        <Split key={c.id} node={c} panes={panes} depth={depth + 1} swap={swap} onPane={onPane} onHold={onHold} />
      ))}
    </View>
  );
}

function TabCard({ tab, index, space, session, panes, swap, setSwap }: { tab: Tab; index: number; space: Space; session: HerdrSession; panes: Map<string, Pane>; swap: Swap; setSwap: (s: Swap) => void }) {
  const s = useStyles();
  const count = leaves(tab.root).length;
  const name = tabTitle(tab, index);
  const swapping = swap?.tab === tab.id ? swap : null;

  const menu = () =>
    sheet({
      title: name,
      actions: [
        {
          label: "Rename",
          icon: Pencil,
          onPress: async () => {
            const to = await prompt({ title: "Rename tab", value: tab.name, placeholder: name, confirm: "Rename" });
            if (to && to !== tab.name) attempt("Rename", () => session.do({ command: "tab.rename", args: { id: tab.id, name: to } }));
          },
        },
        { label: "Move up", icon: ArrowUp, disabled: index === 0, onPress: () => attempt("Move", () => session.do({ command: "tab.move", args: { id: tab.id, to: index - 1 } })) },
        { label: "Move down", icon: ArrowDown, disabled: index === space.tabs.length - 1, onPress: () => attempt("Move", () => session.do({ command: "tab.move", args: { id: tab.id, to: index + 1 } })) },
        {
          label: "Close tab",
          icon: X,
          danger: true,
          onPress: async () => {
            const last = space.tabs.length === 1;
            if (await confirm({ title: `Close ${name}?`, message: `Its ${count === 1 ? "terminal is" : `${count} terminals are`} killed.${last ? " It is the last tab, so the space closes too." : ""}`, confirm: "Close tab", danger: true })) {
              if ((await attempt("Close tab", () => session.do({ command: "tab.close", args: { id: tab.id } }).then(() => true))) && last) router.back();
            }
          },
        },
      ],
    });

  const onPane = (id: string) => {
    if (swapping) {
      if (id !== swapping.pane) {
        haptics.success();
        attempt("Swap", () => session.do({ command: "pane.swap", args: { pane: swapping.pane, target: id } }));
      }
      return setSwap(null);
    }
    router.push({ pathname: "/pane", params: { address: id } });
  };

  const onHold = (id: string) => {
    const pane = panes.get(id);
    sheet({
      title: pane?.title ?? id,
      message: pane?.cwd,
      actions: [
        { label: "Files in its folder", icon: FolderOpen, onPress: () => router.push({ pathname: "/files", params: { address: id } }) },
        ...(count > 1 ? [{ label: "Swap with another pane", icon: ArrowLeftRight, onPress: () => (setSwap({ pane: id, tab: tab.id }), toast("Tap the pane to swap it with", "info")) }] : []),
      ],
    });
  };

  return (
    <Animated.View layout={LinearTransition.duration(220)} entering={FadeIn.duration(200)} style={s.tab}>
      <View style={s.tabHead}>
        <ProgramIcon program={tab.program} size={17} />
        <Text style={s.tabName} numberOfLines={1}>{name}</Text>
        {tab.status && <StatusDot status={tab.status} size={7} />}
        <View style={{ flex: 1 }} />
        <Text style={s.tabCount}>{count} {count === 1 ? "pane" : "panes"}</Text>
        <IconButton icon={Ellipsis} size={20} label={`More for ${name}`} onPress={menu} style={{ width: 40, height: 40 }} />
      </View>
      <View style={[s.canvas, { minHeight: count > 1 ? 112 : undefined }]}>
        <Split node={tab.root} panes={panes} depth={0} swap={swapping} onPane={onPane} onHold={onHold} />
      </View>
    </Animated.View>
  );
}

export default function SpaceScreen() {
  const s = useStyles();
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const session = useSession();
  const world = useWorld();
  const { id } = useLocalSearchParams<{ id: string }>();
  const space = world.spaces.find((x) => x.id === id);
  const [swap, setSwap] = useState<Swap>(null);

  if (!session) return null;
  if (!space) {
    return (
      <Screen>
        <Header title="Space" />
        <View style={s.gone}>
          <Text style={s.goneText}>This space is gone. Its last tab was closed, or its machine went offline.</Text>
          <Button label="Back" kind="ghost" small onPress={() => router.back()} />
        </View>
      </Screen>
    );
  }

  const panes = new Map(world.panes.map((p) => [p.id, p]));
  const machine = world.machines.find((m) => m.name === space.machine);
  const tail = gitTail(space.name, space.git);
  const rename = async () => {
    const name = await prompt({ title: "Rename space", value: space.name, confirm: "Rename" });
    if (name && name !== space.name) attempt("Rename", () => session.do({ command: "space.rename", args: { id: space.id, name } }));
  };
  const newTab = () => {
    haptics.bump();
    attempt("New tab", () => session.do({ command: "tab.new", args: { space: space.id } }));
  };

  return (
    <Screen>
      <Header
        middle={
          <Tap style={{ flexDirection: "row", alignItems: "center", gap: 10 }} onPress={rename} scale={0.98} accessibilityLabel="Rename space">
            <SpaceAvatar name={space.name} color={space.color} size={32} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={s.title} numberOfLines={1}>{space.name}</Text>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 4, marginTop: 1 }}>
                {!!tail && <GitBranch size={11} color={t.colors.dim} />}
                <Text style={s.sub} numberOfLines={1}>{[tail, machine ? machineLabel(machine) : ""].filter(Boolean).join(" · ")}</Text>
              </View>
            </View>
          </Tap>
        }
        right={
          <>
            <IconButton icon={Pencil} size={19} label="Rename space" onPress={rename} />
            <IconButton icon={Plus} label="New tab" onPress={newTab} color={t.colors.foreground} />
          </>
        }
      />
      <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + 32 }} showsVerticalScrollIndicator={false}>
        <Center>
          {swap && (
            <Animated.View entering={FadeIn.duration(160)} style={s.swapBar}>
              <ArrowLeftRight size={17} color={t.colors.accent} />
              <Text style={s.swapText}>Tap the pane to swap it with</Text>
              <Button label="Cancel" kind="plain" small onPress={() => setSwap(null)} style={{ height: 30, paddingHorizontal: 6 }} />
            </Animated.View>
          )}
          {space.tabs.map((tab, i) => (
            <TabCard key={tab.id} tab={tab} index={i} space={space} session={session} panes={panes} swap={swap} setSwap={setSwap} />
          ))}
          <Button label="New tab" icon={Plus} kind="ghost" onPress={newTab} style={{ marginHorizontal: GUTTER, marginTop: 16, height: 48 }} />
        </Center>
      </ScrollView>
    </Screen>
  );
}
