// Paste an image from the text box's own menu (long press -> Paste), iOS. The text views offer Paste only for
// text; the native side adds it for an image and sends the image here. Builds without it: nothing happens.
import Native from "./src/SacherdPasteModule";

/** Calls `on` with the PNG (base64) each time the text box's Paste is chosen for an image. Returns the unsubscribe. */
export function onPasteImage(on: (base64: string) => void): () => void {
  if (!Native) return () => {};
  const sub = Native.addListener("onPasteImage", (e) => on(e.data));
  return () => sub.remove();
}
