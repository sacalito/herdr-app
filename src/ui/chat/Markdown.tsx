// Markdown for assistant messages, drawn with native Text and View (no web view): headings, lists, quotes,
// tables, links, inline code, and code blocks in JetBrains Mono with a Copy button.
// Parsing is marked's lexer; drawing is ours, so it looks the same on iOS and Android.
import * as Clipboard from "expo-clipboard";
import { Check, Copy } from "lucide-react-native";
import { lexer, type Token, type Tokens } from "marked";
import { memo, useMemo, useState, type ReactNode } from "react";
import { Linking, ScrollView, StyleSheet, View, type TextStyle } from "react-native";
// On iOS a selectable <Text> only copies all of itself; this one is a UITextView: hold, drag the handles, Copy.
// Without `selectable` + `uiTextView` (and on Android) it is React Native's own Text.
import { UITextView as Text } from "@bsky.app/react-native-uitextview";
import * as haptics from "../haptics";
import { Tap } from "../kit";
import { font, themed, useTheme } from "../theme";
import { highlight } from "./highlight";

const useStyles = themed((t) => ({
  p: { color: t.colors.foreground, fontFamily: font.regular, fontSize: 16, lineHeight: 24.5 },
  block: { marginTop: 12 },
  headGap: { marginTop: 18 },
  h1: { color: t.colors.foreground, fontFamily: font.bold, fontSize: 22, lineHeight: 29, letterSpacing: -0.3 },
  h2: { color: t.colors.foreground, fontFamily: font.bold, fontSize: 19, lineHeight: 26, letterSpacing: -0.2 },
  h3: { color: t.colors.foreground, fontFamily: font.semibold, fontSize: 17, lineHeight: 24 },
  strong: { fontFamily: font.semibold },
  em: { fontStyle: "italic" },
  del: { textDecorationLine: "line-through", color: t.colors.muted },
  link: { color: t.colors.accent },
  code: { fontFamily: font.mono, fontSize: 14, color: t.light ? t.colors.ansi1 : t.colors.ansi3, backgroundColor: t.colors.hover },
  li: { flexDirection: "row", marginTop: 5 },
  list: { marginTop: 7 },
  bullet: { width: 22, color: t.colors.dim, fontFamily: font.medium, fontSize: 16, lineHeight: 24.5 },
  number: { minWidth: 24, paddingRight: 6, color: t.colors.dim, fontFamily: font.medium, fontSize: 15, lineHeight: 24.5, fontVariant: ["tabular-nums"] },
  quote: { borderLeftWidth: 3, borderLeftColor: t.colors.border, paddingLeft: 13 },
  hr: { height: StyleSheet.hairlineWidth, backgroundColor: t.colors.border, marginVertical: 6 },
  codeBox: { borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border, backgroundColor: t.colors.chrome, overflow: "hidden" },
  codeHead: { height: 36, flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingLeft: 13, paddingRight: 4, backgroundColor: t.colors.hover, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.colors.border },
  codeLang: { color: t.colors.dim, fontFamily: font.mono, fontSize: 12 },
  codeCopy: { flexDirection: "row", alignItems: "center", gap: 6, height: 30, paddingHorizontal: 9, borderRadius: 8 },
  codeCopyText: { fontFamily: font.medium, fontSize: 12.5 },
  codeText: { fontFamily: font.mono, fontSize: 13, lineHeight: 20,
    padding: 13, color: t.colors.terminal_foreground },
  table: { borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border, overflow: "hidden" },
  tr: { flexDirection: "row" },
  th: { backgroundColor: t.colors.hover },
  cell: { paddingHorizontal: 12, paddingVertical: 8, minWidth: 96, maxWidth: 240, borderRightWidth: StyleSheet.hairlineWidth, borderRightColor: t.colors.border },
  cellText: { color: t.colors.foreground, fontFamily: font.regular, fontSize: 14.5, lineHeight: 20 },
  check: { width: 16, height: 16, borderRadius: 5, borderWidth: 1.5, borderColor: t.colors.dim, alignItems: "center", justifyContent: "center", marginTop: 4, marginRight: 8 },
}));

type S = ReturnType<typeof useStyles>;

