// The desktop sidebar (Mac): what Home shows on a phone, laid out like the Herdr desktop app's sidebar.
// Host on top, Spaces by machine, Agents by priority, Settings at the bottom left. Dense rows that light up
// under the pointer; every menu is also behind a "..." button, nothing needs a swipe or a pull.
// Nothing moves by itself: the machine blocks keep one order across all hosts (prefs.sidebarOrder), whichever
// host is the active one. Press a machine header and drag = move its block; press a space and drag = move it
// among its machine's spaces (space.move).
import { router } from "expo-router";
import { ArrowDown, ArrowUp, Bot, ChevronDown, ChevronsUpDown, Ellipsis, FolderOpen, GitBranch, LayoutGrid, Pencil, Plus, RotateCw, Search, Settings, SquareTerminal, Trash2 } from "lucide-react-native";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { Agent, HerdrSession, Machine, MachineLoad, SessionState, Space, Status, World } from "../../core/contract";
import { ProgramIcon, SpaceAvatar, Spinner, STATUS_LABEL, StatusDot, StatusMark, statusColor } from "../bits";
import { duration, gitTail, useNow } from "../format";
import { Logo } from "../logo";
import { machineLabel, orderedMachines, renameInOrder } from "../machines";
import { useNav, useShown } from "../nav";
import { attempt, confirm, prompt, sheet } from "../overlay";
import { setPrefs, usePrefs } from "../prefs";
import { useProfiles } from "../profiles";
import { ReorderList, type Grip } from "../reorder";
import { useHosts, useSessionControl, type HostView } from "../session-context";
import { alpha, font, themed, useTheme } from "../theme";
import { Click, IconClick } from "./click";
import { openSettings, paneOfSpace } from "./state";

const RANK: Record<Status, number> = { blocked: 3, working: 2, done: 1, idle: 0 };
const SECTIONS: Status[] = ["blocked", "working", "done", "idle"];

