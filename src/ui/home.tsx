// Home: herdr-web's sidebar, made for a phone. Spaces grouped by machine, then Agents by priority (Needs you,
// Working, Done, Idle). A banner says what the connection is doing. With several hosts connected ("Keep
// connected") their machines, spaces and agents show together, each with a small host chip.
// On a wide window the same thing is the sidebar on the left (src/app/_layout.tsx).
import { router } from "expo-router";
import { ArrowDown, ArrowUp, Bot, ChevronDown, ChevronRight, ChevronsUpDown, Download, FolderOpen, GitBranch, GripVertical, LayoutGrid, MailWarning, Pencil, Plus, Search, Settings, SquareTerminal, Trash2 } from "lucide-react-native";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { RefreshControl, StyleSheet, Text, View } from "react-native";
import ReanimatedSwipeable, { type SwipeableMethods } from "react-native-gesture-handler/ReanimatedSwipeable";
import Animated, { Extrapolation, FadeIn, FadeInDown, FadeOut, LinearTransition, interpolate, useAnimatedRef, useAnimatedScrollHandler, useAnimatedStyle, useSharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { Agent, HerdrSession, Machine, MachineLoad, SessionState, Space, Status, World } from "../core/contract";
import { ProgramTile, SpaceAvatar, Spinner, STATUS_LABEL, StatusDot, StatusMark, statusColor } from "./bits";
import { duration, gitTail, useNow } from "./format";
import * as haptics from "./haptics";
import { Button, Center, IconButton, Screen, Tap } from "./kit";
import { Logo } from "./logo";
import { machineLabel, moveMachine, orderedMachines, renameInOrder } from "./machines";
import { attempt, confirm, prompt, sheet } from "./overlay";
import { useNav, useShown } from "./nav";
import { setPrefs, usePrefs } from "./prefs";
import { DEMO_PROFILE } from "./profiles";
import { ReorderList, type ReorderScroll } from "./reorder";
import { useHosts, useSessionControl, type HostView } from "./session-context";
import { GUTTER, alpha, font, radius, themed, useTheme } from "./theme";
import { openUpdate, skipUpdate, useUpdate } from "./update";
import { realSessionsWired } from "./wiring";

/** height of a space row (the reorder list needs one fixed height) */
const SPACE_ROW = 58;
const RANK: Record<Status, number> = { blocked: 3, working: 2, done: 1, idle: 0 };
const SECTIONS: Status[] = ["blocked", "working", "done", "idle"];

const useStyles = themed((t) => ({
  bar: { position: "absolute", top: 0, left: 0, right: 0, zIndex: 10, backgroundColor: t.colors.chrome },
  barRow: { height: 48, flexDirection: "row", alignItems: "center", paddingLeft: GUTTER, paddingRight: 6 },
  barBorder: { position: "absolute", left: 0, right: 0, bottom: 0, height: StyleSheet.hairlineWidth, backgroundColor: t.colors.border },
  host: { flexDirection: "row", alignItems: "center", gap: 9, height: 40, paddingRight: 8 },
  hostName: { color: t.colors.foreground, fontFamily: font.semibold, fontSize: 16 },
  large: { color: t.colors.foreground, fontFamily: font.bold, fontSize: 34, letterSpacing: -0.9, paddingHorizontal: GUTTER + 4 },
  sub: { color: t.colors.dim, fontFamily: font.regular, fontSize: 14, paddingHorizontal: GUTTER + 4, marginTop: 3 },
  banner: { marginHorizontal: GUTTER, marginTop: 14, borderRadius: radius.md, paddingHorizontal: 14, paddingVertical: 12, flexDirection: "row", alignItems: "center", gap: 12, borderWidth: StyleSheet.hairlineWidth },
  bannerTitle: { fontFamily: font.semibold, fontSize: 14.5 },
  bannerText: { color: t.colors.muted, fontFamily: font.regular, fontSize: 13, marginTop: 2, lineHeight: 18 },
  group: { flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: GUTTER + 4, paddingTop: 22, paddingBottom: 9 },
  groupLabel: { fontFamily: font.semibold, fontSize: 13.5 },
  groupCount: { color: t.colors.dim, fontFamily: font.medium, fontSize: 13.5 },
  card: { marginHorizontal: GUTTER, backgroundColor: t.colors.background, borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border, overflow: "hidden" },
  agent: { flexDirection: "row", alignItems: "flex-start", gap: 12, paddingLeft: 12, paddingRight: 14, paddingVertical: 11, backgroundColor: t.colors.background },
  agentTop: { flexDirection: "row", alignItems: "center", gap: 7 },
  agentName: { color: t.colors.foreground, fontFamily: font.semibold, fontSize: 16, flexShrink: 1 },
  hostTag: { color: t.colors.accent, fontFamily: font.semibold, fontSize: 11, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 5, backgroundColor: alpha(t.colors.accent, 0.13), overflow: "hidden", maxWidth: 110 },
  subRow: { flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: GUTTER + 4, marginTop: 3 },
  // opaque: the swipe action sits behind an agent row
  picked: { backgroundColor: t.colors.raised },
  machineTag: { color: t.colors.dim, fontFamily: font.medium, fontSize: 11, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 5, backgroundColor: t.colors.hover, overflow: "hidden" },
  agentBottom: { flexDirection: "row", alignItems: "center", gap: 10, marginTop: 3 },
  agentDetail: { flex: 1, color: t.colors.muted, fontFamily: font.regular, fontSize: 14.5 },
  askRow: { flexDirection: "row", alignItems: "center", gap: 10, marginTop: 7 },
  ask: { flex: 1, color: t.colors.blocked, fontFamily: font.medium, fontSize: 13.5, lineHeight: 18 },
  age: { color: t.colors.dim, fontFamily: font.regular, fontSize: 12.5, fontVariant: ["tabular-nums"] },
  unread: { width: 8, height: 8, borderRadius: 4, backgroundColor: t.colors.done },
  sep: { height: StyleSheet.hairlineWidth, backgroundColor: t.colors.border, marginLeft: 62 },
  swipe: { width: 92, alignItems: "center", justifyContent: "center", gap: 4 },
  swipeText: { fontFamily: font.semibold, fontSize: 12 },
  fold: { flexDirection: "row", alignItems: "center", gap: 10, paddingLeft: GUTTER + 4, paddingRight: GUTTER + 2, marginTop: 30, minHeight: 44 },
  foldTitle: { color: t.colors.foreground, fontFamily: font.bold, fontSize: 22, letterSpacing: -0.4 },
  foldCount: { color: t.colors.dim, fontFamily: font.medium, fontSize: 15 },
  foldPill: { height: 22, paddingHorizontal: 8, borderRadius: 7, alignItems: "center", justifyContent: "center" },
  foldPillText: { fontFamily: font.semibold, fontSize: 11.5 },
  heading: { color: t.colors.foreground, fontFamily: font.bold, fontSize: 22, letterSpacing: -0.4, paddingHorizontal: GUTTER + 4, marginTop: 34 },
  machine: { flexDirection: "row", alignItems: "center", gap: 8, paddingLeft: GUTTER + 4, paddingRight: 8, paddingTop: 16, paddingBottom: 5, minHeight: 50 },
  machineName: { color: t.colors.muted, fontFamily: font.semibold, fontSize: 13.5 },
  load: { color: t.colors.dim, fontFamily: font.mono, fontSize: 11 },
  space: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 12, height: SPACE_ROW },
  spacesHead: { flexDirection: "row", alignItems: "flex-end", marginTop: 26, paddingRight: GUTTER + 2 },
  reorderBtn: { height: 30, justifyContent: "center", paddingHorizontal: 4 },
  reorderText: { color: t.colors.muted, fontFamily: font.medium, fontSize: 14.5 },
  spaceName: { color: t.colors.foreground, fontFamily: font.semibold, fontSize: 16 },
  spaceGit: { color: t.colors.dim, fontFamily: font.regular, fontSize: 13, flexShrink: 1 },
  tabsCount: { color: t.colors.dim, fontFamily: font.regular, fontSize: 13 },
  emptySpaces: { color: t.colors.dim, fontFamily: font.regular, fontSize: 13.5, paddingHorizontal: 14, paddingVertical: 16 },
  empty: { color: t.colors.dim, fontFamily: font.regular, fontSize: 14.5, lineHeight: 21, paddingHorizontal: GUTTER + 4, marginTop: 18 },
}));

