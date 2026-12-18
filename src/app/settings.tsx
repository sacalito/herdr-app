// Settings as a page. What it holds: src/ui/settings-body.tsx.
import { useLocalSearchParams } from "expo-router";
import { useRef, type ComponentRef } from "react";
import { ScrollView } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Center, Header, Screen } from "../ui/kit";
import { SettingsBody } from "../ui/settings-body";

export default function Settings() {
  const insets = useSafeAreaInsets();
  // ?update=1: opened from a "Sac Herd update ready" notification: down to About > Check for updates, checked at once
  const update = useLocalSearchParams<{ update?: string }>().update === "1";
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const scrolled = useRef(false);
  return (
    <Screen>
      <Header title="Settings" />
      <ScrollView
        ref={scroll}
        onContentSizeChange={() => {
          if (!update || scrolled.current) return;
          scrolled.current = true;
          setTimeout(() => scroll.current?.scrollToEnd({ animated: true }), 250);
        }}
        contentContainerStyle={{ paddingBottom: insets.bottom + 40 }} showsVerticalScrollIndicator={false}>
        <Center>
          <SettingsBody checkNow={update} />
        </Center>
      </ScrollView>
    </Screen>
  );
}
