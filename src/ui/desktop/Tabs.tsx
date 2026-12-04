// The tab strip across the top of the desktop layout (Mac), like the Herdr desktop app's: the tabs of the
// space being looked at. Click = open it, double click = rename, x (or the menu) = close, + = a new terminal tab,
// opened at once.
// Press a tab and drag it sideways to move it: the others slide out of its way, letting go saves the order
// (tab.move). Held without moving and let go = its menu.
import { ArrowLeft, ArrowRight, FolderOpen, LayoutGrid, Pencil, Plus, X } from "lucide-react-native";
import { useEffect, useRef, useState } from "react";
import { ScrollView, StyleSheet, Text, View, type ScrollViewInstance } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { Space, Tab } from "../../core/contract";
import { ProgramIcon, Spinner } from "../bits";
import { tabTitle } from "../names";
import { useNav, useShown } from "../nav";
import { attempt, confirm, prompt, sheet } from "../overlay";
import { useHosts, type HostView } from "../session-context";
import { preloadTerminals } from "../terminal-slot";
import { font, themed, useTheme } from "../theme";
import { Click, IconClick } from "./click";
import { armNewTab, leaves, onNewTab, paneOfTab, rememberPane, setPreloadPanes } from "./state";

export const TAB_STRIP_HEIGHT = 46;
const DOUBLE_CLICK_MS = 350;
const TAB_GAP = 3;
/** the pointer moves this far sideways before a press becomes a drag (pt) */
const DRAG_SLOP = 6;

type Box = { x: number; width: number };
/** A tab being dragged: where it came from, how far the pointer went, the slot it is over. */
type Drag = { id: string; from: number; dx: number; to: number };

const useStyles = themed((t) => ({
  bar: { backgroundColor: t.colors.chrome, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.colors.border },
  row: { height: TAB_STRIP_HEIGHT, flexDirection: "row", alignItems: "center", paddingHorizontal: 10, gap: 3 },
  tab: { height: t.z(29), flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 10, borderRadius: 7, borderWidth: 1, borderColor: "transparent" },
  tabOn: { backgroundColor: t.colors.raised, borderColor: t.colors.border },
  tabText: { color: t.colors.muted, fontFamily: font.medium, fontSize: t.z(12.8), maxWidth: t.z(170) },
  dot: { width: 6, height: 6, borderRadius: 3 },
  none: { color: t.colors.dim, fontFamily: font.regular, fontSize: t.z(12.8), paddingHorizontal: 6 },
}));

