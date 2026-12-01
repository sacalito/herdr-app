// One file from a machine: text, image, PDF, video or audio shown here; anything else offers Download.
// The file is read once, piece by piece, straight into the app's cache; the viewers, Download and Save to folder
// all use that copy (no bytes held in memory). Leaving the screen stops a download in progress.
import { useAudioPlayer, useAudioPlayerStatus } from "expo-audio";
import { File } from "expo-file-system";
import { Image } from "expo-image";
import { router, useLocalSearchParams } from "expo-router";
import { useVideoPlayer, VideoView } from "expo-video";
import { Download, Eye, File as FileIcon, FolderInput, MessageSquareText, Pause, Play, Share2 } from "lucide-react-native";
import { useEffect, useRef, useState } from "react";
import { Platform, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WebView } from "react-native-webview";
import { Spinner } from "../ui/bits";
import { CodeBlock, Markdown } from "../ui/chat/Markdown";
import { chatKey } from "../ui/chat/key";
import { insertIntoDraft } from "../ui/drafts";
import { DownloadStopped, fetchFile, kindOf, readText, saveToFolder, savedFolderName, shareFile, type FileKind } from "../ui/files/io";
import { baseName, fileSize, quote } from "../ui/format";
import * as haptics from "../ui/haptics";
import { Button, Header, IconButton, Screen, Tap } from "../ui/kit";
import { sheet, toast } from "../ui/overlay";
import { useSessionControl, useWorld } from "../ui/session-context";
import { font, themed, useTheme } from "../ui/theme";

const useStyles = themed((t) => ({
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 32, gap: 12 },
  pct: { color: t.colors.muted, fontFamily: font.mono, fontSize: 13 },
  name: { color: t.colors.foreground, fontFamily: font.semibold, fontSize: 17, textAlign: "center" },
  meta: { color: t.colors.dim, fontFamily: font.regular, fontSize: 13.5, textAlign: "center" },
  error: { color: t.colors.blocked, fontFamily: font.regular, fontSize: 14.5, lineHeight: 21, textAlign: "center" },
  bigIcon: { width: 76, height: 76, borderRadius: 24, backgroundColor: t.colors.hover, borderWidth: 1, borderColor: t.colors.border, alignItems: "center", justifyContent: "center" },
  playBtn: { width: 72, height: 72, borderRadius: 36, backgroundColor: t.colors.solid, alignItems: "center", justifyContent: "center" },
  time: { color: t.colors.muted, fontFamily: font.mono, fontSize: 13 },
}));

const mmss = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;

function Video({ uri }: { uri: string }) {
  const player = useVideoPlayer(uri);
  return <VideoView player={player} style={{ flex: 1 }} contentFit="contain" nativeControls />;
}

function Audio({ uri, name }: { uri: string; name: string }) {
  const s = useStyles();
  const t = useTheme();
  const player = useAudioPlayer(uri);
  const status = useAudioPlayerStatus(player);
  return (
    <View style={s.center}>
      <Text style={s.name}>{name}</Text>
      <Tap
        style={s.playBtn}
        onPress={() => {
          if (status.playing) return player.pause();
          if (status.duration && status.currentTime >= status.duration - 0.1) player.seekTo(0).catch(() => {});
          player.play();
        }}
        accessibilityLabel={status.playing ? "Pause" : "Play"}
      >
        {status.playing ? <Pause size={28} color={t.colors.solid_foreground} fill={t.colors.solid_foreground} /> : <Play size={28} color={t.colors.solid_foreground} fill={t.colors.solid_foreground} style={{ marginLeft: 4 }} />}
      </Tap>
      <Text style={s.time}>{mmss(status.currentTime || 0)} / {mmss(status.duration || 0)}</Text>
    </View>
  );
}