const useStyles = themed((t) => ({
  root: { flex: 1, backgroundColor: t.colors.chrome },
  top: { height: 46, flexDirection: "row", alignItems: "center", paddingLeft: 8, paddingRight: 8, gap: 2 },
  host: { flex: 1, minWidth: 0, height: t.z(30), flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 6, borderRadius: 7 },
  hostName: { color: t.colors.foreground, fontFamily: font.semibold, fontSize: t.z(13.5), flexShrink: 1 },
  summary: { color: t.colors.dim, fontFamily: font.regular, fontSize: t.z(11.5), paddingHorizontal: 16, paddingBottom: 4 },
  banner: { marginHorizontal: 8, marginBottom: 6, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 7, flexDirection: "row", alignItems: "center", gap: 8, borderWidth: StyleSheet.hairlineWidth },
  bannerTitle: { fontFamily: font.semibold, fontSize: t.z(12.5) },
  bannerText: { color: t.colors.muted, fontFamily: font.regular, fontSize: t.z(11.5), marginTop: 1 },
  retry: { height: t.z(24), paddingHorizontal: 8, borderRadius: 6, justifyContent: "center", backgroundColor: t.colors.hover },
  retryText: { color: t.colors.foreground, fontFamily: font.medium, fontSize: t.z(12) },
  section: { height: t.z(31), flexDirection: "row", alignItems: "center", paddingLeft: 16, paddingRight: 8, gap: 6 },
  sectionText: { color: t.colors.dim, fontFamily: font.medium, fontSize: t.z(11.5) },
  machine: { height: t.z(26), flexDirection: "row", alignItems: "center", gap: 7, paddingLeft: 16, paddingRight: 8 },
  machineName: { color: t.colors.dim, fontFamily: font.medium, fontSize: t.z(11.5), maxWidth: "45%" },
  load: { color: t.colors.dim, fontFamily: font.mono, fontSize: t.z(9.5), flexShrink: 1 },
  tag: { color: t.colors.accent, fontFamily: font.semibold, fontSize: t.z(10), paddingHorizontal: 5, paddingVertical: 1, borderRadius: 4, backgroundColor: alpha(t.colors.accent, 0.13), overflow: "hidden", maxWidth: 90 },
  row: { height: t.z(30), marginHorizontal: 8, paddingHorizontal: 8, borderRadius: 7, flexDirection: "row", alignItems: "center", gap: 8 },
  picked: { backgroundColor: t.colors.selected },
  name: { color: t.colors.foreground, fontFamily: font.medium, fontSize: t.z(13), flexShrink: 1 },
  git: { color: t.colors.dim, fontFamily: font.regular, fontSize: t.z(11.5), flexShrink: 1 },
  count: { color: t.colors.dim, fontFamily: font.regular, fontSize: t.z(11), fontVariant: ["tabular-nums"] },
  empty: { color: t.colors.dim, fontFamily: font.regular, fontSize: t.z(12), paddingHorizontal: 16, paddingVertical: 6, lineHeight: 17 },
  group: { height: t.z(24), flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 16 },
  groupText: { fontFamily: font.medium, fontSize: t.z(11) },
  agent: { minHeight: t.z(42), marginHorizontal: 8, paddingHorizontal: 8, paddingVertical: 5, borderRadius: 7, flexDirection: "row", alignItems: "flex-start", gap: 8 },
  agentLine: { flexDirection: "row", alignItems: "center", gap: 6 },
  detail: { flex: 1, color: t.colors.muted, fontFamily: font.regular, fontSize: t.z(12) },
  ask: { flex: 1, color: t.colors.blocked, fontFamily: font.medium, fontSize: t.z(12) },
  unread: { width: 6, height: 6, borderRadius: 3, backgroundColor: t.colors.done },
  footer: { height: t.z(38), flexDirection: "row", alignItems: "center", paddingHorizontal: 8, gap: 2, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.colors.border },
  settings: { height: t.z(28), flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 8, borderRadius: 7 },
  settingsText: { color: t.colors.muted, fontFamily: font.medium, fontSize: t.z(12.5) },
}));

const blockKey = (host: HostView, machine: Machine) => `${host.profile.id}\n${machine.name ?? ""}`;

// A press that became a drag must not also open the row or its menu.
let dragging = false;
let draggedAt = 0;
const onDragging = (on: boolean) => {
  dragging = on;
  draggedAt = Date.now();
};
const justDragged = () => dragging || Date.now() - draggedAt < 400;

const hasContent = (w: World) => w.machines.length > 0 || w.agents.length > 0 || w.spaces.length > 0;
const updating = (h: HostView) => h.state.kind === "connecting" && hasContent(h.world);
const lost = (state: SessionState) => state.kind === "failed" || state.kind === "closed";

