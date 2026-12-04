// One pane: an agent (or any terminal). Chat | Terminal, switched with the control under the header.
import { router, useFocusEffect, useIsFocused, useLocalSearchParams } from "expo-router";
import { Ellipsis, FolderOpen, History, Search, TextSearch, MessagesSquare, Pencil, SquareTerminal, X } from "lucide-react-native";
import { useCallback, useEffect, useState } from "react";
import { AppState, StyleSheet, Text, View } from "react-native";
import { ProgramTile, STATUS_LABEL, StatusDot, statusColor } from "../ui/bits";
import { ChatView } from "../ui/chat/ChatView";
import { openResume } from "../ui/chat/commands";
import { useChatKey } from "../ui/chat/context";
import { setSearching } from "../ui/chat/store";
import { useTerminalInserts } from "../ui/drafts";
import { Button, Center, Header, IconButton, Screen, Segmented } from "../ui/kit";
import { setLooking } from "../ui/looking";
import { attempt, confirm, prompt, sheet } from "../ui/overlay";
import { prefs, rememberPaneView } from "../ui/prefs";
import { useSession, useWorld } from "../ui/session-context";
import { TerminalSlot } from "../ui/terminal-slot";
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
}));

export default function PaneScreen() {
  const s = useStyles();
  const t = useTheme();
  const session = useSession();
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
  const startView = (): ViewKind => params.view ?? prefs().paneViews[key] ?? (agent || !pane ? "chat" : "terminal");
  const [view, setViewState] = useState<ViewKind>(startView);
  // the terminal is mounted on its first visit and kept, so coming back to it is instant
  const [terminalMounted, setTerminalMounted] = useState(view === "terminal");
  const setView = (v: ViewKind) => {
    setViewState(v);
    if (v === "terminal") setTerminalMounted(true);
    rememberPaneView(key, v);
  };
  // the same screen was given another pane (Cmd+1..9 in the terminal): its own view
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
  const where = [space?.name, tab && tab.name !== program?.key ? tab.name : "", agent?.machine].filter(Boolean).join(" · ");

  return (
    <Screen tone="background">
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

      {!pane && !agent && world.connected ? (
        <View style={s.gone}>
          <Text style={s.goneText}>This pane is gone. Its tab was closed or its machine went offline.</Text>
          <Button label="Back" kind="ghost" small onPress={() => router.back()} />
        </View>
      ) : (
        <View style={{ flex: 1 }}>
          <View style={{ flex: 1, display: view === "chat" ? "flex" : "none" }}>
            <ChatView session={session} address={address} agent={agent} folder={pane?.path} onOpenTerminal={() => setView("terminal")} active={view === "chat" && focused && foreground} />
          </View>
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
