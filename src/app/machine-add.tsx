// Add a machine to the host's herdr-core: authorize the host's key on it, then give its ssh target.
import { router } from "expo-router";
import { X } from "lucide-react-native";
import { useEffect, useState } from "react";
import { Platform, Text, View } from "react-native";
import { KeyboardAwareScrollView, KeyboardStickyView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Spinner } from "../ui/bits";
import { CopyBox } from "../ui/copy-box";
import * as haptics from "../ui/haptics";
import { Button, Center, Field, Header, IconButton, Screen } from "../ui/kit";
import { useSession } from "../ui/session-context";
import { GUTTER, font, themed, useTheme } from "../ui/theme";

const useStyles = themed((t) => ({
  note: { color: t.colors.muted, fontFamily: font.regular, fontSize: 14.5, lineHeight: 21, marginBottom: 14 },
  step: { color: t.colors.foreground, fontFamily: font.semibold, fontSize: 16, marginTop: 20, marginBottom: 6 },
  error: { color: t.colors.blocked, fontFamily: font.regular, fontSize: 13.5, lineHeight: 19, marginBottom: 12 },
  footer: { paddingHorizontal: GUTTER, paddingTop: 10, backgroundColor: t.colors.chrome, borderTopWidth: 1, borderTopColor: t.colors.border },
}));

export default function MachineAdd() {
  const s = useStyles();
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const session = useSession();
  const [key, setKey] = useState<string | null>(null);
  const [target, setTarget] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    session?.hubPublicKey().then(setKey, () => setKey(""));
  }, [session]);

  const add = async () => {
    if (!session || !target.trim()) return;
    setBusy(true);
    setError("");
    try {
      await session.machineAdd(target.trim(), name.trim() || undefined);
      haptics.success();
      router.back();
    } catch (e) {
      haptics.fail();
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen>
      <Header title="Add a machine" back={false} left={<IconButton icon={X} label="Close" color={t.colors.foreground} onPress={() => router.back()} />} />
      <KeyboardAwareScrollView bottomOffset={110} keyboardShouldPersistTaps="handled" keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"} contentContainerStyle={{ paddingHorizontal: GUTTER + 4, paddingTop: 16, paddingBottom: 28 }}>
        <Center>
          <Text style={s.note}>Your host reaches the other machines over SSH and runs herdr-core there. The phone never connects to them itself.</Text>
          <Text style={s.step}>1. Let the host in</Text>
          <Text style={s.note}>Add the host&apos;s public key to ~/.ssh/authorized_keys on the new machine.</Text>
          {key === null ? <View style={{ height: 60, justifyContent: "center" }}><Spinner size={18} color={t.colors.dim} /></View> : key ? <CopyBox label="The host's public key" text={key} /> : <Text style={s.error}>The host did not give its public key.</Text>}
          <Text style={s.step}>2. Where it is</Text>
          <Field label="SSH target" placeholder="user@host" value={target} onChangeText={setTarget} keyboardType="url" hint="As the host would type it after ssh. A name from its ~/.ssh/config works too." />
          <Field label="Name (optional)" placeholder="laptop" value={name} onChangeText={setName} />
          {!!error && <Text style={s.error} selectable>{error}</Text>}
          {busy && <Text style={[s.note, { color: t.colors.dim }]}>Connecting and installing herdr-core there. This can take a couple of minutes.</Text>}
        </Center>
      </KeyboardAwareScrollView>
      {/* the button rides on top of the keyboard, so it can always be reached (the safe-area gap is taken back while it is up) */}
      <KeyboardStickyView offset={{ closed: 0, opened: Math.max(insets.bottom, 12) - 10 }}>
        <View style={[s.footer, { paddingBottom: Math.max(insets.bottom, 12) }]}>
          <Center>
            <Button label="Add machine" onPress={add} busy={busy} disabled={!target.trim()} />
          </Center>
        </View>
      </KeyboardStickyView>
    </Screen>
  );
}
