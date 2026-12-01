// Files: a pane's folder on its machine (herdr-web's Files panel). Browse, open a file, download it
// (share sheet), download a folder as a zip, upload into the folder shown, delete (asks first),
// put a path into the pane's message or terminal.
import { router, useLocalSearchParams } from "expo-router";
import { CornerUpLeft, Download, File as FileIcon, FileArchive, FileCode2, FileImage, FileText, FileVideo, Folder, FolderArchive, FolderInput, Image as ImageIcon, LocateFixed, MessageSquareText, Music, Paperclip, RefreshCw, Share2, SquareTerminal, Trash2, Upload, type LucideIcon } from "lucide-react-native";
import { useEffect, useState } from "react";
import { FlatList, RefreshControl, StyleSheet, Text, View } from "react-native";
import Animated, { FadeInDown, FadeOutDown } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { FileEntry } from "../core/contract";
import { Spinner } from "../ui/bits";
import { pickFiles, pickPhotos, type Picked } from "../ui/chat/attach";
import { chatKey } from "../ui/chat/key";
import { insertIntoDraft, queueTerminalInsert } from "../ui/drafts";
import { AUDIO, IMAGE, PDF, VIDEO, fetchFile, saveToFolder, savedFolderName, shareFile } from "../ui/files/io";
import { baseName, clock, fileSize, parentPath, quote } from "../ui/format";
import * as haptics from "../ui/haptics";
import { Center, Header, IconButton, Screen, Tap } from "../ui/kit";
import { confirm, sheet, toast } from "../ui/overlay";
import { useSessionControl, useWorld } from "../ui/session-context";
import { GUTTER, alpha, font, themed, useTheme } from "../ui/theme";

const useStyles = themed((t) => ({
  path: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: GUTTER, height: 40, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.colors.border, backgroundColor: t.colors.chrome },
  pathText: { flex: 1, color: t.colors.muted, fontFamily: font.mono, fontSize: 12 },
  row: { flexDirection: "row", alignItems: "center", gap: 13, paddingHorizontal: GUTTER + 2, minHeight: 56 },
  name: { color: t.colors.foreground, fontFamily: font.medium, fontSize: 15.5 },
  meta: { color: t.colors.dim, fontFamily: font.regular, fontSize: 12.5, marginTop: 2 },
  sep: { height: StyleSheet.hairlineWidth, backgroundColor: t.colors.border, marginLeft: GUTTER + 2 + 24 + 13 },
  note: { color: t.colors.dim, fontFamily: font.regular, fontSize: 14.5, lineHeight: 21, textAlign: "center", padding: 36 },
  job: { position: "absolute", left: 12, right: 12, borderRadius: 14, backgroundColor: t.colors.raised, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border, overflow: "hidden", shadowColor: "#000", shadowOpacity: 0.35, shadowRadius: 14, shadowOffset: { width: 0, height: 6 }, elevation: 8 },
  jobRow: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 14, height: 48 },
  jobText: { flex: 1, color: t.colors.foreground, fontFamily: font.medium, fontSize: 14 },
  jobPct: { color: t.colors.muted, fontFamily: font.mono, fontSize: 12 },
  jobBar: { height: 3, backgroundColor: t.colors.accent },
}));

function iconOf(e: FileEntry): LucideIcon {
  if (e.dir) return Folder;
  if (IMAGE.test(e.name)) return FileImage;
  if (VIDEO.test(e.name)) return FileVideo;
  if (AUDIO.test(e.name)) return Music;
  if (PDF.test(e.name) || /\.(md|txt|log|rst)$/i.test(e.name)) return FileText;
  if (/\.(zip|gz|tgz|xz|bz2|7z|rar|tar)$/i.test(e.name)) return FileArchive;
  if (/\.(ts|tsx|js|jsx|json|py|go|rs|rb|php|sh|c|h|cpp|java|kt|swift|css|html|yml|yaml|toml|sql)$/i.test(e.name)) return FileCode2;
  return FileIcon;
}

type Job = { label: string; pct: number | null; error?: boolean };

