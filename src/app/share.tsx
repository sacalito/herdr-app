// Send to agent: something another app shared (text, a link, images, files) goes to the agent picked here.
// Text and links land in its message box, ready to edit and send; files are put beside its terminal first
// and their paths are added to the message.
import { File } from "expo-file-system";
import { router } from "expo-router";
import { FileText, Image as ImageIcon, Link2, Paperclip, Type, X } from "lucide-react-native";
import { useMemo, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { Status } from "../core/contract";
import { ProgramTile, Spinner, StatusMark } from "../ui/bits";
import { chatKey } from "../ui/chat/key";
import { getDraft, setDraft } from "../ui/drafts";
import { fileSize, quote } from "../ui/format";
import * as haptics from "../ui/haptics";
import { Button, Card, Center, Header, IconButton, Screen, SectionTitle, Tap } from "../ui/kit";
import { useNav } from "../ui/nav";
import { toast } from "../ui/overlay";
import { useHosts, type HostView } from "../ui/session-context";
import { dropShare, shareText, useSharedPayload } from "../ui/share";
import { GUTTER, alpha, font, themed, useTheme } from "../ui/theme";

const RANK: Record<Status, number> = { blocked: 3, working: 2, done: 1, idle: 0 };

const useStyles = themed((t) => ({
  what: { flexDirection: "row", alignItems: "flex-start", gap: 12, paddingHorizontal: 14, paddingVertical: 12 },
  whatText: { flex: 1, color: t.colors.foreground, fontFamily: font.regular, fontSize: 14.5, lineHeight: 20 },
  whatMeta: { color: t.colors.dim, fontFamily: font.regular, fontSize: 12.5, marginTop: 2 },
  link: { color: t.colors.accent, fontFamily: font.mono, fontSize: 12.5 },
  sep: { height: StyleSheet.hairlineWidth, backgroundColor: t.colors.border, marginLeft: 45 },
  agent: { flexDirection: "row", alignItems: "center", gap: 12, paddingLeft: 12, paddingRight: 14, paddingVertical: 10 },
  name: { color: t.colors.foreground, fontFamily: font.semibold, fontSize: 16, flexShrink: 1 },
  detail: { color: t.colors.muted, fontFamily: font.regular, fontSize: 14, marginTop: 2 },
  tag: { color: t.colors.dim, fontFamily: font.medium, fontSize: 11, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 5, backgroundColor: t.colors.hover, overflow: "hidden" },
  hostTag: { color: t.colors.accent, backgroundColor: alpha(t.colors.accent, 0.13), fontFamily: font.semibold },
  agentSep: { height: StyleSheet.hairlineWidth, backgroundColor: t.colors.border, marginLeft: 62 },
  note: { color: t.colors.dim, fontFamily: font.regular, fontSize: 14.5, lineHeight: 21, textAlign: "center", paddingHorizontal: 36, paddingTop: 60 },
  empty: { color: t.colors.dim, fontFamily: font.regular, fontSize: 14, lineHeight: 20, padding: 16 },
}));

export default function Share() {
  const s = useStyles();
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const hosts = useHosts();
  const nav = useNav();
  const payload = useSharedPayload();
  const [sending, setSending] = useState<string | null>(null);
  const multi = hosts.length > 1;
  const agents = useMemo(() => hosts.flatMap((host) => host.world.agents.map((agent) => ({ agent, host }))).sort((a, b) => RANK[b.agent.status] - RANK[a.agent.status] || b.agent.since - a.agent.since), [hosts]);

  const close = () => {
    dropShare();
    if (router.canGoBack()) router.back();
    else router.replace("/");
  };

  const send = async (host: HostView, address: string) => {
    if (!payload || sending) return;
    const key = `${host.profile.id}\n${address}`;
    setSending(key);
    try {
      // files first: each lands beside the agent's terminal, its path goes into the message
      const paths: string[] = [];
      for (const f of payload.files) paths.push(await host.session.put(address, f.name, await new File(f.path.startsWith("file:") ? f.path : `file://${f.path}`).bytes()));
      const text = [shareText(payload), paths.map(quote).join(" ")].filter(Boolean).join("\n");
      const draft = chatKey(host.profile.id, address);
      const now = getDraft(draft);
      setDraft(draft, now.trim() ? `${now.trimEnd()}\n${text}` : text);
      haptics.success();
      dropShare();
      if (router.canGoBack()) router.back();
      setTimeout(() => nav.pane(host.profile.id, address, "chat"), 0);
    } catch (e) {
      toast(`Send: ${e instanceof Error ? e.message : String(e)}`);
      setSending(null);
    }
  };

  const text = payload ? shareText(payload) : "";

  return (
    <Screen>
      <Header title="Send to agent" back={false} left={<IconButton icon={X} label="Close" color={t.colors.foreground} onPress={close} />} />
      {!payload ? (
        <View style={{ flex: 1 }}>
          <Text style={s.note}>Nothing to send. Share text, a link, a photo or a file to Sac Herd from another app, and pick the agent here.</Text>
          <Button label="Close" kind="ghost" small onPress={close} style={{ alignSelf: "center", marginTop: 18 }} />
        </View>
      ) : (
        <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + 32 }} showsVerticalScrollIndicator={false}>
          <Center>
            <SectionTitle>Sending</SectionTitle>
            <Card>
              {!!text && (
                <View style={s.what}>
                  {payload.url ? <Link2 size={19} color={t.colors.muted} /> : <Type size={19} color={t.colors.muted} />}
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={s.whatText} numberOfLines={4}>{payload.url && payload.title ? payload.title : text}</Text>
                    {!!payload.url && <Text style={[s.link, { marginTop: 3 }]} numberOfLines={1}>{payload.url}</Text>}
                  </View>
                </View>
              )}
              {payload.files.map((f, i) => (
                <View key={f.path}>
                  {(i > 0 || !!text) && <View style={s.sep} />}
                  <View style={[s.what, { alignItems: "center" }]}>
                    {f.mimeType.startsWith("image/") ? <ImageIcon size={19} color={t.colors.muted} /> : f.mimeType.startsWith("text/") ? <FileText size={19} color={t.colors.muted} /> : <Paperclip size={19} color={t.colors.muted} />}
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text style={s.whatText} numberOfLines={1}>{f.name}</Text>
                      <Text style={s.whatMeta}>{[f.size != null ? fileSize(f.size) : "", f.width && f.height ? `${f.width} × ${f.height}` : ""].filter(Boolean).join(" · ") || f.mimeType}</Text>
                    </View>
                  </View>
                </View>
              ))}
            </Card>

            <SectionTitle>To</SectionTitle>
            <Card>
              {agents.length === 0 && <Text style={s.empty}>{hosts.some((h) => h.world.connected) ? "No agent is running. Start one from Home, then share again." : "Not connected to a host yet."}</Text>}
              {agents.map(({ agent: a, host }, i) => {
                const key = `${host.profile.id}\n${a.address}`;
                return (
                  <View key={key}>
                    {i > 0 && <View style={s.agentSep} />}
                    <Tap style={s.agent} scale={0.985} disabled={!!sending && sending !== key} onPress={() => send(host, a.address)}>
                      <ProgramTile program={a.program} size={38} />
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
                          <Text style={s.name} numberOfLines={1}>{a.spaceName}</Text>
                          {multi && <Text style={[s.tag, s.hostTag]} numberOfLines={1}>{host.profile.name}</Text>}
                          {!!a.machine && <Text style={s.tag} numberOfLines={1}>{a.machine}</Text>}
                        </View>
                        <Text style={s.detail} numberOfLines={1}>{a.detail}</Text>
                      </View>
                      {sending === key ? <Spinner size={16} color={t.colors.accent} /> : <StatusMark status={a.status} />}
                    </Tap>
                  </View>
                );
              })}
            </Card>
            {payload.files.length > 0 && <Text style={[s.empty, { paddingHorizontal: GUTTER + 4, paddingTop: 10 }]}>Files are copied beside the agent&apos;s terminal; their paths are added to your message.</Text>}
          </Center>
        </ScrollView>
      )}
    </Screen>
  );
}
