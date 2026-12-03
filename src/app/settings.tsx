// Settings as a page (phone, iPad). What it holds: src/ui/settings-body.tsx. On the desktop layout (Mac) the
// same body is a pop-up instead (src/ui/desktop/SettingsDialog.tsx).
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
