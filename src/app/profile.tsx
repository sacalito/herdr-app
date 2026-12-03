// Add or edit a host profile: where it is, how to reach it, and the SSH key (paste, pick a file, or make one here).
// Everything is kept on this phone only (profiles.ts); secrets in the Keychain / Keystore.
import * as Clipboard from "expo-clipboard";
import * as DocumentPicker from "expo-document-picker";
import { File, Paths } from "expo-file-system";
import { router, useLocalSearchParams } from "expo-router";
import { Check, ClipboardPaste, Copy, FileKey2, Fingerprint, KeyRound, ShieldCheck, Sparkles, X } from "lucide-react-native";
import { useEffect, useMemo, useState } from "react";
import { Platform, StyleSheet, Text, View } from "react-native";
import { KeyboardAwareScrollView, KeyboardStickyView } from "react-native-keyboard-controller";
import Animated, { FadeIn, FadeInDown, LinearTransition } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { DEFAULT_COMMAND, type Profile, type ProfileSecrets } from "../core/contract";
import * as haptics from "../ui/haptics";
import { authorizedKeysLine, generateKey, looksLikePrivateKey, publicKeyOf } from "../ui/keygen";
import { Button, Card, Center, Field, Header, Hint, IconButton, Row, Screen, Segmented } from "../ui/kit";
import { CopyBox } from "../ui/copy-box";
import { toast } from "../ui/overlay";
import { prefs, setPrefs } from "../ui/prefs";
import { blankProfile, keyMeta, loadSecrets, profileById, saveProfile, type KeyMeta } from "../ui/profiles";
import { ProtectedReadError, bestProtection, type Protection } from "../ui/storage";
import { useSessionControl } from "../ui/session-context";
import { GUTTER, alpha, font, radius, themed, useTheme } from "../ui/theme";

type KeyMode = "paste" | "file" | "generate";

const useStyles = themed((t) => ({
  section: { color: t.colors.foreground, fontFamily: font.semibold, fontSize: 19, letterSpacing: -0.2, marginTop: 26, marginBottom: 4 },
  sectionNote: { color: t.colors.dim, fontFamily: font.regular, fontSize: 13.5, lineHeight: 19, marginBottom: 14 },
  row: { flexDirection: "row", gap: 12 },
  saved: { flexDirection: "row", alignItems: "center", gap: 12, padding: 14, borderRadius: radius.md, backgroundColor: alpha(t.colors.ansi2, 0.1), borderWidth: StyleSheet.hairlineWidth, borderColor: alpha(t.colors.ansi2, 0.3), marginBottom: 12 },
  savedText: { color: t.colors.foreground, fontFamily: font.medium, fontSize: 14.5, flex: 1 },
  footer: { paddingHorizontal: GUTTER, paddingTop: 10, backgroundColor: t.colors.chrome, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.colors.border },
  warn: { color: t.colors.working, fontFamily: font.regular, fontSize: 12.5, lineHeight: 18, marginTop: 2, marginBottom: 12 },
}));

/** The Mac the app runs on, reached over SSH (Remote Login): an iPad app on a Mac cannot start a shell itself. */
function thisMac(): Profile {
  // the app's container sits in the user's home: /Users/<name>/Library/Containers/...
  const user = /\/Users\/([^/]+)\//.exec(decodeURIComponent(Paths.document.uri))?.[1] ?? "";
  return { ...blankProfile(), name: "This Mac", host: "127.0.0.1", user, command: "zsh -lc 'herdr-core connect'" };
}

