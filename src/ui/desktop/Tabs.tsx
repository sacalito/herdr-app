// The tab strip across the top of the desktop layout (Mac), like the Herdr desktop app's: the tabs of the
// space being looked at. Click = open it, double click = rename, x (or the menu) = close, + = new agent or tab.
import { ArrowLeft, ArrowRight, Bot, FolderOpen, LayoutGrid, Pencil, Plus, SquareTerminal, X } from "lucide-react-native";
import { useEffect, useRef, useState } from "react";
import { ScrollView, StyleSheet, Text, View, type ScrollViewInstance } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { Space, Tab } from "../../core/contract";
import { ProgramIcon, SpaceAvatar, Spinner } from "../bits";
import { tabTitle } from "../names";
import { useNav, useShown } from "../nav";
import { attempt, confirm, prompt, sheet } from "../overlay";
import { useHosts, type HostView } from "../session-context";
import { font, themed, useTheme } from "../theme";
import { Click, IconClick } from "./click";
import { leaves, paneOfTab, rememberPane } from "./state";

export const TAB_STRIP_HEIGHT = 46;
const DOUBLE_CLICK_MS = 350;

const useStyles = themed((t) => ({
  bar: { backgroundColor: t.colors.chrome, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.colors.border },
  row: { height: TAB_STRIP_HEIGHT, flexDirection: "row", alignItems: "center", paddingHorizontal: 10, gap: 3 },
  space: { height: 29, flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 8, borderRadius: 7, maxWidth: 190 },
  spaceName: { color: t.colors.foreground, fontFamily: font.semibold, fontSize: 12.8, flexShrink: 1 },
  divider: { width: StyleSheet.hairlineWidth, height: 18, backgroundColor: t.colors.border, marginHorizontal: 5 },
  tab: { height: 29, flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 10, borderRadius: 7, borderWidth: 1, borderColor: "transparent" },
  tabOn: { backgroundColor: t.colors.raised, borderColor: t.colors.border },
  tabText: { color: t.colors.muted, fontFamily: font.medium, fontSize: 12.8, maxWidth: 170 },
  dot: { width: 6, height: 6, borderRadius: 3 },
  none: { color: t.colors.dim, fontFamily: font.regular, fontSize: 12.8, paddingHorizontal: 6 },
}));

export function DesktopTabs() {
  const s = useStyles();
  const insets = useSafeAreaInsets();
  const hosts = useHosts();
  const shown = useShown();
  const nav = useNav();
  const scroll = useRef<ScrollViewInstance>(null);
  const offsets = useRef(new Map<string, number>());

  const shownHost = hosts.find((h) => h.profile.id === shown.profile) ?? hosts.find((h) => h.active);
  const world = shownHost?.world;
  const shownTab = shown.address ? world?.agents.find((a) => a.address === shown.address)?.tab ?? world?.panes.find((p) => p.id === shown.address)?.tab : undefined;
  const shownSpace = shown.space ?? (shownTab ? world?.spaces.find((sp) => sp.tabs.some((x) => x.id === shownTab))?.id : undefined);

  // a screen that belongs to no space (search, hosts, files of nothing): the strip keeps the last space
  const [last, setLast] = useState<{ profile: string; space: string } | null>(null);
  if (shownHost && shownSpace && (last?.profile !== shownHost.profile.id || last.space !== shownSpace)) setLast({ profile: shownHost.profile.id, space: shownSpace });
  const host = shownSpace ? shownHost : hosts.find((h) => h.profile.id === last?.profile);
  const space = host?.world.spaces.find((sp) => sp.id === (shownSpace ?? last?.space));
  const profileId = host?.profile.id;

  useEffect(() => {
    if (profileId && shownSpace && shownTab && shown.address) rememberPane(profileId, shownSpace, shownTab, shown.address);
  }, [profileId, shownSpace, shownTab, shown.address]);

  // the tab picked stays in view
  useEffect(() => {
    const x = shownTab ? offsets.current.get(shownTab) : undefined;
    if (x !== undefined) scroll.current?.scrollTo({ x: Math.max(0, x - 60), animated: true });
  }, [shownTab]);

  const add = () => {
    if (!host || !space) return;
    sheet({
      title: `New in ${space.name}`,
      actions: [
        { label: "New agent", icon: Bot, onPress: () => nav.newAgent(host.profile.id, { machine: space.machine, space: space.id }) },
        { label: "New tab", icon: SquareTerminal, hint: "shell", onPress: () => attempt("New tab", () => host.session.do({ command: "tab.new", args: { space: space.id } })) },
      ],
    });
  };

  return (
    <View style={[s.bar, { paddingTop: insets.top }]}>
      <View style={s.row}>
        {host && space ? (
          <>
            <Click style={[s.space, shown.space === space.id && { backgroundColor: s.tabOn.backgroundColor }]} onPress={() => nav.space(host.profile.id, space.id)} accessibilityRole="button" accessibilityLabel={`Overview of ${space.name}`}>
              <SpaceAvatar name={space.name} color={space.color} size={18} />
              <Text style={s.spaceName} numberOfLines={1}>{space.name}</Text>
            </Click>
            <View style={s.divider} />
            <ScrollView ref={scroll} horizontal showsHorizontalScrollIndicator={false} style={{ flex: 1 }} contentContainerStyle={{ alignItems: "center", gap: 3 }}>
              {space.tabs.map((tab, i) => (
                <View key={tab.id} onLayout={(e) => void offsets.current.set(tab.id, e.nativeEvent.layout.x)}>
                  <TabChip tab={tab} index={i} space={space} host={host} on={tab.id === shownTab} />
                </View>
              ))}
            </ScrollView>
            <IconClick icon={Plus} label="New agent or tab" size={16} onPress={add} />
            {!!shown.address && <IconClick icon={FolderOpen} label="Files in this folder" onPress={() => nav.files(host.profile.id, shown.address!)} />}
          </>
        ) : (
          <Text style={s.none} numberOfLines={1}>Pick a space or an agent on the left</Text>
        )}
      </View>
    </View>
  );
}

