// One pane: an agent (or any terminal). Chat | Terminal, switched with the control under the header.
// Desktop layout (Mac): the tabs are on top already, so the header is one dense row (title, the tab's other
// panes, Chat | Terminal, the menu) with no back button.
import { router, useFocusEffect, useIsFocused, useLocalSearchParams } from "expo-router";
import { Ellipsis, FolderOpen, History, Search, TextSearch, MessagesSquare, Pencil, SquareTerminal, X } from "lucide-react-native";
import { useCallback, useEffect, useState } from "react";
import type { HerdrSession, World } from "../core/contract";
import { AppState, StyleSheet, Text, View } from "react-native";
import { ProgramIcon, ProgramTile, STATUS_LABEL, StatusDot, statusColor } from "../ui/bits";
import { ChatView } from "../ui/chat/ChatView";
import { openResume } from "../ui/chat/commands";
import { useChatKey } from "../ui/chat/context";
import { Click, IconClick } from "../ui/desktop/click";
import { leaves, usePreloadPanes } from "../ui/desktop/state";
import { setSearching } from "../ui/chat/store";
import { useTerminalInserts } from "../ui/drafts";
import { Button, Center, Header, IconButton, Screen, Segmented } from "../ui/kit";
import { setLooking } from "../ui/looking";
import { useNav } from "../ui/nav";
import { attempt, confirm, prompt, sheet } from "../ui/overlay";
import { isDesktop } from "../ui/platform";
import { prefs, rememberPaneView } from "../ui/prefs";
import { useSession, useSessionControl, useWorld } from "../ui/session-context";
import { TerminalSlot, openTerminalMenu } from "../ui/terminal-slot";
import { font, themed, useTheme } from "../ui/theme";

type ViewKind = "chat" | "terminal";

/** The app is in the foreground (not in the background; iOS "inactive" = still on screen, e.g. Control Center). */
function useForeground(): boolean {
  const [on, setOn] = useState(AppState.currentState !== "background");
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => setOn(state !== "background"));
    return () => sub.remove();
  }, []);
  return on;
}

const useStyles = themed((t) => ({
  title: { color: t.colors.foreground, fontFamily: font.semibold, fontSize: 16.5, flexShrink: 1 },
  subRow: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 2 },
  sub: { fontFamily: font.medium, fontSize: 12.5 },
  subDim: { color: t.colors.dim, fontFamily: font.regular, fontSize: 12.5, flexShrink: 1 },
  segWrap: { paddingHorizontal: 16, paddingTop: 2, paddingBottom: 10, backgroundColor: t.colors.chrome, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.colors.border },
  gone: { flex: 1, alignItems: "center", justifyContent: "center", gap: 12, padding: 32 },
  goneText: { color: t.colors.muted, fontFamily: font.regular, fontSize: 15.5, textAlign: "center" },
  deskBar: { height: 44, flexDirection: "row", alignItems: "center", gap: 8, paddingLeft: 14, paddingRight: 8, backgroundColor: t.colors.chrome, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.colors.border },
  deskTitle: { color: t.colors.foreground, fontFamily: font.semibold, fontSize: t.z(13.5), flexShrink: 1 },
  deskSub: { color: t.colors.dim, fontFamily: font.regular, fontSize: t.z(12), flexShrink: 2 },
  paneChip: { height: 26, flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 8, borderRadius: 6, maxWidth: 130 },
  paneChipText: { color: t.colors.muted, fontFamily: font.medium, fontSize: t.z(12), flexShrink: 1 },
}));

