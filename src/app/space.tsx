// One space: its tabs, each drawn with its split tree (the panes, laid out as on the desktop).
// Tap a pane to open it. Tabs: new, rename, move (hold and drag, or the menu), close (asks). Panes: swap two inside a tab.
import { router, useLocalSearchParams } from "expo-router";
import { ArrowDown, ArrowLeftRight, ArrowUp, Bot, Ellipsis, FolderOpen, GitBranch, Pencil, Plus, SquareTerminal, X } from "lucide-react-native";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import Animated, { FadeIn, useAnimatedRef, useAnimatedScrollHandler, useSharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { Agent, HerdrSession, LayoutNode, Pane, Space, Tab } from "../core/contract";
import { ProgramIcon, ProgramTile, SpaceAvatar, StatusDot, StatusMark } from "../ui/bits";
import { duration, gitTail, useNow } from "../ui/format";
import * as haptics from "../ui/haptics";
import { Button, Center, Header, IconButton, Screen, Tap } from "../ui/kit";
import { machineLabel } from "../ui/machines";
import { tabTitle } from "../ui/names";
import { useNav } from "../ui/nav";
import { attempt, confirm, prompt, sheet } from "../ui/overlay";
import { ReorderList, type Grip } from "../ui/reorder";
import { useSessionControl, useWorld } from "../ui/session-context";
import { GUTTER, alpha, font, radius, themed, useTheme } from "../ui/theme";

const useStyles = themed((t) => ({
  title: { color: t.colors.foreground, fontFamily: font.semibold, fontSize: 17 },
  sub: { color: t.colors.dim, fontFamily: font.regular, fontSize: 12.5 },
  tab: { marginHorizontal: GUTTER, marginTop: 10, backgroundColor: t.colors.background, borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border, overflow: "hidden" },
  tabRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingLeft: 12, paddingRight: 14, paddingVertical: 11 },
  tabTop: { flexDirection: "row", alignItems: "center", gap: 8 },
  tabName: { color: t.colors.foreground, fontFamily: font.semibold, fontSize: 16, flexShrink: 1 },
  age: { color: t.colors.dim, fontFamily: font.regular, fontSize: 12.5, fontVariant: ["tabular-nums"] },
  cwd: { color: t.colors.dim, fontFamily: font.mono, fontSize: 12, marginTop: 4 },
  sep: { height: StyleSheet.hairlineWidth, backgroundColor: t.colors.border, marginLeft: 62 },
  paneLine: { flexDirection: "row", alignItems: "center", gap: 9, minHeight: 42, paddingLeft: 62, paddingRight: 14 },
  paneTitle: { color: t.colors.foreground, fontFamily: font.medium, fontSize: 14, flexShrink: 1 },
  paneCwd: { flex: 1, minWidth: 40, color: t.colors.dim, fontFamily: font.mono, fontSize: 11.5, textAlign: "right" },
  swapBar: { marginHorizontal: GUTTER, marginTop: 14, borderRadius: radius.md, padding: 12, flexDirection: "row", alignItems: "center", gap: 10, backgroundColor: alpha(t.colors.accent, 0.1), borderWidth: StyleSheet.hairlineWidth, borderColor: alpha(t.colors.accent, 0.4) },
  swapText: { flex: 1, color: t.colors.foreground, fontFamily: font.medium, fontSize: 14 },
  gone: { flex: 1, alignItems: "center", justifyContent: "center", gap: 12, padding: 32 },
  goneText: { color: t.colors.muted, fontFamily: font.regular, fontSize: 15.5, textAlign: "center" },
}));

/** Swapping two panes of a tab: pane = the first one tapped (null = none yet). */
type Swap = { tab: string; pane: string | null } | null;

function leaves(n: LayoutNode): string[] {
  return n.terminal ? [n.terminal] : (n.children ?? []).flatMap(leaves);
}