export default function FileScreen() {
  const s = useStyles();
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { session, profile } = useSessionControl();
  const profileId = profile?.id ?? "none";
  const world = useWorld();
  const params = useLocalSearchParams<{ machine?: string; path: string; size?: string; address?: string }>();
  const machine = params.machine || null;
  const path = params.path;
  const name = baseName(path);
  const size = Number(params.size ?? 0);
  const [kind, setKind] = useState<FileKind>(() => kindOf(name, size));
  const [progress, setProgress] = useState(0);
  const [uri, setUri] = useState<string | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [getting, setGetting] = useState(false);
  const isAgent = world.agents.some((a) => a.address === params.address);
  // set when the screen is left: stops a Download still running
  const left = useRef({ aborted: false });
  // the cached copy Download got (a file shown here has it in uri)
  const got = useRef<string | null>(null);
  useEffect(() => {
    const flag = { aborted: false };
    left.current = flag;
    return () => {
      flag.aborted = true;
    };
  }, []);

  useEffect(() => {
    if (!session) return;
    const stop = { aborted: false };
    // nothing to show for "other": it is fetched only when Download is pressed
    if (kindOf(name, size) === "other") return;
    fetchFile(session, { profile: profileId, machine, path, size: size || undefined, stop, onProgress: (p) => !stop.aborted && setProgress(p) })
      .then(async (cached) => {
        if (stop.aborted) return;
        if (kindOf(name, size) === "text") {
          const body = await readText(cached);
          if (stop.aborted) return;
          if (body === null) setKind("other");
          else setText(body);
        }
        setUri(cached);
      })
      .catch((e) => !stop.aborted && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      stop.aborted = true;
    };
  }, [session, profileId, machine, path, name, size]);

  if (!session) return null;

  const deliver = async (how: "save" | "choose" | "share") => {
    try {
      haptics.bump();
      let cached = uri ?? got.current;
      if (!cached) {
        const stop = left.current;
        setGetting(true);
        cached = await fetchFile(session, { profile: profileId, machine, path, size: size || undefined, stop, onProgress: (p) => !stop.aborted && setProgress(p) });
        if (stop.aborted) return;
        got.current = cached;
        setGetting(false);
      }
      if (how === "share") return await shareFile(name, cached);
      const done = await saveToFolder(name, cached, how === "choose");
      if (done) {
        haptics.success();
        toast(done, "ok");
      }
    } catch (e) {
      if (e instanceof DownloadStopped) return;
      setGetting(false);
      toast(`Download: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  const download = () => {
    const folder = savedFolderName();
    sheet({
      title: name,
      message: fileSize(size),
      actions: [
        { label: folder ? `Save to ${folder}` : "Save to a folder", icon: Download, onPress: () => void deliver("save") },
        ...(folder ? [{ label: "Choose another folder", icon: FolderInput, onPress: () => void deliver("choose") }] : []),
        { label: "Share", icon: Share2, onPress: () => void deliver("share") },
      ],
    });
  };

  const preview = () => uri && new File(uri).preview().catch(() => deliver("share"));

  let body = null;
  if (error) body = <View style={s.center}><Text style={s.error}>{error}</Text></View>;
  else if (kind === "other")
    body = (
      <View style={s.center}>
        <View style={s.bigIcon}><FileIcon size={32} color={t.colors.muted} strokeWidth={1.6} /></View>
        <Text style={s.name}>{name}</Text>
        <Text style={s.meta}>{fileSize(size)} · No preview for this kind of file</Text>
        <Button label="Download" icon={Download} onPress={download} style={{ marginTop: 10, alignSelf: "stretch" }} />
        {getting && <Text style={s.pct}>{Math.round(progress * 100)}% of {fileSize(size)}</Text>}
      </View>
    );
  else if (!uri)
    body = (
      <View style={s.center}>
        <Spinner size={22} color={t.colors.dim} />
        {size > 256 * 1024 && <Text style={s.pct}>{Math.round(progress * 100)}% of {fileSize(size)}</Text>}
      </View>
    );
  else if (kind === "text" && /\.(md|markdown)$/i.test(name))
    body = (
      <ScrollView contentContainerStyle={{ padding: 18, paddingBottom: insets.bottom + 28 }}>
        <Markdown text={text ?? ""} selectable />
      </ScrollView>
    );
  else if (kind === "text")
    body = (
      <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + 20 }}>
        <CodeBlock flat code={text ?? ""} lang={(/\.([a-z0-9]+)$/i.exec(name)?.[1] ?? "").toLowerCase()} title={`${fileSize(size)} · ${(text ?? "").split("\n").length} lines`} />
      </ScrollView>
    );
  else if (kind === "image") body = <Image source={{ uri }} style={{ flex: 1 }} contentFit="contain" transition={150} />;
  else if (kind === "video") body = <Video uri={uri} />;
  else if (kind === "audio") body = <Audio uri={uri} name={name} />;
  else if (kind === "pdf")
    body =
      Platform.OS === "ios" ? (
        <WebView source={{ uri }} originWhitelist={["file://*"]} allowingReadAccessToURL={uri} style={{ flex: 1, backgroundColor: t.colors.background }} />
      ) : Platform.OS === "web" ? (
        <View style={s.center}><Button label="Open the PDF" icon={Eye} onPress={() => globalThis.open?.(uri, "_blank")} /></View>
      ) : (
        <View style={s.center}>
          <View style={s.bigIcon}><FileIcon size={32} color={t.colors.muted} strokeWidth={1.6} /></View>
          <Text style={s.name}>{name}</Text>
          <Text style={s.meta}>{fileSize(size)}</Text>
          <Button label="Open" icon={Eye} onPress={preview} style={{ marginTop: 10, alignSelf: "stretch" }} />
        </View>
      );

  return (
    <Screen tone={kind === "text" && !/\.(md|markdown)$/i.test(name) ? "chrome" : "background"}>
      <Header
        title={name}
        subtitle={`${machine ? `${machine}:` : ""}${path}`}
        right={
          <>
            {!!params.address && isAgent && (
              <IconButton
                icon={MessageSquareText}
                size={20}
                label="Put its path in the message"
                onPress={() => {
                  insertIntoDraft(chatKey(profileId, params.address!), quote(path));
                  haptics.success();
                  router.dismissTo({ pathname: "/pane", params: { address: params.address!, view: "chat" } });
                }}
              />
            )}
            <IconButton icon={Download} size={20} label="Download" onPress={download} color={t.colors.foreground} />
          </>
        }
      />
      {body}
    </Screen>
  );
}