export function DesktopSidebar() {
  const s = useStyles();
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const hosts = useHosts();
  const { profile, reconnect } = useSessionControl();
  const { machineOrder, agentsCollapsed, sidebarOrder } = usePrefs();
  const saved = useProfiles();
  const nav = useNav();
  const shown = useShown();
  const now = useNow();
  const [refreshing, setRefreshing] = useState(false);
  const multi = hosts.length > 1;

  const sorted = useMemo(() => hosts.flatMap((host) => host.world.agents.map((agent) => ({ agent, host }))).sort((a, b) => RANK[b.agent.status] - RANK[a.agent.status] || b.agent.since - a.agent.since), [hosts]);
  const blocks = useMemo(() => {
    // useHosts() puts the active host first: here the hosts stand in the order of the saved list, always
    const at = (h: HostView) => {
      const i = saved.findIndex((p) => p.id === h.profile.id);
      return i < 0 ? saved.length : i;
    };
    const all = [...hosts].sort((a, b) => at(a) - at(b)).flatMap((host) => orderedMachines(host.world, machineOrder[host.profile.id]).map((machine) => ({ key: blockKey(host, machine), host, machine })));
    // then the order they were dragged to; a block never placed keeps its natural place after those
    const placed = (key: string) => {
      const i = sidebarOrder.indexOf(key);
      return i < 0 ? sidebarOrder.length : i;
    };
    return all.map((b, i) => ({ b, i })).sort((x, y) => placed(x.b.key) - placed(y.b.key) || x.i - y.i).map((x) => x.b);
  }, [hosts, saved, machineOrder, sidebarOrder]);
  const placeBlock = (key: string, to: number) => {
    const keys = blocks.map((b) => b.key).filter((k) => k !== key);
    keys.splice(to, 0, key);
    setPrefs({ sidebarOrder: keys });
  };
  const needs = sorted.filter((x) => x.agent.status === "blocked").length;
  const working = sorted.filter((x) => x.agent.status === "working").length;
  const anyConnected = hosts.some((h) => h.state.kind === "connected");
  const anyLive = hosts.some((h) => h.world.connected);
  const stale = hosts.some(updating);
  const title = multi ? `${hosts.length} hosts` : profile?.name ?? "Sac Herd";

  // the space whose tabs are on top: the one shown, or the one of the pane shown
  const shownHost = hosts.find((h) => h.profile.id === shown.profile) ?? hosts.find((h) => h.active);
  const shownSpace = shown.space ?? (shown.address ? shownHost?.world.agents.find((a) => a.address === shown.address)?.space ?? spaceOfPane(shownHost?.world, shown.address) : undefined);

  // the phone's pull to refresh, as a button: read every world again; a host that gave up is dialled again
  const refresh = useCallback(async () => {
    setRefreshing(true);
    const until = Date.now() + 700;
    await Promise.all(
      hosts.map(async (h) => {
        try {
          if (lost(h.state) || typeof (h.session as Partial<HerdrSession>).refresh !== "function") await reconnect(h.profile.id);
          else await h.session.refresh();
        } catch {}
      }),
    );
    setTimeout(() => setRefreshing(false), Math.max(0, until - Date.now()));
  }, [hosts, reconnect]);

  const summary = !anyConnected && !stale ? "Not connected" : [stale ? "Updating…" : "", needs ? `${needs} ${needs === 1 ? "needs" : "need"} you` : "", working ? `${working} working` : ""].filter(Boolean).join(" · ");

  return (
    <View style={[s.root, { paddingTop: insets.top }]}>
      <View style={s.top}>
        <Click style={s.host} onPress={() => router.push("/hosts")} accessibilityRole="button" accessibilityLabel="Switch host">
          <Logo size={22} />
          <Text style={s.hostName} numberOfLines={1}>{title}</Text>
          <ChevronsUpDown size={12} color={t.colors.dim} />
        </Click>
        <IconClick icon={Search} label="Search all agents" onPress={() => router.push("/search")} disabled={!anyLive} />
        <IconClick icon={Plus} label="New agent" size={17} onPress={() => profile && nav.newAgent(profile.id)} disabled={!anyLive} />
      </View>
      {!!summary && <Text style={s.summary} numberOfLines={1}>{summary}</Text>}

      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 14 }}>
        {hosts.map((h) => (updating(h) ? null : <Banner key={h.profile.id} state={h.state} world={h.world} name={h.profile.name || "the host"} onRetry={refresh} />))}

        <View style={s.section}>
          <Text style={s.sectionText}>Spaces</Text>
        </View>
        <ReorderList
          press
          ids={blocks.map((b) => b.key)}
          background={t.colors.chrome}
          onMove={placeBlock}
          onDragging={onDragging}
          renderRow={(_, i, grip) => {
            const b = blocks[i];
            return b ? <MachineBlock machine={b.machine} host={b.host} hostChip={multi} shownSpace={shownHost?.profile.id === b.host.profile.id ? shownSpace : undefined} grip={grip} /> : null;
          }}
        />
        {anyConnected && blocks.length === 0 && <Text style={s.empty}>No machines yet. Add one in Settings.</Text>}

        {(sorted.length > 0 || anyLive) && (
          <>
            <Click style={[s.section, { marginTop: 10 }]} hoverStyle={null} onPress={() => setPrefs({ agentsCollapsed: !agentsCollapsed })} accessibilityRole="button" accessibilityLabel={agentsCollapsed ? "Show agents" : "Hide agents"}>
              <Text style={s.sectionText}>Agents</Text>
              {agentsCollapsed && <Text style={s.count}>{sorted.length}</Text>}
              {agentsCollapsed && needs > 0 && <StatusDot status="blocked" size={6} />}
              {agentsCollapsed && working > 0 && <Spinner size={11} />}
              <View style={{ flex: 1 }} />
              <View style={{ width: 26, alignItems: "center" }}>
                <ChevronDown size={14} color={t.colors.dim} style={{ transform: [{ rotate: agentsCollapsed ? "-90deg" : "0deg" }] }} />
              </View>
            </Click>
            {!agentsCollapsed &&
              SECTIONS.map((status) => {
                const members = sorted.filter((x) => x.agent.status === status);
                if (!members.length) return null;
                return (
                  <View key={status}>
                    <View style={s.group}>
                      <Text style={[s.groupText, { color: status === "idle" ? t.colors.dim : statusColor(t, status) }]}>{STATUS_LABEL[status]}</Text>
                      <Text style={s.count}>{members.length}</Text>
                    </View>
                    {members.map(({ agent, host }) => (
                      <AgentRow key={`${host.profile.id}\n${agent.address}`} agent={agent} now={now} host={host} hostChip={multi} picked={shown.address === agent.address && (!shown.profile || shown.profile === host.profile.id)} />
                    ))}
                  </View>
                );
              })}
            {!agentsCollapsed && anyLive && sorted.length === 0 && <Text style={s.empty}>No agent status yet. Agents show up here when they report what they are doing.</Text>}
          </>
        )}
      </ScrollView>

      <View style={[s.footer, { marginBottom: insets.bottom }]}>
        <Click style={s.settings} onPress={() => openSettings()} accessibilityRole="button" accessibilityLabel="Settings">
          {(hovered) => (
            <>
              <Settings size={15} color={hovered ? t.colors.foreground : t.colors.muted} />
              <Text style={[s.settingsText, hovered && { color: t.colors.foreground }]}>Settings</Text>
            </>
          )}
        </Click>
        <View style={{ flex: 1 }} />
        {refreshing ? <View style={{ width: 26, alignItems: "center" }}><Spinner size={13} color={t.colors.dim} /></View> : <IconClick icon={RotateCw} label="Refresh" size={14} onPress={refresh} />}
      </View>
    </View>
  );
}