export function DesktopTabs() {
  const s = useStyles();
  const insets = useSafeAreaInsets();
  const hosts = useHosts();
  const shown = useShown();
  const nav = useNav();
  const scroll = useRef<ScrollViewInstance>(null);
  // where each tab is in the strip (measured), read while one is dragged
  const [boxes] = useState(() => new Map<string, Box>());
  const [drag, setDrag] = useState<Drag | null>(null);
  // a dropped tab shows in its new place right away; the world's own order takes over once it agrees
  const [pending, setPending] = useState<string[] | null>(null);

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

  const real = space?.tabs ?? [];
  const realIds = real.map((x) => x.id).join("\n");
  if (pending && (pending.join("\n") === realIds || pending.length !== real.length || pending.some((id) => !real.some((x) => x.id === id)))) setPending(null);
  const tabs = pending ? pending.flatMap((id) => real.find((x) => x.id === id) ?? []) : real;

  /** the slot a dragged tab is over: how many of the others have their middle left of its middle */
  const slotOf = (id: string, dx: number) => {
    const me = boxes.get(id);
    if (!me) return 0;
    const middle = me.x + me.width / 2 + dx;
    return tabs.filter((x) => x.id !== id).filter((x) => {
      const b = boxes.get(x.id);
      return b ? b.x + b.width / 2 < middle : false;
    }).length;
  };
  const dragTo = (id: string, dx: number | null) => {
    if (dx === null) return setDrag(null); // the drag was called off
    const from = tabs.findIndex((x) => x.id === id);
    if (from >= 0) setDrag({ id, from, dx, to: slotOf(id, dx) });
  };
  const drop = (id: string) => {
    const d = drag;
    setDrag(null);
    if (!host || !d || d.id !== id || d.to === d.from) return;
    const ids = tabs.map((x) => x.id).filter((x) => x !== id);
    ids.splice(d.to, 0, id);
    setPending(ids);
    void attempt("Move", () => host.session.do({ command: "tab.move", args: { id, to: d.to } }).then(() => true)).then((ok) => {
      if (!ok) setPending(null);
      // the world should agree within a refresh or two; if it never does, stop pretending
      else setTimeout(() => setPending((p) => (p === ids ? null : p)), 8000);
    });
  };
  /** how far a tab stands aside for the one being dragged */
  const shiftOf = (index: number) => {
    if (!drag) return 0;
    if (index === drag.from) return drag.dx;
    const step = (boxes.get(drag.id)?.width ?? 0) + TAB_GAP;
    if (drag.from < drag.to && index > drag.from && index <= drag.to) return -step;
    if (drag.from > drag.to && index >= drag.to && index < drag.from) return step;
    return 0;
  };

  useEffect(() => {
    if (profileId && shownSpace && shownTab && shown.address) rememberPane(profileId, shownSpace, shownTab, shown.address);
  }, [profileId, shownSpace, shownTab, shown.address]);

  // every pane of every tab of every space has its terminal (and chat) open already (hidden in the pool): a click shows it at once.
  // The space shown first, then the others. Only the active host's: the pool holds the active session's terminals.
  const active = hosts.find((h) => h.active);
  const order = active ? [...active.world.spaces].sort((a, b) => Number(b.id === space?.id) - Number(a.id === space?.id)) : [];
  // a split tab: all its panes, the one a click opens first
  const panesOf = (tab: Tab, first = active && paneOfTab(active.world, active.profile.id, tab)) => [...(first ? [first] : []), ...leaves(tab.root).filter((id) => id !== first)];
  const preload = active ? order.flatMap((sp) => sp.tabs.flatMap((tab) => panesOf(tab))).join("\n") : "";
  useEffect(() => {
    const list = preload ? preload.split("\n") : [];
    preloadTerminals(list);
    setPreloadPanes(list); // their chats too (pane.tsx)
  }, [preload]);

  // the tab picked stays in view
  useEffect(() => {
    const box = shownTab ? boxes.get(shownTab) : undefined;
    if (box) scroll.current?.scrollTo({ x: Math.max(0, box.x - 60), animated: true });
  }, [shownTab, boxes]);

  // + = a new shell tab right away (no menu), opened as soon as the world has it
  const [opening, setOpening] = useState<{ profile: string; space: string; before: string[] } | null>(null);
  useEffect(() => {
    if (!opening) return;
    // never showed up: stop waiting
    const id = setTimeout(() => setOpening(null), 15_000);
    return () => clearTimeout(id);
  }, [opening]);
  if (opening && host?.profile.id === opening.profile) {
    const sp = host.world.spaces.find((x) => x.id === opening.space);
    const made = sp?.tabs.find((x) => !opening.before.includes(x.id));
    const address = made && paneOfTab(host.world, host.profile.id, made);
    if (address) {
      setOpening(null);
      setTimeout(() => nav.pane(host.profile.id, address, "terminal"), 0);
    }
  }
  const add = () => {
    if (!host || !space) return;
    setOpening({ profile: host.profile.id, space: space.id, before: space.tabs.map((x) => x.id) });
    void attempt("New tab", () => host.session.do({ command: "tab.new", args: { space: space.id } }).then(() => true)).then((ok) => !ok && setOpening(null));
  };
  // Cmd+T does the same (native in builds since 2026-12-04, else the terminal's)
  const addRef = useRef(add);
  useEffect(() => {
    addRef.current = add;
  });
  useEffect(() => {
    const off = onNewTab(() => addRef.current());
    armNewTab(true);
    return () => {
      off();
      armNewTab(false);
    };
  }, []);

  return (
    <View style={[s.bar, { paddingTop: insets.top }]}>
      <View style={s.row}>
        {host && space ? (
          <>
            <ScrollView ref={scroll} horizontal scrollEnabled={!drag} showsHorizontalScrollIndicator={false} style={{ flex: 1 }} contentContainerStyle={{ alignItems: "center", gap: TAB_GAP }}>
              {tabs.map((tab, i) => (
                <TabChip key={tab.id} tab={tab} index={i} count={tabs.length} space={space} host={host} on={tab.id === shownTab} shift={shiftOf(i)} lifted={drag?.id === tab.id} onBox={(box) => void boxes.set(tab.id, box)} onDrag={(dx) => dragTo(tab.id, dx)} onDrop={() => drop(tab.id)} />
              ))}
            </ScrollView>
            <IconClick icon={Plus} label="New terminal" size={16} onPress={add} />
            {!!shown.address && <IconClick icon={FolderOpen} label="Files in this folder" onPress={() => nav.files(host.profile.id, shown.address!)} />}
          </>
        ) : (
          <Text style={s.none} numberOfLines={1}>Pick a space or an agent on the left</Text>
        )}
      </View>
    </View>
  );
}

function makePan(start: () => void, update: (dx: number) => void, end: (dropped: boolean) => void) {
  return Gesture.Pan()
    .runOnJS(true)
    .activeOffsetX([-DRAG_SLOP, DRAG_SLOP])
    .onStart(() => start())
    .onUpdate((e) => update(e.translationX))
    .onFinalize((_e, success) => end(success));
}

