// The native side (ios/*.swift, android/**/*.kt). Only index.ts uses this file.

import { NativeModule, requireOptionalNativeModule } from "expo";

export type NativeConnectOptions = {
  host: string;
  port: number;
  user: string;
  command: string;
  transport: "ssh" | "cloudflare";
  cfHostname: string | null;
  /** SHA256:... expected; null = accept any and report it */
  hostKey: string | null;
  privateKey: string;
  passphrase: string | null;
  cfClientId: string | null;
  cfClientSecret: string | null;
};

export type SacherdSshEvents = {
  /** stdout of the remote command, in order */
  onData: (e: { id: string; data: Uint8Array }) => void;
  /** sent once per connection, also after close() */
  onClose: (e: { id: string; reason: string }) => void;
  /** Esc pressed on the Mac while armed (setEscapeArmed) */
  onEscape: () => void;
  /** Cmd+T pressed on the Mac while armed (setNewTabArmed) */
  onNewTab: () => void;
};

declare class SacherdSshNative extends NativeModule<SacherdSshEvents> {
  /** resolves with the host key fingerprint once the command runs */
  connect(id: string, options: NativeConnectOptions): Promise<string>;
  write(id: string, data: Uint8Array): void;
  close(id: string): void;
  generateKey(comment: string): Promise<{ privateKey: string; publicKey: string }>;
  publicKeyOf(privateKey: string, passphrase: string | null): Promise<string>;
  /** iOS builds since 2026-12-03 only (check it exists) */
  setEscapeArmed?(on: boolean): void;
  /** iOS builds since 2026-12-04 only (check it exists) */
  setNewTabArmed?(on: boolean): void;
}

export default requireOptionalNativeModule<SacherdSshNative>("SacherdSsh");