function spaceOfPane(world: World | undefined, address: string): string | undefined {
  const tab = world?.panes.find((p) => p.id === address)?.tab;
  return tab ? world?.spaces.find((sp) => sp.tabs.some((x) => x.id === tab))?.id : undefined;
}

function Banner({ state, world, name, onRetry }: { state: SessionState; world: World; name: string; onRetry: () => void }) {
  const s = useStyles();
  const t = useTheme();
  let tone = t.colors.working;
  let title = "";
  let text = "";
  let retry = false;
  if (state.kind === "connecting") title = `Connecting to ${name}…`;
  else if (state.kind === "reconnecting") {
    title = "Reconnecting…";
    text = `${state.reason}${state.attempt > 1 ? ` · attempt ${state.attempt}` : ""}`;
  } else if (state.kind === "failed") {
    tone = t.colors.blocked;
    title = "Could not connect";
    text = state.reason;
    retry = true;
  } else if (state.kind === "closed") {
    tone = t.colors.idle;
    title = "Disconnected";
    retry = true;
  } else if (!world.connected) {
    title = "Waiting for herdr-core…";
    text = "The host answered, but herdr-core is not running there.";
  } else return null;
  return (
    <View style={[s.banner, { backgroundColor: alpha(tone, 0.1), borderColor: alpha(tone, 0.35) }]}>
      {retry ? <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: tone }} /> : <Spinner size={13} color={tone} />}
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={[s.bannerTitle, { color: tone }]} numberOfLines={1}>{title}</Text>
        {!!text && <Text style={s.bannerText} numberOfLines={3}>{text}</Text>}
      </View>
      {retry && (
        <Click style={s.retry} onPress={onRetry} accessibilityRole="button">
          <Text style={s.retryText}>Retry</Text>
        </Click>
      )}
    </View>
  );
}