export default function PaneScreen() {
  const s = useStyles();
  const t = useTheme();
  const session = useSession();
  const { profile } = useSessionControl();
  const nav = useNav();
  const world = useWorld();
  const params = useLocalSearchParams<{ address: string; view?: ViewKind }>();
  const address = params.address ?? "";
  const pane = world.panes.find((p) => p.id === address);
  const agent = world.agents.find((a) => a.address === address);
  const space = world.spaces.find((sp) => sp.tabs.some((tb) => tb.id === (agent?.tab ?? pane?.tab)));
  const tab = space?.tabs.find((tb) => tb.id === (agent?.tab ?? pane?.tab));
  const program = agent?.program ?? pane?.program;
  const focused = useIsFocused();
  const foreground = useForeground();
  // drafts and in-chat search are kept per host + address
  const key = useChatKey(session, address);

  // a pane opens on the view it was left on (kept per host + address, also across restarts), unless the
  // route asks for one; never seen before: Chat for an agent, Terminal for a plain terminal
  // a Mac opens a pane on its terminal unless it was left on the chat; phones open an agent on its chat
  const startView = (): ViewKind => params.view ?? prefs().paneViews[key] ?? (!isDesktop && (agent || !pane) ? "chat" : "terminal");
  const [view, setViewState] = useState<ViewKind>(startView);
  // the terminal is mounted on its first visit and kept, so coming back to it is instant
  const [terminalMounted, setTerminalMounted] = useState(view === "terminal");
  const setView = (v: ViewKind) => {
    setViewState(v);
    if (v === "terminal") setTerminalMounted(true);
    rememberPaneView(key, v);
  };
  // the same screen was given another pane (desktop: a click on a tab replaces the one shown): its own view
  const [shownKey, setShownKey] = useState(key);
  if (shownKey !== key) {
    setShownKey(key);
    const v = startView();
    setViewState(v);
    setTerminalMounted(v === "terminal");
  }
  // another screen sent us back here asking for a view (Files: a path for the message or the terminal)
  const queued = useTerminalInserts(key);
  const [asked, setAsked] = useState({ view: params.view, queued });
  if (asked.view !== params.view || asked.queued !== queued) {
    setAsked({ view: params.view, queued });
    if (queued > asked.queued) setView("terminal");
    else if (params.view && params.view !== asked.view) setView(params.view);
  }

  useFocusEffect(
    useCallback(() => {
      setLooking(address);
      return () => setLooking(null);
    }, [address]),
  );

  // looking at a finished turn marks it seen everywhere (the Herdr app, herdr-web, Home): it stops being Done
  const unseen = view === "chat" && agent?.status === "done" && !agent.read;
  useFocusEffect(
    useCallback(() => {
      if (unseen) session?.markSeen(address).catch(() => {});
    }, [unseen, session, address]),
  );

  if (!session) return null;

  const menu = () =>
    sheet({
      title: pane?.title ?? agent?.detail ?? address,
      message: pane ? `${pane.cwd}${agent?.machine ? ` on ${agent.machine}` : ""}` : undefined,
      actions: [
        ...(agent
          ? [
              { label: "Search in this chat", icon: Search, onPress: () => (setView("chat"), setSearching(key, true)) },
              { label: "Search all agents", icon: TextSearch, onPress: () => router.push("/search") },
            ]
          : []),
        ...(agent ? [{ label: "Resume a session…", icon: History, onPress: () => (setView("chat"), openResume(address)) }] : []),
        ...(isDesktop && view === "terminal" ? [{ label: "Terminal: search, copy, view only…", icon: SquareTerminal, onPress: () => openTerminalMenu(address) }] : []),
        { label: "Files in this folder", icon: FolderOpen, onPress: () => router.push({ pathname: "/files", params: { address } }) },
        ...(tab
          ? [
              {
                label: "Rename tab",
                icon: Pencil,
                onPress: async () => {
                  const name = await prompt({ title: "Rename tab", value: tab.name, confirm: "Rename" });
                  if (name && name !== tab.name) attempt("Rename", () => session.do({ command: "tab.rename", args: { id: tab.id, name } }));
                },
              },
              {
                label: "Close tab",
                icon: X,
                danger: true,
                onPress: async () => {
                  if (await confirm({ title: `Close ${tab.name}?`, message: "Its terminals are killed. This cannot be undone.", confirm: "Close tab", danger: true })) {
                    if (await attempt("Close tab", () => session.do({ command: "tab.close", args: { id: tab.id } }).then(() => true))) router.back();
                  }
                },
              },
            ]
          : []),
      ],
    });

  const status = agent?.status ?? pane?.status;
  const siblings = isDesktop && tab ? leaves(tab.root) : [];
  const where = [space?.name, tab && tab.name !== program?.key ? tab.name : "", agent?.machine].filter(Boolean).join(" · ");

  return (
    <Screen tone="background">
      {isDesktop ? (
        <View style={s.deskBar}>
          <ProgramIcon program={program} size={16} />
          <Text style={s.deskTitle} numberOfLines={1}>{agent?.detail ?? pane?.title ?? "Pane"}</Text>
          {status && <StatusDot status={status} size={7} />}
          {status && <Text style={[s.sub, { flexShrink: 0, color: status === "idle" ? t.colors.dim : statusColor(t, status) }]} numberOfLines={1}>{STATUS_LABEL[status]}</Text>}
          {siblings.length < 2 && <Text style={s.deskSub} numberOfLines={1}>{where || pane?.cwd}</Text>}
          <View style={{ flex: 1 }} />
          {/* a split tab: its other panes, one click away */}
          {siblings.length > 1 &&
            siblings.map((id) => {
              const p = world.panes.find((x) => x.id === id);
              const on = id === address;
              return (
                <Click key={id} style={[s.paneChip, on && { backgroundColor: t.colors.selected }]} onPress={() => !on && profile && nav.pane(profile.id, id)} accessibilityRole="button" accessibilityLabel={p?.title ?? id}>
                  <ProgramIcon program={p?.program} size={13} />
                  <Text style={[s.paneChipText, on && { color: t.colors.foreground }]} numberOfLines={1}>{p?.title ?? id}</Text>
                </Click>
              );
            })}
          <Segmented<ViewKind>
            style={{ width: 210 }}
            value={view}
            onChange={setView}
            options={[
              { value: "chat", label: "Chat", icon: MessagesSquare },
              { value: "terminal", label: "Terminal", icon: SquareTerminal },
            ]}
          />
          <IconClick icon={Ellipsis} label="More" size={17} box={30} onPress={menu} />
        </View>
      ) : (
        <>
          <Header
            border={false}
            middle={
              <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                <ProgramTile program={program} size={34} />
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={s.title} numberOfLines={1}>{agent?.detail ?? pane?.title ?? "Pane"}</Text>
                  <View style={s.subRow}>
                    {status && <StatusDot status={status} size={7} />}
                    {status && <Text style={[s.sub, { color: status === "idle" ? t.colors.dim : statusColor(t, status) }]}>{STATUS_LABEL[status]}</Text>}
                    <Text style={s.subDim} numberOfLines={1}>{status && where ? "· " : ""}{where || pane?.cwd}</Text>
                  </View>
                </View>
              </View>
            }
            right={<IconButton icon={Ellipsis} label="More" onPress={menu} />}
          />
          <View style={s.segWrap}>
            <Center style={{ maxWidth: 420 }}>
              <Segmented<ViewKind>
                value={view}
                onChange={setView}
                options={[
                  { value: "chat", label: "Chat", icon: MessagesSquare },
                  { value: "terminal", label: "Terminal", icon: SquareTerminal },
                ]}
              />
            </Center>
          </View>
        </>
      )}

      {!pane && !agent && world.connected ? (
        <View style={s.gone}>
          <Text style={s.goneText}>This pane is gone. Its tab was closed or its machine went offline.</Text>
          <Button label="Back" kind="ghost" small onPress={() => router.back()} />
        </View>
      ) : (
        <View style={{ flex: 1 }}>
          {isDesktop ? (
            // desktop: every chat stays laid out under the terminal (never display none), so showing one is instant
            <View pointerEvents={view === "chat" ? "box-none" : "none"} style={[StyleSheet.absoluteFill, { opacity: view === "chat" ? 1 : 0 }]}>
              <ChatPool session={session} world={world} address={address} onOpenTerminal={() => setView("terminal")} active={view === "chat" && focused && foreground} />
            </View>
          ) : (
            <View style={{ flex: 1, display: view === "chat" ? "flex" : "none" }}>
              <ChatView session={session} address={address} agent={agent} folder={pane?.path} onOpenTerminal={() => setView("terminal")} active={view === "chat" && focused && foreground} />
            </View>
          )}
          {terminalMounted && (
            <View style={{ flex: 1, display: view === "terminal" ? "flex" : "none" }}>
              <TerminalSlot session={session} address={address} active={view === "terminal"} />
            </View>
          )}
        </View>
      )}
    </Screen>
  );
}

