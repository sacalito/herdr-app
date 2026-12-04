// Settings as a page. What it holds: src/ui/settings-body.tsx.
import { ScrollView } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Center, Header, Screen } from "../ui/kit";
import { SettingsBody } from "../ui/settings-body";

export default function Settings() {
  const insets = useSafeAreaInsets();
  return (
    <Screen>
      <Header title="Settings" />
      <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + 40 }} showsVerticalScrollIndicator={false}>
        <Center>
          <SettingsBody />
        </Center>
      </ScrollView>
    </Screen>
  );
}