function useLoad(session: HerdrSession, machine: Machine): MachineLoad | null {
  const [load, setLoad] = useState<MachineLoad | null>(null);
  useEffect(() => {
    if (!machine.connected) return;
    let stop = false;
    const read = () =>
      session
        .machineLoad(machine.name)
        .then((l) => !stop && setLoad(l))
        .catch(() => !stop && setLoad(null));
    read();
    const id = setInterval(read, 10_000);
    return () => {
      stop = true;
      clearInterval(id);
    };
  }, [session, machine.name, machine.connected]);
  return machine.connected ? load : null;
}

function MachineBlock({ machine: m, host, hostChip, shownSpace, grip }: { machine: Machine; host: HostView; hostChip: boolean; shownSpace?: string; /** the header is what the block is dragged by */ grip: Grip }) {
  const s = useStyles();
  const t = useTheme();
  const nav = useNav();
  const { session, world } = host;
  const profileId = host.profile.id;
  const load = useLoad(session, m);
  const real = world.spaces.filter((x) => x.machine === m.name);
  // a dropped space shows in its new place right away; the world's own order takes over once it agrees
  // (or the move failed: then it snaps back)
  const [pending, setPending] = useState<string[] | null>(null);
  const realIds = real.map((x) => x.id).join("\n");
  if (pending && (pending.join("\n") === realIds || pending.length !== real.length)) setPending(null);
  const spaces = pending ? pending.flatMap((id) => real.find((x) => x.id === id) ?? []) : real;
  const move = async (id: string, to: number) => {
    const ids = real.map((x) => x.id).filter((x) => x !== id);
    ids.splice(to, 0, id);
    setPending(ids);
    const ok = await attempt("Move", () => session.do({ command: "space.move", args: { id, to } }).then(() => true));
    if (!ok) setPending(null);
    else setTimeout(() => setPending((p) => (p === ids ? null : p)), 8000);
  };
  const label = machineLabel(m);
  const hot = (v: number) => (v >= 90 ? t.colors.blocked : v >= 75 ? t.colors.working : t.colors.dim);

  const newSpace = () => void attempt("New space", () => session.do({ command: "space.new", args: { machine: m.name } }));
  const add = () =>
    sheet({
      title: `New on ${label}`,
      actions: [
        { label: "New agent", icon: Bot, onPress: () => nav.newAgent(profileId, { machine: m.name }) },
        { label: "New space", icon: LayoutGrid, onPress: newSpace },
      ],
    });
  const menu = () =>
    sheet({
      title: label,
      message: m.connected ? undefined : "This machine is offline.",
      actions: [
        { label: "New agent here", icon: Bot, disabled: !m.connected, onPress: () => nav.newAgent(profileId, { machine: m.name }) },
        { label: "New space here", icon: LayoutGrid, disabled: !m.connected, onPress: newSpace },
        ...(m.name
          ? [
              {
                label: "Rename",
                icon: Pencil,
                onPress: async () => {
                  const to = await prompt({ title: "Rename machine", message: "Only this host's name for it. Its terminal addresses change with it.", value: m.name!, confirm: "Rename" });
                  if (to && to !== m.name && (await attempt("Rename", () => session.machineRename(m.name!, to).then(() => true)))) renameInOrder(profileId, m.name!, to);
                },
              },
              {
                label: "Remove",
                icon: Trash2,
                danger: true,
                onPress: async () => {
                  if (await confirm({ title: `Remove ${m.name}?`, message: "Its terminals keep running there. Adding it again brings its spaces back.", confirm: "Remove", danger: true })) attempt("Remove", () => session.machineRemove(m.name!));
                },
              },
            ]
          : []),
      ],
    });

  return (
    <View style={!m.connected && { opacity: 0.6 }}>
      {grip(
      <View style={s.machine}>
        <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: m.connected ? t.colors.ansi2 : t.colors.idle }} />
        <Text style={s.machineName} numberOfLines={1}>{label}</Text>
        {hostChip && <Text style={s.tag} numberOfLines={1}>{host.profile.name}</Text>}
        {!m.connected && <Text style={s.load}>offline</Text>}
        {load && (
          <Text style={s.load} numberOfLines={1}>
            <Text style={{ color: hot(load.cpu) }}>cpu {load.cpu}%</Text> <Text style={{ color: hot(load.mem) }}>mem {load.mem}%</Text> <Text style={{ color: hot(load.disk) }}>disk {load.disk}%</Text>
          </Text>
        )}
        <View style={{ flex: 1 }} />
        <IconClick icon={Ellipsis} label={`More for ${label}`} box={22} size={14} color={t.colors.dim} onPress={menu} />
        {m.connected && <IconClick icon={Plus} label={`New on ${label}`} box={22} size={14} color={t.colors.dim} onPress={add} />}
      </View>,
      )}
      {spaces.length === 0 && <Text style={[s.empty, { paddingVertical: 4 }]}>{m.connected ? "No spaces here yet." : "Its spaces come back when it is online."}</Text>}
      {/* press a space and drag it to move it among this machine's spaces */}
      <ReorderList
        press
        ids={spaces.map((x) => x.id)}
        background={t.colors.chrome}
        onMove={move}
        onDragging={onDragging}
        renderRow={(_, i, rowGrip) => {
          const sp = spaces[i];
          return sp ? <SpaceRow space={sp} index={i} count={spaces.length} host={host} picked={shownSpace === sp.id} grip={rowGrip} /> : null;
        }}
      />
    </View>
  );
}

