// What the app is built from and under which license.
import { Linking, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Card, Center, Header, Row, Screen, SectionTitle, Separator } from "../ui/kit";
import { GUTTER, font, themed } from "../ui/theme";

const useStyles = themed((t) => ({
  text: { color: t.colors.muted, fontFamily: font.regular, fontSize: 13.5, lineHeight: 20, paddingHorizontal: GUTTER + 4, marginTop: 14 },
}));

const ITEMS: { name: string; license: string; url: string }[] = [
  { name: "Herdr themes, sounds and icon set", license: "Apache-2.0 · from the Herdr desktop app", url: "https://github.com/herdrdev/herdr-app" },
  { name: "Brand icons", license: "CC0 1.0 · Simple Icons", url: "https://simpleicons.org" },
  { name: "Lucide icons", license: "ISC", url: "https://lucide.dev" },
  { name: "Agent icons", license: "MIT · LobeHub icons", url: "https://github.com/lobehub/lobe-icons" },
  { name: "Geist", license: "SIL Open Font License 1.1", url: "https://vercel.com/font" },
  { name: "JetBrains Mono", license: "SIL Open Font License 1.1", url: "https://www.jetbrains.com/lp/mono/" },
  { name: "xterm.js", license: "MIT", url: "https://xtermjs.org" },
  { name: "Expo and React Native", license: "MIT", url: "https://expo.dev" },
  { name: "marked", license: "MIT", url: "https://marked.js.org" },
  { name: "TweetNaCl.js", license: "Unlicense", url: "https://tweetnacl.js.org" },
];

export default function Licenses() {
  const s = useStyles();
  const insets = useSafeAreaInsets();
  return (
    <Screen>
      <Header title="Licenses" />
      <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}>
        <Center>
          <Text style={s.text}>Sac Herd is open source under Apache-2.0. Brand and agent icons are their owners&apos; trademarks; the licenses below do not grant trademark rights.</Text>
          <SectionTitle>Built with</SectionTitle>
          <Card>
            {ITEMS.map((it, i) => (
              <View key={it.name}>
                {i > 0 && <Separator />}
                <Row title={it.name} subtitle={it.license} chevron onPress={() => Linking.openURL(it.url).catch(() => {})} />
              </View>
            ))}
          </Card>
          <Text style={s.text}>The full notices ship with the icons (assets/program-icons/LICENSES.md) and in the app&apos;s repository.</Text>
        </Center>
      </ScrollView>
    </Screen>
  );
}