function TabCard({ tab, index, space, session, panes, agents, now, swap, setSwap, grip }: { tab: Tab; index: number; space: Space; session: HerdrSession; panes: Map<string, Pane>; agents: Agent[]; now: number; swap: Swap; setSwap: (s: Swap) => void; /** a hold is the grip's: let go = the menu, move = drag the tab */ grip?: Grip }) {
  const s = useStyles();
  const t = useTheme();
  const ids = leaves(tab.root);
  const count = ids.length;
  const name = tabTitle(tab, index);
  const swapping = swap?.tab === tab.id ? swap : null;
  // the pane a tap on the tab opens: its agent's, else its first
  const agent = agents.filter((a) => a.tab === tab.id).sort((a, b) => b.since - a.since)[0];
  const main = agent?.address ?? ids[0];
  const status = agent?.status ?? tab.status;

  const open = (id: string | undefined) => id && router.push({ pathname: "/pane", params: { address: id } });

  const menu = () =>
    sheet({
      title: name,
      message: count === 1 ? panes.get(ids[0]!)?.cwd : undefined,
      actions: [
        { label: "Files", icon: FolderOpen, disabled: !main, onPress: () => main && router.push({ pathname: "/files", params: { address: main } }) },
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
        ...(count > 1 ? [{ label: "Swap two panes", icon: ArrowLeftRight, onPress: () => setSwap({ tab: tab.id, pane: null }) }] : []),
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

  // swapping: the first pane tapped is picked, the second trades places with it
  const onPane = (id: string) => {
    if (!swapping) return open(id);
    if (!swapping.pane) return setSwap({ tab: tab.id, pane: id });
    if (id !== swapping.pane) {
      haptics.success();
      attempt("Swap", () => session.do({ command: "pane.swap", args: { pane: swapping.pane!, target: id } }));
    }
    setSwap(null);
  };

  const single = count === 1 ? panes.get(ids[0]!) : undefined;

  const header = (
      <Tap style={s.tabRow} scale={0.985} onPress={() => open(main)} onLongPress={grip ? undefined : menu}>
        <ProgramTile program={tab.program ?? single?.program} size={38} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <View style={s.tabTop}>
            <Text style={s.tabName} numberOfLines={1}>{name}</Text>
            {status === "blocked" ? null : <StatusMark status={status} size={13} />}
            <View style={{ flex: 1 }} />
            {!!agent && agent.since > 0 && <Text style={s.age}>{duration(now - agent.since)}</Text>}
          </View>
          {single ? <Text style={s.cwd} numberOfLines={1} ellipsizeMode="head">{single.cwd}</Text> : <Text style={s.cwd} numberOfLines={1}>{count} panes</Text>}
          {status === "blocked" && <View style={{ alignSelf: "flex-start", marginTop: 6 }}><StatusMark status="blocked" /></View>}
        </View>
        <IconButton icon={Ellipsis} size={20} label={`More for ${name}`} onPress={menu} style={{ width: 38, height: 38, marginRight: -6 }} />
      </Tap>
  );

  return (
    <Animated.View entering={FadeIn.duration(200)} style={s.tab}>
      {grip ? grip(header, menu) : header}
      {count > 1 &&
        ids.map((id) => {
          const pane = panes.get(id);
          const picked = swapping?.pane === id;
          return (
            <View key={id}>
              <View style={s.sep} />
              <Tap style={[s.paneLine, picked && { opacity: 0.45 }]} scale={0.99} onPress={() => onPane(id)}>
                <ProgramIcon program={pane?.program} size={15} />
                <Text style={[s.paneTitle, swapping && !picked && { color: t.colors.accent }]} numberOfLines={1}>{pane?.title ?? "Gone"}</Text>
                <Text style={s.paneCwd} numberOfLines={1} ellipsizeMode="head">{pane?.cwd}</Text>
                {pane?.status === "blocked" ? <StatusDot status="blocked" size={8} /> : <StatusMark status={pane?.status} size={12} />}
              </Tap>
            </View>
          );
        })}
    </Animated.View>
  );
}

export default function SpaceScreen() {
  const s = useStyles();
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { session, profile } = useSessionControl();
  const nav = useNav();
  const world = useWorld();
  const { id } = useLocalSearchParams<{ id: string; profile?: string }>();
  const space = world.spaces.find((x) => x.id === id);
  const [swap, setSwap] = useState<Swap>(null);
  const now = useNow();
  // hold a tab and drag it to move it (src/ui/reorder.tsx); the page does not scroll meanwhile
  const [dragging, setDragging] = useState(false);
  const scrollRef = useAnimatedRef<Animated.ScrollView>();
  const offset = useSharedValue(0);
  const onScroll = useAnimatedScrollHandler((e) => {
    offset.value = e.contentOffset.y;
  });
  // a dropped tab shows in its new place at once; the world's own order takes over once it agrees (or snaps back)
  const [pending, setPending] = useState<string[] | null>(null);
  const realIds = (space?.tabs ?? []).map((x) => x.id).join("\n");
  if (pending && (pending.join("\n") === realIds || pending.length !== (space?.tabs.length ?? 0))) setPending(null);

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
  const tabs = pending ? pending.flatMap((x) => space.tabs.find((tb) => tb.id === x) ?? []) : space.tabs;
  const moveTab = async (tabId: string, to: number) => {
    const ids = space.tabs.map((x) => x.id).filter((x) => x !== tabId);
    ids.splice(to, 0, tabId);
    setPending(ids);
    const ok = await attempt("Move", () => session.do({ command: "tab.move", args: { id: tabId, to } }).then(() => true));
    if (!ok) setPending(null);
    else setTimeout(() => setPending((p) => (p === ids ? null : p)), 8000);
  };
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
  const newAgent = () => profile && nav.newAgent(profile.id, { machine: space.machine, space: space.id });
  // the + : an agent (a folder, a program, a first prompt) or an empty tab
  const add = () =>
    sheet({
      title: `New in ${space.name}`,
      actions: [
        { label: "New agent", icon: Bot, onPress: newAgent },
        { label: "New tab", icon: SquareTerminal, hint: "shell", onPress: newTab },
      ],
    });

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
            <IconButton icon={Plus} label="New agent or tab" onPress={add} color={t.colors.foreground} />
          </>
        }
      />
      <Animated.ScrollView ref={scrollRef} scrollEnabled={!dragging} onScroll={onScroll} scrollEventThrottle={16} contentContainerStyle={{ paddingBottom: insets.bottom + 32 }} showsVerticalScrollIndicator={false}>
        <Center>
          {swap && (
            <Animated.View entering={FadeIn.duration(160)} style={s.swapBar}>
              <ArrowLeftRight size={17} color={t.colors.accent} />
              <Text style={s.swapText}>{swap.pane ? "Now tap the pane to swap it with" : "Tap the first pane to swap"}</Text>
              <Button label="Cancel" kind="plain" small onPress={() => setSwap(null)} style={{ height: 30, paddingHorizontal: 6 }} />
            </Animated.View>
          )}
          <ReorderList
            ids={tabs.map((x) => x.id)}
            onMove={moveTab}
            onDragging={setDragging}
            scroll={{ ref: scrollRef, offset }}
            background="transparent"
            renderRow={(_, i, grip) => {
              const tab = tabs[i];
              return tab ? <TabCard tab={tab} index={i} space={space} session={session} panes={panes} agents={world.agents} now={now} swap={swap} setSwap={setSwap} grip={grip} /> : null;
            }}
          />
          <View style={{ flexDirection: "row", gap: 10, marginHorizontal: GUTTER, marginTop: 14 }}>
            <Button label="New agent" icon={Bot} kind="ghost" onPress={newAgent} style={{ flex: 1, height: 48 }} />
            <Button label="New tab" icon={Plus} kind="ghost" onPress={newTab} style={{ flex: 1, height: 48 }} />
          </View>
        </Center>
      </Animated.ScrollView>
    </Screen>
  );
}