function SpaceRow({ space: sp, index, count, host, picked, grip }: { space: Space; index: number; count: number; host: HostView; picked: boolean; /** the whole row is what it is dragged by */ grip: Grip }) {
  const s = useStyles();
  const t = useTheme();
  const nav = useNav();
  const { session, world } = host;
  const profileId = host.profile.id;
  const tail = gitTail(sp.name, sp.git);
  const statuses = sp.tabs.flatMap((x) => (x.status ? [x.status] : [])).sort((a, b) => RANK[b] - RANK[a]);
  // like the desktop app: a space opens on the tab looked at last, its tabs go on top
  const openIt = () => {
    if (justDragged()) return;
    const address = paneOfSpace(world, profileId, sp.id);
    if (address) nav.pane(profileId, address);
    else nav.space(profileId, sp.id);
  };
  const menu = () =>
    sheet({
      title: sp.name,
      actions: [
        { label: "Overview of its tabs", icon: LayoutGrid, onPress: () => nav.space(profileId, sp.id) },
        {
          label: "Rename",
          icon: Pencil,
          onPress: async () => {
            const name = await prompt({ title: "Rename space", value: sp.name, confirm: "Rename" });
            if (name && name !== sp.name) attempt("Rename", () => session.do({ command: "space.rename", args: { id: sp.id, name } }));
          },
        },
        { label: "New agent here", icon: Bot, onPress: () => nav.newAgent(profileId, { machine: sp.machine, space: sp.id }) },
        { label: "New tab", icon: Plus, onPress: () => attempt("New tab", () => session.do({ command: "tab.new", args: { space: sp.id } })) },
        { label: "Move up", icon: ArrowUp, disabled: index === 0, onPress: () => attempt("Move", () => session.do({ command: "space.move", args: { id: sp.id, to: index - 1 } })) },
        { label: "Move down", icon: ArrowDown, disabled: index === count - 1, onPress: () => attempt("Move", () => session.do({ command: "space.move", args: { id: sp.id, to: index + 1 } })) },
      ],
    });
  return grip(
    <Click style={[s.row, picked && s.picked]} onPress={openIt} onLongPress={() => !justDragged() && menu()} accessibilityRole="button">
      {(hovered) => (
        <>
          <SpaceAvatar name={sp.name} color={sp.color} size={18} />
          <Text style={[s.name, picked && { fontFamily: font.semibold }]} numberOfLines={1}>{sp.name}</Text>
          {tail ? (
            <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 3 }}>
              <GitBranch size={10} color={t.colors.dim} />
              <Text style={s.git} numberOfLines={1}>{tail}</Text>
            </View>
          ) : (
            <View style={{ flex: 1 }} />
          )}
          {statuses.slice(0, 3).map((st, i) => (
            <StatusDot key={i} status={st} size={6} />
          ))}
          {hovered ? <IconClick icon={Ellipsis} label={`More for ${sp.name}`} box={20} size={14} onPress={menu} /> : <Text style={[s.count, { minWidth: 20, textAlign: "right" }]}>{sp.tabs.length}</Text>}
        </>
      )}
    </Click>,
  );
}