export default function ProfileForm() {
  const s = useStyles();
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { id, preset } = useLocalSearchParams<{ id?: string; preset?: string }>();
  const existing = useMemo(() => (id ? profileById(id) : undefined), [id]);
  const { open, profile: active, locked } = useSessionControl();
  // sent here because this host's key can no longer be read: straight to a new key
  const keyGone = !!existing && locked?.profile.id === existing.id && locked.kind === "invalidated";

  const [p, setP] = useState<Profile>(() => existing ?? (preset === "this-mac" ? thisMac() : blankProfile()));
  const [port, setPort] = useState(String(p.port));
  const [keyMode, setKeyMode] = useState<KeyMode>("generate");
  const [replaceKey, setReplaceKey] = useState(!existing || keyGone);
  // editing a host whose key is gone (biometrics changed): straight to a new key
  useEffect(() => {
    if (existing) keyMeta(existing.id).then((m) => !m && setReplaceKey(true));
  }, [existing]);
  const [privateKey, setPrivateKey] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [publicKey, setPublicKey] = useState("");
  const [fileName, setFileName] = useState("");
  const [cfId, setCfId] = useState("");
  const [cfSecret, setCfSecret] = useState("");
  const [busy, setBusy] = useState(false);
  // the public half of the key already saved for this host (to copy or share again later)
  // (kept beside the key when it was saved, so showing it never asks to unlock the key)
  const [saved, setSaved] = useState<KeyMeta | null>(null);
  // ask Face ID / passcode before each read of this host's key (per host; off = no prompt on connect)
  const [askBio, setAskBio] = useState(true);
  useEffect(() => {
    if (existing)
      keyMeta(existing.id).then((m) => {
        setSaved(m);
        if (m) setAskBio(m.protection !== "none");
      });
  }, [existing]);
  const savedPublic = saved?.publicKey ?? null;
  const [guard, setGuard] = useState<Protection | null>(null);
  useEffect(() => {
    bestProtection().then(setGuard);
  }, []);
  // the public half of what was pasted or picked
  const importedPublic = useMemo(() => (keyMode !== "generate" && looksLikePrivateKey(privateKey) ? publicKeyOf(privateKey, "sacherd") : null), [keyMode, privateKey]);

  const set = (patch: Partial<Profile>) => setP((x) => ({ ...x, ...patch }));
  const command = p.command.trim() || DEFAULT_COMMAND;

  const pickFile = async () => {
    try {
      const r = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true, multiple: false });
      if (r.canceled || !r.assets[0]) return;
      const a = r.assets[0];
      const text = Platform.OS === "web" && a.file ? await a.file.text() : await new File(a.uri).text();
      if (!looksLikePrivateKey(text)) return toast("That file is not a private key");
      setPrivateKey(text);
      setPublicKey("");
      setFileName(a.name);
      haptics.success();
    } catch (e) {
      toast(`Could not read the file: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const pasteKey = async () => {
    const text = await Clipboard.getStringAsync();
    if (!looksLikePrivateKey(text)) return toast("The clipboard has no private key");
    setPrivateKey(text);
    setPublicKey("");
    haptics.success();
  };

  const generate = () => {
    const k = generateKey(`sacherd-${(p.name || "phone").toLowerCase().replace(/[^a-z0-9-]+/g, "-")}`);
    setPrivateKey(k.privateKey);
    setPublicKey(k.publicKey);
    setPassphrase("");
    haptics.success();
  };

  // the saved private key to the clipboard (asks Face ID / passcode like a connect does), wiped after a minute
  const copyPrivateKey = async () => {
    if (!existing) return;
    try {
      const key = (await loadSecrets(existing.id)).privateKey;
      if (!key) return toast("No private key is saved for this host");
      await Clipboard.setStringAsync(key);
      haptics.success();
      toast("Private key copied. The clipboard is cleared in 60 s", "ok");
      setTimeout(() => {
        Clipboard.getStringAsync()
          .then((now) => (now === key ? Clipboard.setStringAsync("") : undefined))
          .catch(() => {});
      }, 60_000);
    } catch (e) {
      if (e instanceof ProtectedReadError && e.kind === "invalidated") {
        setSaved(null);
        setReplaceKey(true);
      }
      toast(e instanceof Error ? e.message : String(e));
    }
  };

  const missing =
    !p.host.trim() ? "the host" : !p.user.trim() ? "the user" : !(Number(port) > 0 && Number(port) < 65536) ? "a port" : p.transport === "cloudflare" && !p.cfHostname?.trim() ? "the Cloudflare hostname" : replaceKey && !looksLikePrivateKey(privateKey) ? "an SSH key" : null;

  // the switch moved on a saved key: the key is written again under the new guard
  const guardChanged = !!existing && !!saved && !replaceKey && guard !== "none" && (saved.protection !== "none") !== askBio;

  const save = async () => {
    if (missing) return toast(`Add ${missing} first`);
    setBusy(true);
    try {
      const profile: Profile = { ...p, name: p.name.trim() || p.host.trim(), host: p.host.trim(), user: p.user.trim(), port: Number(port), command, cfHostname: p.transport === "cloudflare" ? p.cfHostname?.trim() : undefined };
      let secrets: ProfileSecrets | undefined;
      if (replaceKey || cfId || cfSecret || guardChanged) {
        // the saved secrets are only unlocked when part of them is being kept
        const keepsOld = existing && saved && (!replaceKey || (p.transport === "cloudflare" && (!cfId.trim() || !cfSecret.trim())));
        let old: ProfileSecrets = { privateKey: "" };
        if (keepsOld) {
          try {
            old = await loadSecrets(p.id);
          } catch (e) {
            if (e instanceof ProtectedReadError && e.kind === "invalidated") {
              setSaved(null);
              setReplaceKey(true);
              return toast(`${e.message} Add the key${p.transport === "cloudflare" ? " and the Cloudflare token" : ""} again.`);
            }
            return toast(e instanceof Error ? e.message : String(e));
          }
        }
        secrets = {
          ...old,
          ...(replaceKey ? { privateKey, passphrase: passphrase || undefined } : null),
          ...(cfId.trim() ? { cfClientId: cfId.trim() } : null),
          ...(cfSecret.trim() ? { cfClientSecret: cfSecret.trim() } : null),
        };
      }
      await saveProfile(profile, secrets, askBio);
      // This Mac sits next to the host already open: both stay connected (Hosts > Keep connected)
      if (!existing && preset === "this-mac") setPrefs({ keepConnected: [...new Set([...prefs().keepConnected, ...(active ? [active.id] : []), profile.id])] });
      haptics.success();
      if (!existing || active?.id === profile.id || locked?.profile.id === profile.id) {
        await open(profile);
        router.dismissTo("/");
      } else router.back();
    } catch (e) {
      toast(`Could not save: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen>
      <Header
        title={existing ? "Edit host" : "Add a host"}
        left={<IconButton icon={X} label="Close" color={t.colors.foreground} onPress={() => (router.canGoBack() ? router.back() : router.replace("/welcome"))} />}
        back={false}
      />
      <KeyboardAwareScrollView bottomOffset={110} keyboardShouldPersistTaps="handled" keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"} contentContainerStyle={{ paddingHorizontal: GUTTER + 4, paddingBottom: 28 }}>
        <Center>
          <Text style={[s.section, { marginTop: 18 }]}>Host</Text>
          <Text style={s.sectionNote}>The one machine that runs herdr-core. It reaches all your other machines for the app.</Text>
          <Field label="Name" placeholder="home" value={p.name} onChangeText={(name) => set({ name })} autoCapitalize="words" />
          <View style={s.row}>
            <View style={{ flex: 1 }}>
              <Field label="Host" placeholder="server-1 or herdr.example.com" value={p.host} onChangeText={(host) => set({ host })} keyboardType="url" />
            </View>
            <View style={{ width: 92 }}>
              <Field label="Port" placeholder="22" value={port} onChangeText={setPort} keyboardType="number-pad" />
            </View>
          </View>
          <Field label="User" placeholder="user" value={p.user} onChangeText={(user) => set({ user })} />
          <Field label="Command" placeholder={DEFAULT_COMMAND} value={p.command} onChangeText={(c) => set({ command: c })} mono hint="Runs on the host after login and speaks herdr-core's protocol. In Docker: docker exec -i herdr-web herdr-core connect" />

          <Text style={s.section}>How to reach it</Text>
          <Text style={s.sectionNote}>Plain SSH for your LAN or VPN. Cloudflare carries SSH inside a tunnel with an Access service token.</Text>
          <Segmented
            value={p.transport}
            onChange={(transport) => set({ transport })}
            options={[
              { value: "ssh", label: "Plain SSH" },
              { value: "cloudflare", label: "Cloudflare" },
            ]}
            style={{ marginBottom: 16 }}
          />
          {p.transport === "cloudflare" && (
            <Animated.View entering={FadeInDown.duration(220)}>
              <Field label="Tunnel hostname" placeholder="ssh.example.com" value={p.cfHostname ?? ""} onChangeText={(cfHostname) => set({ cfHostname })} keyboardType="url" />
              <Field label="Service token Client ID" placeholder={existing ? "Saved. Type to replace" : "xxxxxxxx.access"} value={cfId} onChangeText={setCfId} mono />
              <Field label="Service token Client Secret" placeholder={existing ? "Saved. Type to replace" : "Secret"} value={cfSecret} onChangeText={setCfSecret} secureTextEntry mono />
            </Animated.View>
          )}

          <Animated.View layout={LinearTransition.duration(200)}>
            <Text style={s.section}>SSH key</Text>
            <Text style={s.sectionNote}>The key this phone logs in with: make a new one here, or bring your own. It is stored in the {Platform.OS === "android" ? "Android Keystore" : "iOS Keychain"} and never leaves the phone.</Text>

            {!replaceKey ? (
              <>
                <View style={s.saved}>
                  <ShieldCheck size={20} color={t.colors.ansi2} />
                  <Text style={s.savedText}>{saved ? `A key is saved for this host${saved.protection === "biometric" ? ", behind Face ID or your fingerprint" : saved.protection === "passcode" ? ", behind the phone's passcode" : ""}` : "No key is saved for this host yet"}</Text>
                </View>
                {savedPublic && (
                  <>
                    <CopyBox label="Its public key" text={savedPublic} share />
                    <CopyBox label="Line for ~/.ssh/authorized_keys on the host" text={authorizedKeysLine(savedPublic, command)} share />
                  </>
                )}
                {saved && <Button label="Copy the private key" kind="ghost" small icon={Copy} onPress={copyPrivateKey} style={{ alignSelf: "flex-start", marginBottom: 8 }} />}
                <Button label="Replace the key" kind="ghost" small icon={KeyRound} onPress={() => setReplaceKey(true)} style={{ alignSelf: "flex-start" }} />
              </>
            ) : (
              <>
                <Segmented
                  value={keyMode}
                  onChange={(m) => {
                    setKeyMode(m);
                    setPrivateKey("");
                    setPublicKey("");
                    setFileName("");
                  }}
                  options={[
                    { value: "generate", label: "Generate" },
                    { value: "paste", label: "Paste mine" },
                    { value: "file", label: "From a file" },
                  ]}
                  style={{ marginBottom: 16 }}
                />

                {keyMode === "generate" &&
                  (publicKey ? (
                    <Animated.View entering={FadeIn.duration(220)}>
                      <CopyBox label="Line for ~/.ssh/authorized_keys on the host" text={authorizedKeysLine(publicKey, command)} share />
                      <CopyBox label="Public key" text={publicKey} share />
                      <Text style={s.warn}>The first line locks this key to the herdr-core API. That API can run commands on every machine added to it: treat the key like a root key.</Text>
                      <Button label="Make a different key" kind="plain" small onPress={generate} style={{ alignSelf: "flex-start", paddingHorizontal: 0 }} />
                    </Animated.View>
                  ) : (
                    <>
                      <Button label="Generate a key on this phone" kind="ghost" icon={Sparkles} onPress={generate} />
                      <Hint>Makes a new ed25519 key here and shows you the public half to add on the host.</Hint>
                    </>
                  ))}

                {keyMode === "paste" && (
                  <>
                    <Field placeholder={"-----BEGIN OPENSSH PRIVATE KEY-----\n…"} value={privateKey} onChangeText={setPrivateKey} multiline mono secureTextEntry={false} />
                    <Button label="Paste from the clipboard" kind="ghost" small icon={ClipboardPaste} onPress={pasteKey} style={{ alignSelf: "flex-start", marginTop: -4, marginBottom: 16 }} />
                  </>
                )}

                {keyMode === "file" && (
                  <>
                    <Button label={fileName ? `Picked: ${fileName}` : "Pick the key file"} kind="ghost" icon={fileName ? Check : FileKey2} onPress={pickFile} />
                    <Hint style={{ marginBottom: 16 }}>The private key file, like id_ed25519 (not the .pub one).</Hint>
                  </>
                )}

                {keyMode !== "generate" && <Field label="Passphrase (if the key has one)" placeholder="None" value={passphrase} onChangeText={setPassphrase} secureTextEntry />}
                {keyMode !== "generate" && looksLikePrivateKey(privateKey) && (
                  <Animated.View entering={FadeIn.duration(220)}>
                    {importedPublic ? (
                      <>
                        <CopyBox label="Its public key" text={importedPublic} share />
                        <CopyBox label="Line for ~/.ssh/authorized_keys on the host" text={authorizedKeysLine(importedPublic, command)} share />
                      </>
                    ) : (
                      <Hint style={{ marginTop: -6, marginBottom: 12 }}>Key imported. Its public half cannot be shown for this file format yet; it is the .pub file next to the key.</Hint>
                    )}
                  </Animated.View>
                )}
              </>
            )}
            {guard && guard !== "none" && (
              <Card style={{ marginTop: 14 }}>
                <Row
                  icon={Fingerprint}
                  title={guard === "biometric" ? (Platform.OS === "ios" ? "Ask Face ID on every connect" : "Ask the fingerprint on every connect") : "Ask the passcode on every connect"}
                  subtitle={askBio ? "On: the key is read only after you confirm it is you." : "Off: the key is read without asking. Anyone who can open this phone can connect."}
                  toggle={askBio}
                  onToggle={setAskBio}
                />
              </Card>
            )}
            {guard && (
              <Hint style={{ marginTop: 14 }}>
                {guard !== "none" && !askBio
                  ? "No prompt before this host's key is read. The key still stays in the Keychain on this phone only."
                  : guard === "biometric"
                  ? "Every connect asks Face ID or your fingerprint to read this key. If the phone's Face ID or fingerprints change, the key can no longer be read and must be imported again."
                  : guard === "passcode"
                    ? "This phone has no Face ID or fingerprint set up, so every connect asks for the phone's passcode instead."
                    : "This phone has no screen lock, so nothing can be asked before the key is read. Set a passcode and Face ID or a fingerprint, then save the key again."}
              </Hint>
            )}
          </Animated.View>
        </Center>
      </KeyboardAwareScrollView>
      {/* the button rides on top of the keyboard, so it can always be reached (the safe-area gap is taken back while it is up) */}
      <KeyboardStickyView offset={{ closed: 0, opened: Math.max(insets.bottom, 12) - 10 }}>
        <View style={[s.footer, { paddingBottom: Math.max(insets.bottom, 12) }]}>
          <Center>
            <Button label={existing ? "Save" : "Save and connect"} onPress={save} busy={busy} />
          </Center>
        </View>
      </KeyboardStickyView>
    </Screen>
  );
}