/** a chat mounted every this many ms, so opening many at once never holds the window */
const CHAT_PRELOAD_GAP_MS = 300;

/**
 * Desktop (Mac): the chat of every agent in every tab stays mounted, hidden at full size, so switching to a tab
 * or to Chat shows it at once (like the terminal pool). Only the one shown is `active` (reads fast, takes clicks).
 */
function ChatPool({ session, world, address, active, onOpenTerminal }: { session: HerdrSession; world: World; address: string; active: boolean; onOpenTerminal: () => void }) {
  const wanted = usePreloadPanes().filter((a) => world.agents.some((x) => x.address === a));
  const [mounted, setMounted] = useState<string[]>([]);
  // the shown one at once, the others one by one; gone agents go
  const want = [address, ...wanted.filter((a) => a !== address)];
  const next = want.find((a) => !mounted.includes(a));
  const keep = mounted.filter((a) => want.includes(a));
  if (keep.length !== mounted.length || (address && !mounted.includes(address))) setMounted(address && !keep.includes(address) ? [...keep, address] : keep);
  useEffect(() => {
    if (!next) return;
    const id = setTimeout(() => setMounted((m) => (m.includes(next) ? m : [...m, next])), CHAT_PRELOAD_GAP_MS);
    return () => clearTimeout(id);
  }, [next]);

  return (
    <>
      {mounted.map((a) => {
        const on = a === address;
        return (
          <View key={a} pointerEvents={on ? "auto" : "none"} accessibilityElementsHidden={!on} importantForAccessibility={on ? "auto" : "no-hide-descendants"} style={[StyleSheet.absoluteFill, { opacity: on ? 1 : 0 }]}>
            <ChatView session={session} address={a} agent={world.agents.find((x) => x.address === a)} folder={world.panes.find((p) => p.id === a)?.path} onOpenTerminal={onOpenTerminal} active={on && active} />
          </View>
        );
      })}
    </>
  );
}