export default function Files() {
  const s = useStyles();
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { session, profile } = useSessionControl();
  const profileId = profile?.id ?? "none";
  const world = useWorld();
  const params = useLocalSearchParams<{ address?: string; machine?: string; path?: string }>();
  const pane = world.panes.find((p) => p.id === params.address);
  const agent = world.agents.find((a) => a.address === params.address);
  // a pane's machine is the part of its address before the slash
  const machine = params.address ? (params.address.includes("/") ? params.address.split("/")[0]! : null) : params.machine || null;
  const start = pane?.path ?? params.path ?? "/";

  const [dir, setDir] = useState(start);
  // the listing, with the folder (and refresh) it belongs to: another folder's listing shows as "loading"
  const [listing, setListing] = useState<{ dir: string; tick: number; entries: FileEntry[]; error: string | null } | null>(null);
  const [tick, setTick] = useState(0);
  const [pulled, setPulled] = useState(false);
  const entries = listing?.dir === dir ? listing.entries : null;
  const error = listing?.dir === dir ? listing.error : null;
  const refreshing = pulled && listing?.tick !== tick;
  const [job, setJob] = useState<Job | null>(null);
  const reload = () => setTick((n) => n + 1);

  useEffect(() => {
    if (!session) return;
    let stop = false;
    session.ls(machine, dir).then(
      (list) => !stop && setListing({ dir, tick, entries: list, error: null }),
      (e) => !stop && setListing({ dir, tick, entries: [], error: e instanceof Error ? e.message : String(e) }),
    );
    return () => {
      stop = true;
    };
  }, [session, machine, dir, tick]);

  if (!session) return null;

  const fail = (label: string, e: unknown) => {
    setJob({ label: `${label}: ${e instanceof Error ? e.message : String(e)}`, pct: null, error: true });
    haptics.fail();
    setTimeout(() => setJob(null), 6000);
  };

  type How = "save" | "choose" | "share";
  /** share = the share sheet; save = into the remembered folder (asks the first time); choose = pick a folder */
  const deliver = async (name: string, cached: string, how: How) => {
    setJob(null);
    if (how === "share") return shareFile(name, cached);
    const done = await saveToFolder(name, cached, how === "choose");
    if (done) {
      haptics.success();
      toast(done, "ok");
    }
  };

  const download = async (e: FileEntry, how: How) => {
    setJob({ label: `Getting ${e.name}`, pct: 0 });
    try {
      const cached = await fetchFile(session, { profile: profileId, machine, path: e.path, size: e.size, onProgress: (p) => setJob({ label: `Getting ${e.name}`, pct: p }) });
      await deliver(e.name, cached, how);
    } catch (err) {
      fail(e.name, err);
    }
  };

  const downloadZip = async (e: FileEntry, how: How) => {
    const name = `${e.name}.zip`;
    setJob({ label: `Zipping ${e.name} on ${machine ?? "the host"}`, pct: null });
    try {
      const zip = await session.zip(machine, e.path);
      const cached = await fetchFile(session, { profile: profileId, machine, path: zip, name, onProgress: (p) => setJob({ label: `Getting ${name}`, pct: p }) });
      await deliver(name, cached, how);
    } catch (err) {
      fail(name, err);
    }
  };

  const upload = async (pick: () => Promise<Picked[]>) => {
    try {
      const picked = await pick();
      for (const [i, p] of picked.entries()) {
        const label = `Sending ${p.name}${picked.length > 1 ? ` (${i + 1} of ${picked.length})` : ""}`;
        setJob({ label, pct: 0 });
        const bytes = await p.read();
        await session.upload(machine, dir, p.name, bytes, (sent) => setJob({ label, pct: bytes.length ? sent / bytes.length : 1 }));
      }
      if (picked.length) haptics.success();
      setJob(null);
      reload();
    } catch (err) {
      fail("Upload", err);
    }
  };

  const remove = async (e: FileEntry) => {
    const what = e.dir ? `the folder ${e.path} and everything in it` : e.path;
    if (!(await confirm({ title: `Delete ${e.name}?`, message: `Deletes ${what}${machine ? ` on ${machine}` : ""}. This cannot be undone.`, confirm: "Delete", danger: true }))) return;
    try {
      await session.remove(machine, e.path);
      haptics.success();
    } catch (err) {
      toast(`Delete ${e.name}: ${err instanceof Error ? err.message : String(err)}`);
    }
    reload();
  };

  const insert = (e: FileEntry, where: "chat" | "terminal") => {
    const address = params.address!;
    if (where === "chat") insertIntoDraft(chatKey(profileId, address), quote(e.path));
    else queueTerminalInsert(chatKey(profileId, address), e.path);
    haptics.success();
    router.dismissTo({ pathname: "/pane", params: { address, view: where } });
  };

  const saveActions = (what: string, run: (how: How) => void) => {
    const folder = savedFolderName();
    return [
      { label: folder ? `Save ${what}to ${folder}` : `Save ${what}to a folder`, icon: what ? FolderArchive : Download, onPress: () => run("save") },
      ...(folder ? [{ label: "Choose another folder", icon: FolderInput, onPress: () => run("choose") }] : []),
      { label: `Share ${what.trim() || "it"}`, icon: Share2, onPress: () => run("share") },
    ];
  };

  const menu = (e: FileEntry) =>
    sheet({
      title: e.name,
      message: e.dir ? e.path : `${fileSize(e.size)} · ${e.path}`,
      actions: [
        ...saveActions(e.dir ? "as zip " : "", (how) => void (e.dir ? downloadZip(e, how) : download(e, how))),
        ...(params.address
          ? [
              ...(agent ? [{ label: "Put its path in the message", icon: MessageSquareText, onPress: () => insert(e, "chat") }] : []),
              { label: "Type its path in the terminal", icon: SquareTerminal, onPress: () => insert(e, "terminal") },
            ]
          : []),
        { label: "Delete", icon: Trash2, danger: true, onPress: () => void remove(e) },
      ],
    });

  const open = (e: FileEntry) => {
    if (e.dir) return setDir(e.path);
    router.push({ pathname: "/file", params: { machine: machine ?? "", path: e.path, size: String(e.size), address: params.address ?? "" } });
  };

  const uploadMenu = () =>
    sheet({
      title: "Upload here",
      message: `Into ${dir}${machine ? ` on ${machine}` : ""}. Nothing is overwritten: a taken name gets -2.`,
      actions: [
        { label: "Photos", icon: ImageIcon, onPress: () => void upload(pickPhotos) },
        { label: "Files", icon: Paperclip, onPress: () => void upload(pickFiles) },
      ],
    });

  const busy = !!job && !job.error;

  return (
    <Screen>
      <Header
        title={dir === "/" ? "/" : baseName(dir)}
        subtitle={pane ? `${pane.title}${machine ? ` · ${machine}` : ""}` : machine ?? "This computer"}
        right={
          <>
            {start !== dir && <IconButton icon={LocateFixed} size={20} label="Back to the pane's folder" onPress={() => setDir(start)} />}
            <IconButton icon={Upload} size={20} label="Upload here" onPress={uploadMenu} disabled={busy} color={t.colors.foreground} />
          </>
        }
      />
      <View style={s.path}>
        <Text style={s.pathText} numberOfLines={1} ellipsizeMode="head">{machine ? `${machine}:` : ""}{dir}</Text>
        <IconButton icon={RefreshCw} size={15} label="Refresh" onPress={reload} style={{ width: 32, height: 32, marginRight: -8 }} />
      </View>
      <FlatList
        data={entries ?? []}
        keyExtractor={(e) => e.path}
        contentContainerStyle={{ paddingBottom: insets.bottom + 90 }}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            tintColor={t.colors.muted}
            colors={[t.colors.accent]}
            progressBackgroundColor={t.colors.raised}
            onRefresh={() => {
              setPulled(true);
              reload();
            }}
          />
        }
        ListHeaderComponent={
          dir !== "/" ? (
            <Center>
              <Tap style={s.row} scale={0.99} onPress={() => setDir(parentPath(dir))}>
                <CornerUpLeft size={22} color={t.colors.dim} />
                <Text style={[s.name, { color: t.colors.muted }]} numberOfLines={1} ellipsizeMode="head">{parentPath(dir)}</Text>
              </Tap>
              <View style={s.sep} />
            </Center>
          ) : undefined
        }
        ItemSeparatorComponent={() => <Center><View style={s.sep} /></Center>}
        ListEmptyComponent={
          entries === null ? (
            <View style={{ padding: 40, alignItems: "center" }}><Spinner size={20} color={t.colors.dim} /></View>
          ) : (
            <Text style={[s.note, !!error && { color: t.colors.blocked }]}>{error ?? "This folder is empty."}</Text>
          )
        }
        renderItem={({ item: e }) => {
          const Icon = iconOf(e);
          return (
            <Center>
              <Tap style={s.row} scale={0.99} onPress={() => open(e)} onLongPress={() => menu(e)}>
                <Icon size={24} color={e.dir ? t.colors.accent : t.colors.muted} strokeWidth={1.7} fill={e.dir ? alpha(t.colors.accent, 0.18) : "none"} />
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={[s.name, e.name.startsWith(".") && { color: t.colors.muted }]} numberOfLines={1} ellipsizeMode="middle">{e.name}</Text>
                  <Text style={s.meta} numberOfLines={1}>{e.dir ? "Folder" : fileSize(e.size)} · {clock(e.mtime)}{e.link ? " · link" : ""}</Text>
                </View>
                <Tap onPress={() => menu(e)} hitSlop={10} style={{ width: 36, height: 36, alignItems: "center", justifyContent: "center", marginRight: -8 }} accessibilityLabel={`More for ${e.name}`}>
                  <View style={{ flexDirection: "row", gap: 3 }}>
                    {[0, 1, 2].map((i) => <View key={i} style={{ width: 3.5, height: 3.5, borderRadius: 2, backgroundColor: t.colors.dim }} />)}
                  </View>
                </Tap>
              </Tap>
            </Center>
          );
        }}
      />
      {job && (
        <Animated.View entering={FadeInDown.duration(180)} exiting={FadeOutDown.duration(160)} style={[s.job, { bottom: insets.bottom + 14 }]}>
          <View style={s.jobRow}>
            {!job.error && job.pct === null && <Spinner size={15} color={t.colors.accent} />}
            <Text style={[s.jobText, job.error && { color: t.colors.blocked }]} numberOfLines={2}>{job.label}</Text>
            {!job.error && job.pct !== null && <Text style={s.jobPct}>{Math.round(job.pct * 100)}%</Text>}
          </View>
          {!job.error && job.pct !== null && <View style={[s.jobBar, { width: `${Math.round(job.pct * 100)}%` }]} />}
        </Animated.View>
      )}
    </Screen>
  );
}
