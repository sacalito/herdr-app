// The native side (ios/SacherdPasteModule.swift). Only index.ts uses this file.
import { NativeModule, requireOptionalNativeModule } from "expo";

export type SacherdPasteEvents = {
  /** the text box's Paste was chosen with only an image on the clipboard: PNG, base64 */
  onPasteImage: (e: { data: string; width: number; height: number }) => void;
};

declare class SacherdPasteNative extends NativeModule<SacherdPasteEvents> {}

export default requireOptionalNativeModule<SacherdPasteNative>("SacherdPaste");