const hasContent = (w: World) => w.machines.length > 0 || w.agents.length > 0 || w.spaces.length > 0;
/** painted from the last snapshot while the host connects: shown as is, marked "Updating…" */
const updating = (h: HostView) => h.state.kind === "connecting" && hasContent(h.world);
const lost = (state: SessionState) => state.kind === "failed" || state.kind === "closed";

/** `sidebar`: the left column of a wide window (the pane or space picked shows on the right, and is marked here). */
export function HomeBody({ sidebar = false }: { sidebar?: boolean }) {
  const s = useStyles();
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const hosts = useHosts();
  const { profile, reconnect } = useSessionControl();
  const { machineOrder, agentsCollapsed } = usePrefs();
  const nav = useNav();
  const shown = useShown();
  const update = useUpdate();
  const now = useNow();
  const [refreshing, setRefreshing] = useState(false);
  const multi = hosts.length > 1;

  const scrollRef = useAnimatedRef<Animated.ScrollView>();
  // "Reorder": the spaces get drag handles; the page does not scroll while one is being dragged
  const [reordering, setReordering] = useState(false);
  const [dragging, setDragging] = useState(false);
  const y = useSharedValue(0);
  const onScroll = useAnimatedScrollHandler((e) => {
    y.value = e.contentOffset.y;
  });
  const smallTitle = useAnimatedStyle(() => ({ opacity: interpolate(y.value, [34, 58], [0, 1], Extrapolation.CLAMP) }));
  const border = useAnimatedStyle(() => ({ opacity: interpolate(y.value, [10, 40], [0, 1], Extrapolation.CLAMP) }));
  const largeTitle = useAnimatedStyle(() => ({
    opacity: interpolate(y.value, [20, 52], [1, 0], Extrapolation.CLAMP),
    transform: [{ scale: interpolate(y.value, [-120, 0], [1.12, 1], Extrapolation.CLAMP) }],
  }));

  const sorted = useMemo(() => hosts.flatMap((host) => host.world.agents.map((agent) => ({ agent, host }))).sort((a, b) => RANK[b.agent.status] - RANK[a.agent.status] || b.agent.since - a.agent.since), [hosts]);
  const blocks = useMemo(() => hosts.flatMap((host) => orderedMachines(host.world, machineOrder[host.profile.id]).map((machine, _, all) => ({ host, machine, remoteCount: all.filter((x) => x.name).length }))), [hosts, machineOrder]);
  const needs = sorted.filter((x) => x.agent.status === "blocked").length;
  const working = sorted.filter((x) => x.agent.status === "working").length;
  const spaceCount = hosts.reduce((n, h) => n + h.world.spaces.length, 0);
  const anyConnected = hosts.some((h) => h.state.kind === "connected");
  const anyLive = hosts.some((h) => h.world.connected);
  const stale = hosts.some(updating);
  const title = multi ? `${hosts.length} hosts` : profile?.name ?? "Sac Herd";

  // pull to refresh: read every world again now; only a host that gave up (failed, closed) is dialled again
  const refresh = useCallback(async () => {
    setRefreshing(true);
    haptics.bump();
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

  const summary =
    !anyConnected && !stale
      ? "Not connected"
      : !sorted.length
        ? `${spaceCount} spaces on ${blocks.length} machines`
        : [needs ? `${needs} ${needs === 1 ? "needs" : "need"} you` : "", working ? `${working} working` : "", !needs && !working ? `${sorted.length} agents, all quiet` : ""].filter(Boolean).join(" · ");

  const barHeight = insets.top + 48;
  const newAgent = () => profile && nav.newAgent(profile.id);

  return (
    <Screen>
      <View style={[s.bar, { paddingTop: insets.top }]}>
        <Center>
          <View style={s.barRow}>
            <Tap style={s.host} onPress={() => switchHost()} accessibilityLabel="Switch host">
              <Logo size={28} />
              <Animated.Text style={[s.hostName, smallTitle]} numberOfLines={1}>{title}</Animated.Text>
            </Tap>
            <View style={{ flex: 1 }} />
            <IconButton icon={Search} label="Search all agents" onPress={() => router.push("/search")} disabled={!anyLive} />
            <IconButton icon={Plus} label="New agent" onPress={newAgent} disabled={!anyLive} />
            <IconButton icon={Settings} label="Settings" onPress={() => router.push("/settings")} />
          </View>
        </Center>
        <Animated.View style={[s.barBorder, border]} />
      </View>

      <Animated.ScrollView
        ref={scrollRef}
        scrollEnabled={!dragging}
        onScroll={onScroll}
        scrollEventThrottle={16}
        contentContainerStyle={{ paddingTop: barHeight + 6, paddingBottom: insets.bottom + 40 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={t.colors.muted} colors={[t.colors.accent]} progressBackgroundColor={t.colors.raised} progressViewOffset={barHeight} />}
        showsVerticalScrollIndicator={false}
      >
        <Center>
          <Animated.View style={[{ transformOrigin: "left center" }, largeTitle]}>
            <Tap onPress={() => switchHost()} scale={0.98} style={{ flexDirection: "row", alignItems: "center" }}>
              <Text style={[s.large, sidebar && { fontSize: 30 }]} numberOfLines={1}>{title}</Text>
              <ChevronsUpDown size={18} color={t.colors.dim} style={{ marginLeft: -12, marginTop: 6 }} />
            </Tap>
            <View style={s.subRow}>
              {stale && <Spinner size={12} color={t.colors.dim} />}
              <Text style={[s.sub, { paddingHorizontal: 0, marginTop: 0, flexShrink: 1 }]} numberOfLines={1}>{stale ? "Updating… · " : ""}{summary}</Text>
            </View>
          </Animated.View>

          {hosts.map((h) => (updating(h) ? null : <ConnectionBanner key={h.profile.id} state={h.state} world={h.world} name={h.profile.name || "the host"} onRetry={refresh} />))}
          {update && (
            <Animated.View entering={FadeInDown.duration(240)} exiting={FadeOut.duration(200)} style={[s.banner, { backgroundColor: alpha(t.colors.accent, 0.08), borderColor: alpha(t.colors.accent, 0.3) }]}>
              <Download size={18} color={t.colors.accent} />
              <View style={{ flex: 1 }}>
                <Text style={[s.bannerTitle, { color: t.colors.accent }]}>Update available</Text>
                <Text style={s.bannerText}>Sac Herd {update.version} is out.</Text>
              </View>
              <Button label="Later" kind="plain" small onPress={() => skipUpdate(update.version)} style={{ paddingHorizontal: 8 }} />
              <Button label="Get it" kind="ghost" small onPress={() => openUpdate(update.url)} />
            </Animated.View>
          )}
          {!realSessionsWired() && profile && profile.id !== DEMO_PROFILE.id && (
            <Animated.View entering={FadeInDown.duration(240)} style={[s.banner, { backgroundColor: alpha(t.colors.accent, 0.08), borderColor: alpha(t.colors.accent, 0.25) }]}>
              <View style={{ flex: 1 }}>
                <Text style={[s.bannerTitle, { color: t.colors.accent }]}>Demo data</Text>
                <Text style={s.bannerText}>This build does not connect to hosts yet. Your profile is saved; what you see is the demo.</Text>
              </View>
            </Animated.View>
          )}

          <Animated.View layout={LinearTransition.duration(220)}>
            <View style={s.spacesHead}>
              <Text style={[s.heading, { marginTop: 0, flex: 1 }]}>Spaces</Text>
              {(reordering || spaceCount > 1) && (
                <Tap style={s.reorderBtn} onPress={() => (haptics.select(), setReordering((r) => !r))} hitSlop={8} accessibilityRole="button">
                  <Text style={[s.reorderText, reordering && { color: t.colors.accent, fontFamily: font.semibold }]}>{reordering ? "Done" : "Reorder"}</Text>
                </Tap>
              )}
            </View>
            {blocks.map(({ host, machine, remoteCount }) => (
              <MachineBlock key={`${host.profile.id}\n${machine.name ?? ""}`} machine={machine} host={host} hostChip={multi} shownSpace={shown.profile === host.profile.id || !shown.profile ? shown.space : undefined} remoteCount={remoteCount} reordering={reordering} onReorder={() => setReordering(true)} onDragging={setDragging} scroll={{ ref: scrollRef, offset: y }} />
            ))}
            {anyConnected && blocks.length === 0 && <Text style={s.empty}>No machines yet. Add one in Settings.</Text>}
          </Animated.View>

          {(sorted.length > 0 || anyLive) && (
            <Animated.View layout={LinearTransition.duration(220)}>
              {/* tap the header to fold the agents away and see only the spaces (remembered on this phone) */}
              <Tap style={s.fold} scale={0.99} onPress={() => (haptics.select(), setPrefs({ agentsCollapsed: !agentsCollapsed }))} accessibilityRole="button" accessibilityLabel={agentsCollapsed ? "Show agents" : "Hide agents"}>
                <Text style={s.foldTitle}>Agents</Text>
                {agentsCollapsed && needs > 0 && (
                  <View style={[s.foldPill, { backgroundColor: alpha(t.colors.blocked, 0.15) }]}>
                    <Text style={[s.foldPillText, { color: t.colors.blocked }]}>{needs === 1 ? "1 needs you" : `${needs} need you`}</Text>
                  </View>
                )}
                {agentsCollapsed && working > 0 && <Spinner size={14} />}
                {agentsCollapsed && <Text style={s.foldCount}>{sorted.length}</Text>}
                <View style={{ flex: 1 }} />
                <ChevronDown size={20} color={t.colors.dim} style={{ transform: [{ rotate: agentsCollapsed ? "-90deg" : "0deg" }] }} />
              </Tap>
              {!agentsCollapsed && (
                <Animated.View entering={FadeIn.duration(180)}>
                  {SECTIONS.map((status) => {
                    const members = sorted.filter((x) => x.agent.status === status);
                    if (!members.length) return null;
                    return (
                      <Animated.View key={status} layout={LinearTransition.duration(220)}>
                        <View style={[s.group, { paddingTop: 12 }]}>
                          <Text style={[s.groupLabel, { color: status === "idle" ? t.colors.dim : statusColor(t, status) }]}>{STATUS_LABEL[status]}</Text>
                          <Text style={s.groupCount}>{members.length}</Text>
                        </View>
                        <View style={[s.card, status === "blocked" && { borderColor: alpha(t.colors.blocked, 0.45) }]}>
                          {members.map(({ agent, host }, i) => (
                            <Animated.View key={`${host.profile.id}\n${agent.address}`} entering={FadeIn.duration(200)} exiting={FadeOut.duration(120)} layout={LinearTransition.duration(220)}>
                              {i > 0 && <View style={s.sep} />}
                              <AgentRow agent={agent} now={now} host={host} hostChip={multi} picked={shown.address === agent.address && (!shown.profile || shown.profile === host.profile.id)} />
                            </Animated.View>
                          ))}
                        </View>
                      </Animated.View>
                    );
                  })}
                  {anyLive && sorted.length === 0 && (
                    <>
                      <Text style={s.empty}>No agent status yet. Agents show up here when they report what they are doing.</Text>
                      <Button label="New agent" icon={Bot} kind="ghost" onPress={newAgent} style={{ marginHorizontal: GUTTER, marginTop: 14, height: 48 }} />
                    </>
                  )}
                </Animated.View>
              )}
            </Animated.View>
          )}
        </Center>
      </Animated.ScrollView>
    </Screen>
  );
}

/** Tap the host name: switch to another saved host, the demo, or add one. */
function switchHost() {
  router.push("/hosts");
}

function ConnectionBanner({ state, world, name, onRetry }: { state: SessionState; world: World; name: string; onRetry: () => void }) {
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
    <Animated.View entering={FadeInDown.duration(240)} exiting={FadeOut.duration(200)} style={[s.banner, { backgroundColor: alpha(tone, 0.1), borderColor: alpha(tone, 0.35) }]}>
      {retry ? <View style={{ width: 9, height: 9, borderRadius: 5, backgroundColor: tone }} /> : <Spinner size={16} color={tone} />}
      <View style={{ flex: 1 }}>
        <Text style={[s.bannerTitle, { color: tone }]}>{title}</Text>
        {!!text && <Text style={s.bannerText}>{text}</Text>}
      </View>
      {retry && <Button label="Retry" kind="ghost" small onPress={onRetry} />}
    </Animated.View>
  );
}

function AgentRow({ agent: a, now, host, hostChip, picked }: { agent: Agent; now: number; host: HostView; /** several hosts are shown: say which one */ hostChip: boolean; /** the one the right side shows (wide window) */ picked: boolean }) {
  const s = useStyles();
  const t = useTheme();
  const nav = useNav();
  const { session, profile } = host;
  const swipe = useRef<SwipeableMethods>(null);
  // what a blocked agent is asking, from its chat feed
  const feed = useMemo(() => (a.status === "blocked" ? session.chat(a.address) : null), [a.status, a.address, session]);
  const ask = useSyncExternalStore(
    useCallback((fn: () => void) => feed?.subscribe(fn) ?? (() => {}), [feed]),
    () => feed?.prompt?.question.split("\n")[0] ?? null,
    () => null,
  );

  const openIt = (view?: "terminal") => nav.pane(profile.id, a.address, view);
  const unread = () => attempt("Mark unread", () => session.do({ command: "agent.unread", args: { terminal: a.address } }));
  const fresh = a.status === "done" && !a.read;
  const quiet = a.status === "idle" || (a.status === "done" && a.read);

  const menu = () =>
    sheet({
      title: `${a.spaceName} · ${a.detail}`,
      actions: [
        { label: "Open the terminal", icon: SquareTerminal, onPress: () => openIt("terminal") },
        { label: "Files in its folder", icon: FolderOpen, onPress: () => nav.files(profile.id, a.address) },
        ...(a.status === "done" && a.read ? [{ label: "Mark as unread", icon: MailWarning, onPress: unread }] : []),
      ],
    });

  return (
    <ReanimatedSwipeable
      ref={swipe}
      enabled={a.status === "done" && a.read}
      friction={1.8}
      rightThreshold={46}
      overshootRight={false}
      renderRightActions={() => (
        <Tap
          style={[s.swipe, { backgroundColor: t.colors.done }]}
          onPress={() => {
            swipe.current?.close();
            unread();
          }}
        >
          <MailWarning size={20} color={t.colors.accent_foreground} />
          <Text style={[s.swipeText, { color: t.colors.accent_foreground }]}>Unread</Text>
        </Tap>
      )}
    >
      <Tap style={[s.agent, picked && s.picked]} scale={0.985} onPress={() => openIt()} onLongPress={menu}>
        <ProgramTile program={a.program} size={38} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <View style={s.agentTop}>
            {fresh && <View style={s.unread} />}
            <Text style={[s.agentName, quiet && { color: t.colors.muted, fontFamily: font.medium }]} numberOfLines={1}>{a.spaceName}</Text>
            {hostChip && <Text style={s.hostTag} numberOfLines={1}>{profile.name}</Text>}
            {!!a.machine && <Text style={s.machineTag} numberOfLines={1}>{a.machine}</Text>}
            <View style={{ flex: 1 }} />
            {a.since > 0 && <Text style={s.age}>{duration(now - a.since)}</Text>}
          </View>
          <View style={s.agentBottom}>
            <Text style={[s.agentDetail, quiet && { color: t.colors.dim }]} numberOfLines={1}>{a.detail}</Text>
            {a.status !== "blocked" && <StatusMark status={a.status} />}
          </View>
          {a.status === "blocked" && (
            <View style={s.askRow}>
              <Text style={s.ask} numberOfLines={2}>{ask ?? "Waiting for your answer"}</Text>
              <StatusMark status="blocked" />
            </View>
          )}
        </View>
      </Tap>
    </ReanimatedSwipeable>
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

function MachineBlock({ machine: m, host, hostChip, shownSpace, remoteCount, reordering, onReorder, onDragging, scroll }: { machine: Machine; host: HostView; hostChip: boolean; /** the space the right side shows (wide window) */ shownSpace?: string; remoteCount: number; reordering: boolean; onReorder: () => void; onDragging: (on: boolean) => void; scroll: ReorderScroll }) {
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
    // the world should agree within a refresh or two; if it never does, stop pretending
    else setTimeout(() => setPending((p) => (p === ids ? null : p)), 8000);
  };
  const label = machineLabel(m);
  const hot = (v: number) => (v >= 90 ? t.colors.blocked : v >= 75 ? t.colors.working : t.colors.dim);

  const newSpace = () => void attempt("New space", () => session.do({ command: "space.new", args: { machine: m.name } }));
  // the + : an agent (a folder, a program, a first prompt) or an empty space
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
              ...(remoteCount > 1
                ? [
                    { label: "Move up", icon: ArrowUp, onPress: () => moveMachine(profileId, world, m.name!, -1) },
                    { label: "Move down", icon: ArrowDown, onPress: () => moveMachine(profileId, world, m.name!, 1) },
                  ]
                : []),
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
      <Tap style={s.machine} scale={0.99} onPress={menu} onLongPress={menu} haptic={false}>
        <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: m.connected ? t.colors.ansi2 : t.colors.idle }} />
        <Text style={s.machineName} numberOfLines={1}>{label}</Text>
        {hostChip && <Text style={s.hostTag} numberOfLines={1}>{host.profile.name}</Text>}
        {!m.connected && <Text style={s.load}>offline</Text>}
        {load && (
          <Text style={s.load} numberOfLines={1}>
            <Text style={{ color: hot(load.cpu) }}>cpu {load.cpu}%</Text>{"  "}
            <Text style={{ color: hot(load.mem) }}>mem {load.mem}%</Text>{"  "}
            <Text style={{ color: hot(load.disk) }}>disk {load.disk}%</Text>
          </Text>
        )}
        <View style={{ flex: 1 }} />
        {m.connected && <IconButton icon={Plus} size={19} label={`New on ${label}`} onPress={add} style={{ width: 34, height: 34 }} />}
      </Tap>
      <View style={s.card}>
        {spaces.length === 0 && <Text style={s.emptySpaces}>{m.connected ? "No spaces here yet." : "Its spaces come back when it is online."}</Text>}
        {reordering && spaces.length > 1 ? (
          <ReorderList
            ids={spaces.map((x) => x.id)}
            rowHeight={SPACE_ROW}
            onMove={move}
            onDragging={onDragging}
            scroll={scroll}
            renderRow={(id, i) => {
              const sp = spaces[i];
              return sp ? <SpaceRow space={sp} index={i} count={spaces.length} session={session} profileId={profileId} onReorder={onReorder} editing /> : null;
            }}
          />
        ) : (
          spaces.map((sp, i) => (
            <Animated.View key={sp.id} layout={LinearTransition.duration(220)}>
              {i > 0 && <View style={[s.sep, { marginLeft: 54 }]} />}
              <SpaceRow space={sp} index={i} count={spaces.length} session={session} profileId={profileId} picked={shownSpace === sp.id} onReorder={onReorder} />
            </Animated.View>
          ))
        )}
      </View>
    </View>
  );
}

