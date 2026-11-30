// A boxed piece of text to copy (a public key, an authorized_keys line): label, Copy, the text in mono.
import * as Clipboard from "expo-clipboard";
import { Check, Copy, Share as ShareIcon } from "lucide-react-native";
import { useState } from "react";
import { Platform, Share, StyleSheet, Text, View } from "react-native";
import * as haptics from "./haptics";
import { Tap } from "./kit";
import { font, radius, themed, useTheme } from "./theme";

const useStyles = themed((t) => ({
  box: { borderRadius: radius.md, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border, backgroundColor: t.colors.background, overflow: "hidden", marginBottom: 12 },
  head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingLeft: 12, paddingRight: 4, height: 40, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.colors.border, backgroundColor: t.colors.hover },
  label: { flex: 1, color: t.colors.muted, fontFamily: font.medium, fontSize: 12.5 },
  text: { color: t.colors.foreground, fontFamily: font.mono, fontSize: 12, lineHeight: 18, padding: 12 },
  btn: { flexDirection: "row", alignItems: "center", gap: 6, height: 32, paddingHorizontal: 10, borderRadius: 8 },
  btnText: { fontFamily: font.medium, fontSize: 13 },
}));

export function CopyBox({ label, text, share }: { label: string; text: string; /** also offer the share sheet */ share?: boolean }) {
  const s = useStyles();
  const t = useTheme();
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await Clipboard.setStringAsync(text);
    haptics.success();
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };
  return (
    <View style={s.box}>
      <View style={s.head}>
        <Text style={s.label} numberOfLines={1}>{label}</Text>
        {share && Platform.OS !== "web" && (
          <Tap style={s.btn} onPress={() => Share.share({ message: text }).catch(() => {})} accessibilityLabel={`Share ${label}`}>
            <ShareIcon size={15} color={t.colors.accent} />
            <Text style={[s.btnText, { color: t.colors.accent }]}>Share</Text>
          </Tap>
        )}
        <Tap style={s.btn} onPress={copy} haptic={false} accessibilityLabel={`Copy ${label}`}>
          {copied ? <Check size={15} color={t.colors.ansi2} /> : <Copy size={15} color={t.colors.accent} />}
          <Text style={[s.btnText, { color: copied ? t.colors.ansi2 : t.colors.accent }]}>{copied ? "Copied" : "Copy"}</Text>
        </Tap>
      </View>
      <Text style={s.text} selectable>{text}</Text>
    </View>
  );
}