function AgentRow({ agent: a, now, host, hostChip, picked }: { agent: Agent; now: number; host: HostView; hostChip: boolean; picked: boolean }) {
  const s = useStyles();
  const t = useTheme();
  const nav = useNav();
  const { session, profile } = host;
  // what a blocked agent is asking, from its chat feed
  const feed = useMemo(() => (a.status === "blocked" ? session.chat(a.address) : null), [a.status, a.address, session]);
  const ask = useSyncExternalStore(
    useCallback((fn: () => void) => feed?.subscribe(fn) ?? (() => {}), [feed]),
    () => feed?.prompt?.question.split("\n")[0] ?? null,
    () => null,
  );
  const fresh = a.status === "done" && !a.read;
  const quiet = a.status === "idle" || (a.status === "done" && a.read);
  const menu = () =>
    sheet({
      title: `${a.spaceName} · ${a.detail}`,
      actions: [
        { label: "Open the terminal", icon: SquareTerminal, onPress: () => nav.pane(profile.id, a.address, "terminal") },
        { label: "Files in its folder", icon: FolderOpen, onPress: () => nav.files(profile.id, a.address) },
      ],
    });
  return (
    <Click style={[s.agent, picked && s.picked]} onPress={() => nav.pane(profile.id, a.address)} onLongPress={menu} accessibilityRole="button">
      {(hovered) => (
        <>
          <View style={{ height: 17, justifyContent: "center" }}>
            <ProgramIcon program={a.program} size={15} />
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <View style={s.agentLine}>
              {fresh && <View style={s.unread} />}
              <Text style={[s.name, quiet && { color: t.colors.muted }]} numberOfLines={1}>{a.spaceName}</Text>
              {hostChip && <Text style={s.tag} numberOfLines={1}>{profile.name}</Text>}
              {!!a.machine && <Text style={[s.count, { flexShrink: 1 }]} numberOfLines={1}>{a.machine}</Text>}
              <View style={{ flex: 1 }} />
              {hovered ? <IconClick icon={Ellipsis} label="More" box={17} size={14} onPress={menu} /> : a.since > 0 && <Text style={s.count}>{duration(now - a.since)}</Text>}
            </View>
            <View style={[s.agentLine, { marginTop: 1 }]}>
              {a.status === "blocked" ? <Text style={s.ask} numberOfLines={1}>{ask ?? "Waiting for your answer"}</Text> : <Text style={[s.detail, quiet && { color: t.colors.dim }]} numberOfLines={1}>{a.detail}</Text>}
              {a.status === "blocked" ? <StatusDot status="blocked" size={7} /> : <StatusMark status={a.status} size={12} />}
            </View>
          </View>
        </>
      )}
    </Click>
  );
}