function SpaceRow({ space: sp, index, count, session, profileId, picked, onReorder, editing }: { space: Space; index: number; count: number; session: HerdrSession; profileId: string; picked?: boolean; onReorder: () => void; /** reorder mode: no chevron, no menu, the drag handle sits on the right */ editing?: boolean }) {
  const s = useStyles();
  const t = useTheme();
  const tail = gitTail(sp.name, sp.git);
  const statuses = sp.tabs.flatMap((x) => (x.status ? [x.status] : [])).sort((a, b) => RANK[b] - RANK[a]);
  const nav = useNav();
  const openIt = () => nav.space(profileId, sp.id);
  const menu = () =>
    sheet({
      title: sp.name,
      actions: [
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
        ...(count > 1 ? [{ label: "Reorder spaces", icon: GripVertical, hint: "drag", onPress: onReorder }] : []),
        { label: "Move up", icon: ArrowUp, disabled: index === 0, onPress: () => attempt("Move", () => session.do({ command: "space.move", args: { id: sp.id, to: index - 1 } })) },
        { label: "Move down", icon: ArrowDown, disabled: index === count - 1, onPress: () => attempt("Move", () => session.do({ command: "space.move", args: { id: sp.id, to: index + 1 } })) },
      ],
    });
  return (
    <Tap style={[s.space, editing && { paddingRight: 0 }, picked && s.picked]} scale={0.985} onPress={editing ? undefined : openIt} onLongPress={editing ? undefined : menu} haptic={!editing}>
      <SpaceAvatar name={sp.name} color={sp.color} size={30} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={s.spaceName} numberOfLines={1}>{sp.name}</Text>
        {!!tail && (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4, marginTop: 2 }}>
            <GitBranch size={12} color={t.colors.dim} />
            <Text style={s.spaceGit} numberOfLines={1}>{tail}</Text>
          </View>
        )}
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
        {statuses.slice(0, 3).map((st, i) => (
          <StatusDot key={i} status={st} size={7} />
        ))}
      </View>
      <Text style={s.tabsCount}>{sp.tabs.length} {sp.tabs.length === 1 ? "tab" : "tabs"}</Text>
      {!editing && <ChevronRight size={17} color={t.colors.dim} />}
    </Tap>
  );
}