/** One tab's press-and-drag: a sideways pan, and what tells a drag from a click or a hold. */
class TabDrag {
  private draggedAt = 0;
  /** a pan really started (onStart); a plain click also ends in onFinalize and must not count as a drag */
  private active = false;
  private held = false;
  private onDrag: (dx: number | null) => void = () => {};
  private onDrop: () => void = () => {};
  // The gesture's own callbacks only pass plain values on to these: Reanimated copies what a gesture callback
  // closes over, and a copy of `this` has no methods.
  private start = () => {
    this.active = true;
    this.draggedAt = Date.now();
    this.held = false;
  };
  private update = (dx: number) => {
    this.draggedAt = Date.now();
    this.onDrag(dx);
  };
  private end = (dropped: boolean) => {
    // only a pan that started: a click's pan fails and finalizes too, and stamping it here ate the click
    // whenever this ran before onPress (every click after the first drag, intermittently)
    if (!this.active) return;
    this.active = false;
    this.draggedAt = Date.now();
    if (dropped) this.onDrop();
    else this.onDrag(null);
  };
  readonly gesture = makePan(this.start, this.update, this.end);

  listen(onDrag: (dx: number | null) => void, onDrop: () => void) {
    this.onDrag = onDrag;
    this.onDrop = onDrop;
  }
  /** a press that became a drag must not also count as a click or a hold */
  justDragged() {
    return Date.now() - this.draggedAt < 400;
  }
  /** sets "held long enough for the menu"; returns what it was */
  hold(on: boolean) {
    const was = this.held;
    this.held = on;
    return was;
  }
}

function TabChip({ tab, index, count: tabCount, space, host, on, shift, lifted, onBox, onDrag, onDrop }: { tab: Tab; index: number; count: number; space: Space; host: HostView; on: boolean; /** px it is moved sideways now (dragged, or out of the dragged one's way) */ shift: number; lifted: boolean; onBox: (box: Box) => void; onDrag: (dx: number | null) => void; onDrop: () => void }) {
  const s = useStyles();
  const t = useTheme();
  const nav = useNav();
  const { session, world } = host;
  const profileId = host.profile.id;
  const name = tabTitle(tab, index);
  const count = leaves(tab.root).length;
  const lastClick = useRef(0);
  // the drag: one object per tab, told about the newest callbacks after each render
  const [dragger] = useState(() => new TabDrag());
  useEffect(() => dragger.listen(onDrag, onDrop));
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
    const last = tabCount === 1;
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
        { label: "Move right", icon: ArrowRight, disabled: index === tabCount - 1, onPress: () => attempt("Move", () => session.do({ command: "tab.move", args: { id: tab.id, to: index + 1 } })) },
        { label: "Overview of the space", icon: LayoutGrid, hint: count > 1 ? "swap panes" : undefined, onPress: () => nav.space(profileId, space.id) },
        { label: "Close tab", icon: X, danger: true, onPress: close },
      ],
    });
  const press = () => {
    if (dragger.justDragged()) return;
    const now = Date.now();
    if (now - lastClick.current < DOUBLE_CLICK_MS) {
      lastClick.current = 0;
      return void rename();
    }
    lastClick.current = now;
    if (!on) open();
  };

  return (
    <GestureDetector gesture={dragger.gesture}>
      <View onLayout={(e) => onBox({ x: e.nativeEvent.layout.x, width: e.nativeEvent.layout.width })} style={[{ transform: [{ translateX: shift }] }, lifted && { zIndex: 2, opacity: 0.92 }]}>
    <Click
      style={[s.tab, on && s.tabOn, lifted && s.tabOn]}
      onPress={press}
      // held and let go without moving = the menu (a hold that turns into a drag moves the tab instead)
      onLongPress={() => dragger.hold(true)}
      onPressOut={() => {
        if (!dragger.hold(false)) return;
        setTimeout(() => !dragger.justDragged() && menu(), 60);
      }}
      accessibilityRole="tab"
      accessibilityState={{ selected: on }}
      accessibilityLabel={name}
    >
      {(hovered) => (
        <>
          <ProgramIcon program={program} size={14} />
          <Text style={[s.tabText, on && { color: t.colors.foreground }]} numberOfLines={1}>{name}</Text>
          {status === "working" && <Spinner size={12} />}
          {(status === "blocked" || status === "done") && <View style={[s.dot, { backgroundColor: status === "blocked" ? t.colors.blocked : t.colors.done }]} />}
          {(on || hovered) && !lifted && <IconClick icon={X} label={`Close ${name}`} box={16} size={12} color={t.colors.dim} onPress={close} />}
        </>
      )}
    </Click>
      </View>
    </GestureDetector>
  );
}