function TabChip({ tab, index, space, host, on }: { tab: Tab; index: number; space: Space; host: HostView; on: boolean }) {
  const s = useStyles();
  const t = useTheme();
  const nav = useNav();
  const { session, world } = host;
  const profileId = host.profile.id;
  const name = tabTitle(tab, index);
  const count = leaves(tab.root).length;
  const lastClick = useRef(0);
  // the status of its agent (the tab's own lags behind when the agent sits in a split)
  const agent = world.agents.filter((a) => a.tab === tab.id).sort((a, b) => b.since - a.since)[0];
  const status = agent?.status ?? tab.status;
  const program = tab.program ?? agent?.program ?? world.panes.find((p) => p.tab === tab.id)?.program;

  const open = () => {
    const address = paneOfTab(world, profileId, tab);
    if (address) nav.pane(profileId, address);
  };
  const rename = async () => {
    const to = await prompt({ title: "Rename tab", value: tab.name, placeholder: name, confirm: "Rename" });
    if (to && to !== tab.name) attempt("Rename", () => session.do({ command: "tab.rename", args: { id: tab.id, name: to } }));
  };
  const close = async () => {
    const last = space.tabs.length === 1;
    if (!(await confirm({ title: `Close ${name}?`, message: `Its ${count === 1 ? "terminal is" : `${count} terminals are`} killed.${last ? " It is the last tab, so the space closes too." : ""}`, confirm: "Close tab", danger: true }))) return;
    if (!(await attempt("Close tab", () => session.do({ command: "tab.close", args: { id: tab.id } }).then(() => true))) || !on) return;
    // the tab on screen is gone: its neighbour takes its place
    const next = space.tabs[index + 1] ?? space.tabs[index - 1];
    const address = next && paneOfTab(world, profileId, next);
    if (address) nav.pane(profileId, address);
  };
  const menu = () =>
    sheet({
      title: name,
      actions: [
        { label: "Rename", icon: Pencil, onPress: rename },
        { label: "Move left", icon: ArrowLeft, disabled: index === 0, onPress: () => attempt("Move", () => session.do({ command: "tab.move", args: { id: tab.id, to: index - 1 } })) },
        { label: "Move right", icon: ArrowRight, disabled: index === space.tabs.length - 1, onPress: () => attempt("Move", () => session.do({ command: "tab.move", args: { id: tab.id, to: index + 1 } })) },
        { label: "Overview of the space", icon: LayoutGrid, hint: count > 1 ? "swap panes" : undefined, onPress: () => nav.space(profileId, space.id) },
        { label: "Close tab", icon: X, danger: true, onPress: close },
      ],
    });
  const press = () => {
    const now = Date.now();
    if (now - lastClick.current < DOUBLE_CLICK_MS) {
      lastClick.current = 0;
      return void rename();
    }
    lastClick.current = now;
    if (!on) open();
  };

  return (
    <Click style={[s.tab, on && s.tabOn]} onPress={press} onLongPress={menu} accessibilityRole="tab" accessibilityState={{ selected: on }} accessibilityLabel={name}>
      {(hovered) => (
        <>
          <ProgramIcon program={program} size={14} />
          <Text style={[s.tabText, on && { color: t.colors.foreground }]} numberOfLines={1}>{name}</Text>
          {status === "working" && <Spinner size={12} />}
          {(status === "blocked" || status === "done") && <View style={[s.dot, { backgroundColor: status === "blocked" ? t.colors.blocked : t.colors.done }]} />}
          {(on || hovered) && <IconClick icon={X} label={`Close ${name}`} box={16} size={12} color={t.colors.dim} onPress={close} />}
        </>
      )}
    </Click>
  );
}
