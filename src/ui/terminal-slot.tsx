// The ONE import of the terminal. The pane screen draws <TerminalSlot />; this file hands it to
// src/terminal's <TerminalView> with the app's theme, fonts, saved font size and the image paste.
// (The web preview uses terminal-slot.web.tsx: a WebView does not exist there.)
import { useCallback, useEffect, useRef } from "react";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { HerdrSession } from "../core/contract";
import { TerminalView, type TerminalHandle } from "../terminal";
import { clipboardImage } from "./chat/attach";
import { takeTerminalInserts, useTerminalInserts } from "./drafts";
import { toast } from "./overlay";
import { setPrefs, usePrefs } from "./prefs";
import { font, useTheme } from "./theme";

export function TerminalSlot({ address, session, active }: { address: string; session: HerdrSession; active: boolean }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { termFontSize, haptics } = usePrefs();
  const term = useRef<TerminalHandle>(null);

  // Paste with an image on the clipboard: send it beside the terminal, type its path (no Enter)
  const pasteImage = useCallback(async () => {
    const img = await clipboardImage();
    if (!img) return null;
    try {
      return await session.put(address, img.name, img.bytes);
    } catch (e) {
      toast(`Paste: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    }
  }, [session, address]);

  // paths queued by other screens (Files > "Insert path into the terminal")
  const queued = useTerminalInserts(address);
  useEffect(() => {
    if (!active || !queued) return;
    const id = setTimeout(() => {
      for (const path of takeTerminalInserts(address)) term.current?.insertPath(path);
    }, 400);
    return () => clearTimeout(id);
  }, [active, queued, address]);

  return (
    <TerminalView
      ref={term}
      session={session}
      address={address}
      active={active}
      colors={t.colors}
      fontSize={termFontSize}
      onFontSizeChange={(size, final) => final && setPrefs({ termFontSize: size })}
      onPasteImage={pasteImage}
      bottomInset={insets.bottom}
      keyFont={font.monoMedium}
      haptics={haptics}
      style={{ flex: 1 }}
    />
  );
}
