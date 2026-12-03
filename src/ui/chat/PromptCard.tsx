// What a blocked agent is waiting on: its question, WHAT it wants to do (the command, the diff, the plan),
// and one big button per choice. A press picks that option (feed.choose re-reads the screen first, so the
// keys are right). A question with several answers allowed: the options toggle, then Submit.
// Claude Code's sign-in screen: the link opens on the phone, the code is pasted back here.
import * as Clipboard from "expo-clipboard";
import { Check, ChevronDown, CircleHelp, Copy, ExternalLink, LogIn } from "lucide-react-native";
import { useState } from "react";
import { Linking, Platform, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import Animated, { FadeInDown, FadeOutDown } from "react-native-reanimated";
import type { ChatFeed, ChatPrompt, HerdrSession } from "../../core/contract";
import * as haptics from "../haptics";
import { Button, Tap } from "../kit";
import { toast } from "../overlay";
import { alpha, font, themed, useTheme } from "../theme";
import { CodeBlock, Markdown } from "./Markdown";
import { ToolDiff, editsOf, patchOf } from "./Tools";

const useStyles = themed((t) => ({
  card: { borderRadius: t.d(20, 10), borderWidth: 1, borderColor: alpha(t.colors.blocked, 0.5), backgroundColor: t.colors.popover, padding: t.d(13, 10), gap: t.d(9, 6), shadowColor: "#000", shadowOpacity: 0.3, shadowRadius: 18, shadowOffset: { width: 0, height: 8 }, elevation: 10 },
  head: { flexDirection: "row", alignItems: "center", gap: 7 },
  needs: { color: t.colors.blocked, fontFamily: font.semibold, fontSize: t.d(13, 12) },
  foldedQuestion: { flex: 1, color: t.colors.muted, fontFamily: font.regular, fontSize: 13.5 },
  question: { color: t.colors.foreground, fontFamily: font.semibold, fontSize: t.d(16.5, 14), lineHeight: t.d(23, 20) },
  detailBox: { borderRadius: 10, backgroundColor: t.colors.chrome, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border, paddingHorizontal: 12, paddingVertical: 10 },
  detail: { color: t.colors.terminal_foreground, fontFamily: font.mono, fontSize: t.d(13, 12.5), lineHeight: t.d(19, 18) },
  what: { borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border, backgroundColor: t.colors.chrome, overflow: "hidden" },
  whatNote: { color: t.colors.muted, fontFamily: font.regular, fontSize: 13, lineHeight: 18, paddingHorizontal: 12, paddingTop: 9 },
  option: { minHeight: t.d(46, 30), borderRadius: t.d(14, 7), flexDirection: "row", alignItems: "center", gap: t.d(12, 9), paddingHorizontal: t.d(12, 8), paddingVertical: t.d(8, 4) },
  key: { width: t.d(24, 20), height: t.d(24, 20), borderRadius: t.d(7, 5), alignItems: "center", justifyContent: "center" },
  keyText: { fontFamily: font.monoMedium, fontSize: t.d(12.5, 11.5) },
  optionText: { flex: 1, fontFamily: font.semibold, fontSize: t.d(15, 13), lineHeight: t.d(20, 18) },
  optionNote: { fontFamily: font.regular, fontSize: t.d(13, 12), lineHeight: t.d(18, 17) },
  note: { color: t.colors.muted, fontFamily: font.regular, fontSize: t.d(13.5, 12.5), lineHeight: t.d(19, 18) },
  codeRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  codeInput: { flex: 1, height: 46, borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border, backgroundColor: t.colors.chrome, paddingHorizontal: 12, color: t.colors.foreground, fontFamily: font.mono, fontSize: 14 },
}));

/** Claude Code's sign-in screen: open the link here, sign in, paste the code it shows back into the agent. */
function SignIn({ login, feed }: { login: NonNullable<ChatPrompt["login"]>; feed: ChatFeed }) {
  const s = useStyles();
  const t = useTheme();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const open = () => {
    haptics.bump();
    Linking.openURL(login.url).catch((e: unknown) => toast(`Open: ${e instanceof Error ? e.message : String(e)}`));
  };
  const copy = () => Clipboard.setStringAsync(login.url).then(() => toast("Link copied"), () => {});
  const send = async () => {
    const c = code.trim();
    if (!c || busy) return;
    haptics.bump();
    setBusy(true);
    try {
      // pasted + Enter, as typed at "Paste code here if prompted"
      await feed.choose(null, c);
      setCode("");
    } catch (e) {
      toast(`Sign in: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={{ gap: 8 }}>
      <Text style={s.note}>{login.code ? "Open the sign-in page, approve, then paste the code it shows here." : "Open the sign-in page and approve: the agent goes on by itself."}</Text>
      <View style={s.codeRow}>
        <Button label="Open the sign-in page" icon={ExternalLink} onPress={open} style={{ flex: 1, height: 46 }} />
        <Button label="Copy" icon={Copy} kind="ghost" onPress={copy} style={{ height: 46 }} />
      </View>
      {login.code && (
        <View style={s.codeRow}>
          <TextInput
            style={[s.codeInput, Platform.OS === "web" && ({ outlineStyle: "none" } as object)]}
            value={code}
            onChangeText={setCode}
            placeholder="Paste the code"
            placeholderTextColor={t.colors.dim}
            selectionColor={t.colors.accent}
            keyboardAppearance={t.light ? "light" : "dark"}
            autoCapitalize="none"
            autoCorrect={false}
            spellCheck={false}
            returnKeyType="send"
            onSubmitEditing={send}
            accessibilityLabel="Sign-in code"
          />
          <Button label="Send" icon={LogIn} kind="accent" busy={busy} disabled={!code.trim()} onPress={send} style={{ height: 46 }} />
        </View>
      )}
    </View>
  );
}

/** What the agent is asking to do, drawn from the pending tool call. */
function What({ prompt }: { prompt: ChatPrompt }) {
  const s = useStyles();
  const tool = prompt.tool;
  if (!tool) return null;
  const input = tool.input as Record<string, unknown> | null;
  const text = (k: string) => (input && typeof input[k] === "string" ? (input[k] as string) : "");
  let body = null;
  if (tool.name === "Bash" && text("command"))
    body = (
      <>
        {!!text("description") && <Text style={s.whatNote}>{text("description")}</Text>}
        <CodeBlock flat code={text("command")} lang="bash" title="command" maxHeight={150} />
      </>
    );
  else if (editsOf(tool).length || patchOf(tool)) body = <ScrollView style={{ maxHeight: 220 }} nestedScrollEnabled><ToolDiff tool={tool} max={120} /></ScrollView>;
  else if (text("plan"))
    body = (
      <ScrollView style={{ maxHeight: 260 }} contentContainerStyle={{ padding: 12 }} nestedScrollEnabled>
        <Markdown text={text("plan")} />
      </ScrollView>
    );
  else if (text("url") || text("query") || text("pattern") || text("file_path")) body = <CodeBlock flat code={text("url") || text("query") || text("pattern") || text("file_path")} title={tool.name} />;
  if (!body) return null;
  return <View style={s.what}>{body}</View>;
}

export function PromptCard({ prompt, feed, session, address }: { prompt: ChatPrompt; feed: ChatFeed; session: HerdrSession; address: string }) {
  const s = useStyles();
  const t = useTheme();
  const [sent, setSent] = useState<number | null>(null);
  // folded = one line, so the conversation above can be read before answering
  const [folded, setFolded] = useState(false);
  const [checked, setChecked] = useState<Set<number>>(new Set());
  const [question, ...rest] = prompt.question.split("\n");
  // the question's own extra lines repeat the command when the tool is shown: the tool view wins
  const detail = prompt.tool ? "" : rest.join("\n").trim();
  const multi = !!prompt.multiSelect;
  const firstYes = prompt.options.findIndex((o) => !/^(no\b|cancel|deny|reject)/i.test(o.label));

  const fail = (e: unknown) => toast(`Answer: ${e instanceof Error ? e.message : String(e)}`);

  const pick = async (i: number) => {
    haptics.bump();
    if (multi) {
      // toggles on the agent's own menu too, so what is checked here is what gets submitted
      setChecked((old) => {
        const next = new Set(old);
        if (!next.delete(i)) next.add(i);
        return next;
      });
      return feed.choose(i).catch(fail);
    }
    setSent(i);
    try {
      await feed.choose(i);
    } catch (e) {
      fail(e);
    } finally {
      setTimeout(() => setSent(null), 1200);
    }
  };

  const submit = async () => {
    haptics.bump();
    setSent(-1);
    try {
      await session.keys(address, prompt.submitKeys ?? ["enter"]);
    } catch (e) {
      fail(e);
    } finally {
      setTimeout(() => setSent(null), 1200);
    }
  };

  return (
    <Animated.View entering={FadeInDown.springify().damping(20).stiffness(220)} exiting={FadeOutDown.duration(160)} style={s.card}>
      <Tap style={s.head} onPress={() => setFolded((f) => !f)} scale={0.99} hitSlop={8} accessibilityLabel={folded ? "Show the choices" : "Hide the choices"}>
        <CircleHelp size={15} color={t.colors.blocked} strokeWidth={2.2} />
        <Text style={s.needs}>Needs you</Text>
        {folded && <Text style={s.foldedQuestion} numberOfLines={1}>{question}</Text>}
        <View style={{ flex: folded ? 0 : 1 }} />
        <ChevronDown size={18} color={t.colors.dim} style={{ transform: [{ rotate: folded ? "180deg" : "0deg" }] }} />
      </Tap>
      {!folded && <Text style={s.question}>{question}</Text>}
      {!folded && <What prompt={prompt} />}
      {!folded && prompt.login && <SignIn login={prompt.login} feed={feed} />}
      {!folded && !!detail && (
        <View style={s.detailBox}>
          <Text style={s.detail} selectable numberOfLines={5}>{detail}</Text>
        </View>
      )}
      {!folded && (
        <View style={{ gap: 7, marginTop: 2 }}>
          {prompt.options.map((o, i) => {
            const on = multi && checked.has(i);
            const no = /^(no\b|cancel|deny|reject)/i.test(o.label);
            // the big button: the first option that is not a no ("No, exit" can come first, as in the folder trust)
            const primary = !multi && !prompt.login && i === firstYes;
            const bg = primary ? t.colors.solid : on ? alpha(t.colors.accent, 0.14) : t.colors.hover;
            const fg = primary ? t.colors.solid_foreground : no ? t.colors.muted : t.colors.foreground;
            return (
              <Tap key={i} disabled={sent !== null} haptic={false} accessibilityRole={multi ? "checkbox" : "button"} accessibilityState={multi ? { checked: on } : undefined} style={[s.option, { backgroundColor: bg }, !primary && { borderWidth: StyleSheet.hairlineWidth, borderColor: on ? alpha(t.colors.accent, 0.6) : t.colors.border }, sent !== null && sent !== i && { opacity: 0.4 }]} onPress={() => pick(i)}>
                {multi ? (
                  <View style={[s.key, { borderWidth: 1.5, borderColor: on ? t.colors.accent : t.colors.dim, backgroundColor: on ? t.colors.accent : "transparent" }]}>{on && <Check size={14} color={t.colors.accent_foreground} strokeWidth={3.2} />}</View>
                ) : (
                  <View style={[s.key, { backgroundColor: primary ? alpha(t.colors.solid_foreground, 0.12) : t.colors.hover }]}>
                    <Text style={[s.keyText, { color: primary ? t.colors.solid_foreground : t.colors.dim }]}>{o.keys.length === 1 && o.keys[0]!.length === 1 ? o.keys[0] : i + 1}</Text>
                  </View>
                )}
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={[s.optionText, { color: fg }]}>{o.label}</Text>
                  {!!o.description && <Text style={[s.optionNote, { color: primary ? alpha(t.colors.solid_foreground, 0.7) : t.colors.muted }]}>{o.description}</Text>}
                </View>
              </Tap>
            );
          })}
          {multi && (
            <Tap disabled={sent !== null || checked.size === 0} haptic={false} style={[s.option, { backgroundColor: t.colors.solid, justifyContent: "center" }]} onPress={submit} accessibilityLabel="Submit the answers">
              <Text style={{ color: t.colors.solid_foreground, fontFamily: font.semibold, fontSize: 15 }}>{checked.size ? `Submit ${checked.size} ${checked.size === 1 ? "answer" : "answers"}` : "Pick one or more"}</Text>
            </Tap>
          )}
        </View>
      )}
    </Animated.View>
  );
}