/** A code block: language, Copy, horizontal scroll, light highlighting. Also used by tool results. */
export const CodeBlock = memo(function CodeBlock({ code, lang = "", title, maxHeight, flat }: { code: string; lang?: string; title?: string; maxHeight?: number; flat?: boolean }) {
  const s = useStyles();
  const t = useTheme();
  const [copied, setCopied] = useState(false);
  const spans = useMemo(() => highlight(code, lang, t.colors), [code, lang, t]);
  const copy = async () => {
    await Clipboard.setStringAsync(code);
    haptics.success();
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  // Swiped both ways (2026-12-02: a tool's input could not be moved): the text is not selectable (on iOS a
  // selectable text takes the pan from the scroll views around it; Copy takes all of it), the lines scroll sideways,
  // and a capped block scrolls up and down inside the chat.
  const body = (
    <ScrollView horizontal nestedScrollEnabled directionalLockEnabled showsHorizontalScrollIndicator >
      <Text style={s.codeText}>
        {spans.map((sp, i) => (
          <Text key={i} style={sp.italic ? { color: sp.color, fontStyle: "italic" } : { color: sp.color }}>{sp.text}</Text>
        ))}
      </Text>
    </ScrollView>
  );
  return (
    <View style={[s.codeBox, flat && { borderRadius: 0, borderWidth: 0 }]}>
      <View style={s.codeHead}>
        <Text style={s.codeLang} numberOfLines={1}>{title ?? (lang || "code")}</Text>
        <Tap style={s.codeCopy} onPress={copy} haptic={false} accessibilityLabel="Copy code">
          {copied ? <Check size={14} color={t.colors.ansi2} /> : <Copy size={14} color={t.colors.muted} />}
          <Text style={[s.codeCopyText, { color: copied ? t.colors.ansi2 : t.colors.muted }]}>{copied ? "Copied" : "Copy"}</Text>
        </Tap>
      </View>
      {maxHeight ? <ScrollView style={{ maxHeight }} nestedScrollEnabled directionalLockEnabled showsVerticalScrollIndicator>{body}</ScrollView> : body}
    </View>
  );
});

function inline(tokens: Token[] | undefined, s: S, key = "i"): ReactNode[] {
  if (!tokens) return [];
  return tokens.map((tok, i) => {
    const k = `${key}${i}`;
    switch (tok.type) {
      case "strong":
        return <Text key={k} style={s.strong}>{inline((tok as Tokens.Strong).tokens, s, k)}</Text>;
      case "em":
        return <Text key={k} style={s.em}>{inline((tok as Tokens.Em).tokens, s, k)}</Text>;
      case "del":
        return <Text key={k} style={s.del}>{inline((tok as Tokens.Del).tokens, s, k)}</Text>;
      case "codespan":
        return <Text key={k} style={s.code}>{" "}{unescape((tok as Tokens.Codespan).text)}{" "}</Text>;
      case "br":
        return "\n";
      case "link": {
        const link = tok as Tokens.Link;
        return (
          <Text key={k} style={s.link} onPress={() => Linking.openURL(link.href).catch(() => {})} suppressHighlighting>
            {inline(link.tokens, s, k)}
          </Text>
        );
      }
      case "image":
        return <Text key={k} style={s.link}>{(tok as Tokens.Image).text || "image"}</Text>;
      case "text": {
        const tx = tok as Tokens.Text;
        return tx.tokens?.length ? <Text key={k}>{inline(tx.tokens, s, k)}</Text> : unescape(tx.text);
      }
      case "escape":
        return (tok as Tokens.Escape).text;
      default:
        return "raw" in tok ? tok.raw : "";
    }
  });
}

const ENTITIES: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'" };
const unescape = (text: string) => text.replace(/&(amp|lt|gt|quot|#39);/g, (m) => ENTITIES[m] ?? m);

function blocks(tokens: Token[], s: S, key: string, sel: boolean, textStyle?: TextStyle): ReactNode[] {
  const out: ReactNode[] = [];
  let first = true;
  tokens.forEach((tok, i) => {
    const k = `${key}${i}`;
    const gap = first ? undefined : s.block;
    let node: ReactNode = null;
    switch (tok.type) {
      case "space":
        return;
      case "heading": {
        const h = tok as Tokens.Heading;
        node = <Text key={k} style={[h.depth <= 1 ? s.h1 : h.depth === 2 ? s.h2 : s.h3, first ? undefined : s.headGap]} selectable={sel} uiTextView>{inline(h.tokens, s, k)}</Text>;
        break;
      }
      case "paragraph":
        node = <Text key={k} style={[s.p, textStyle, gap]} selectable={sel} uiTextView>{inline((tok as Tokens.Paragraph).tokens, s, k)}</Text>;
        break;
      case "text": {
        const tx = tok as Tokens.Text;
        node = <Text key={k} style={[s.p, textStyle, gap]} selectable={sel} uiTextView>{tx.tokens ? inline(tx.tokens, s, k) : unescape(tx.text)}</Text>;
        break;
      }
      case "code": {
        const c = tok as Tokens.Code;
        node = <View key={k} style={gap}><CodeBlock code={c.text} lang={(c.lang ?? "").split(/\s/)[0]} /></View>;
        break;
      }
      case "blockquote":
        node = <View key={k} style={[s.quote, gap]}>{blocks((tok as Tokens.Blockquote).tokens, s, k, sel, { color: s.del.color })}</View>;
        break;
      case "hr":
        node = <View key={k} style={[s.hr, gap]} />;
        break;
      case "list": {
        const list = tok as Tokens.List;
        const start = typeof list.start === "number" ? list.start : 1;
        node = (
          <View key={k} style={first ? undefined : s.list}>
            {list.items.map((item, n) => (
              <View key={n} style={s.li}>
                {item.task ? (
                  <View style={[s.check, item.checked && { backgroundColor: s.link.color, borderColor: s.link.color }]}>{item.checked && <Check size={11} color="#fff" strokeWidth={3} />}</View>
                ) : list.ordered ? (
                  <Text style={s.number}>{start + n}.</Text>
                ) : (
                  <Text style={s.bullet}>•</Text>
                )}
                <View style={{ flex: 1, minWidth: 0 }}>{blocks(item.tokens, s, `${k}-${n}-`, sel, textStyle)}</View>
              </View>
            ))}
          </View>
        );
        break;
      }
      case "table": {
        const tb = tok as Tokens.Table;
        const widths = tb.header.map((h, col) => Math.min(240, Math.max(96, 26 + 8.2 * Math.max(h.text.length, ...tb.rows.map((r) => r[col]?.text.length ?? 0)))));
        node = (
          <ScrollView key={k} horizontal showsHorizontalScrollIndicator={false} style={gap}>
            <View style={s.table}>
              <View style={[s.tr, s.th]}>
                {tb.header.map((h, n) => (
                  <View key={n} style={[s.cell, { width: widths[n] }]}><Text style={[s.cellText, s.strong]}>{inline(h.tokens, s, `${k}h${n}`)}</Text></View>
                ))}
              </View>
              {tb.rows.map((row, r) => (
                <View key={r} style={[s.tr, { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: s.cell.borderRightColor }]}>
                  {row.map((cell, n) => (
                    <View key={n} style={[s.cell, { width: widths[n] }]}><Text style={s.cellText} selectable={sel} uiTextView>{inline(cell.tokens, s, `${k}r${r}c${n}`)}</Text></View>
                  ))}
                </View>
              ))}
            </View>
          </ScrollView>
        );
        break;
      }
      case "html":
        node = <Text key={k} style={[s.p, gap]} selectable={sel} uiTextView>{(tok as Tokens.HTML).text.trim()}</Text>;
        break;
      default:
        node = "raw" in tok && tok.raw.trim() ? <Text key={k} style={[s.p, gap]} selectable={sel} uiTextView>{tok.raw}</Text> : null;
    }
    if (node) {
      out.push(node);
      first = false;
    }
  });
  return out;
}

// Parsed markdown is kept (by its text), so a message scrolled away and back, or re-rendered because a
// neighbour changed, is not parsed again. A streaming message changes its text every tick: only the latest
// few hundred are kept.
const lexed = new Map<string, Token[] | null>();
function lex(text: string): Token[] | null {
  const hit = lexed.get(text);
  if (hit !== undefined) return hit;
  let tokens: Token[] | null;
  try {
    tokens = lexer(text, { gfm: true, breaks: true });
  } catch {
    tokens = null;
  }
  if (lexed.size > 400) for (const k of [...lexed.keys()].slice(0, 100)) lexed.delete(k);
  lexed.set(text, tokens);
  return tokens;
}

export const Markdown = memo(function Markdown({ text, dim, selectable = false }: { text: string; dim?: boolean; /** let any part of the text be selected (off for the live preview, which changes under the finger) */ selectable?: boolean }) {
  const s = useStyles();
  const t = useTheme();
  const tokens = useMemo(() => lex(text), [text]);
  if (!tokens) return <Text style={s.p} selectable={selectable} uiTextView>{text}</Text>;
  return <View>{blocks(tokens, s, "b", selectable, dim ? { color: t.colors.muted, fontSize: 14.5, lineHeight: 22 } : undefined)}</View>;
});

