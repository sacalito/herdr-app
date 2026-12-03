// Hardening items 8 (key slots) and 9 (non-secrets in state files), with the Keychain and the file system
// faked in memory: storage.ts and profiles.ts run as they are.
/// <reference types="node" />
import * as bun from "bun:test";
import { join } from "node:path";

const { describe, expect, test } = bun;
const { mock } = bun as unknown as { mock: { module(path: string, factory: () => Record<string, unknown>): void } };
const ui = join(__dirname, "../../src/ui");

// --- the Keychain ---
const keychain = new Map<string, string>();
let failKeychainWrite: ((key: string) => boolean) | null = null;
let failKeychainRead = false;
mock.module("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1,
  canUseBiometricAuthentication: () => false,
  getItemAsync: async (k: string) => {
    if (failKeychainRead) throw new Error("User interaction is not allowed.");
    return keychain.get(k) ?? null;
  },
  setItemAsync: async (k: string, v: string) => {
    if (failKeychainWrite?.(k)) throw new Error("keychain write failed");
    keychain.set(k, v);
  },
  deleteItemAsync: async (k: string) => void keychain.delete(k),
}));
mock.module("expo-local-authentication", () => ({ SecurityLevel: { NONE: 0 }, getEnrolledLevelAsync: async () => 0, authenticateAsync: async () => ({ success: true }) }));
mock.module("react-native", () => ({ Platform: { OS: "ios" }, AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) } }));

// --- the file system ---
const files = new Map<string, string>();
let failFileWrite: ((uri: string) => boolean) | null = null;
const uriOf = (parts: unknown[]) => parts.map((p) => (typeof p === "string" ? p : (p as { uri: string }).uri)).join("/");
class Directory {
  uri: string;
  constructor(...parts: unknown[]) {
    this.uri = uriOf(parts);
  }
  get exists() {
    return true;
  }
  create() {}
  delete() {
    for (const k of [...files.keys()]) if (k.startsWith(`${this.uri}/`)) files.delete(k);
  }
}
class File {
  uri: string;
  constructor(...parts: unknown[]) {
    this.uri = uriOf(parts);
  }
  get exists() {
    return files.has(this.uri);
  }
  create() {
    files.set(this.uri, "");
  }
  textSync() {
    const v = files.get(this.uri);
    if (v === undefined) throw new Error("no file");
    return v;
  }
  writeSync(text: string) {
    if (failFileWrite?.(this.uri)) throw new Error("disk full");
    files.set(this.uri, text);
  }
  moveSync(to: File) {
    files.set(to.uri, this.textSync());
    files.delete(this.uri);
    this.uri = to.uri;
  }
  delete() {
    files.delete(this.uri);
  }
}
mock.module("expo-file-system", () => ({ Directory, File, Paths: { document: new Directory("doc"), cache: new Directory("cache") } }));

// --- what profiles.ts pulls in besides storage ---
mock.module(join(ui, "keygen"), () => ({ publicKeyOf: (k: string) => `ssh-ed25519 PUB-${k}` }));
mock.module(join(ui, "chat-copies"), () => ({ deleteChatCopies: () => {} }));
mock.module(join(ui, "snapshots"), () => ({ deleteSnapshot: () => {} }));
mock.module(join(ui, "files/io"), () => ({ deleteFileCache: () => {} }));

type Storage = typeof import("../../src/ui/storage");
type Profiles = typeof import("../../src/ui/profiles");
const load = async () => ({
  storage: (await import(join(ui, "storage"))) as Storage,
  profiles: (await import(join(ui, "profiles"))) as Profiles,
});

const stateFile = (key: string) => `doc/state/${key}.json`;
const profile = (id: string) => ({ id, name: id, host: "server-1", port: 22, user: "user", command: "hc connect", transport: "ssh" as const });

describe("non-secrets out of the Keychain (hardening item 9)", () => {
  test("an old Keychain item moves to its file on first read", async () => {
    const { storage } = await load();
    keychain.set("sacherd.old", JSON.stringify({ a: 1 }));
    expect(await storage.getJson("sacherd.old", null)).toEqual({ a: 1 });
    expect(files.get(stateFile("sacherd.old"))).toBe(JSON.stringify({ a: 1 }));
    expect(keychain.has("sacherd.old")).toBe(false);
    // from the file now
    expect(await storage.getJson("sacherd.old", null)).toEqual({ a: 1 });
  });

  test("a failed file write keeps the Keychain item (tried again next time)", async () => {
    const { storage } = await load();
    keychain.set("sacherd.keep", "[1,2]");
    failFileWrite = () => true;
    expect(await storage.getJson("sacherd.keep", [])).toEqual([]);
    expect(keychain.get("sacherd.keep")).toBe("[1,2]");
    failFileWrite = null;
    expect(await storage.getJson("sacherd.keep", [])).toEqual([1, 2]);
    expect(keychain.has("sacherd.keep")).toBe(false);
  });

  test("setJson writes the file and drops a stale Keychain copy; removeItem removes both", async () => {
    const { storage } = await load();
    keychain.set("sacherd.stale", '"old"');
    await storage.setJson("sacherd.stale", "new");
    expect(keychain.has("sacherd.stale")).toBe(false);
    expect(await storage.getJson("sacherd.stale", "")).toBe("new");
    await storage.removeItem("sacherd.stale");
    expect(files.has(stateFile("sacherd.stale"))).toBe(false);
    expect(await storage.getJson("sacherd.stale", "none")).toBe("none");
  });

  test("keys become distinct, safe file names", async () => {
    const { storage } = await load();
    await storage.setJson("sacherd.history.m1/1-2", 1);
    await storage.setJson("sacherd.history.m1_1-2", 2);
    expect(await storage.getJson("sacherd.history.m1/1-2", 0)).toBe(1);
    expect(await storage.getJson("sacherd.history.m1_1-2", 0)).toBe(2);
    for (const k of files.keys()) expect(k.split("/").pop()).toMatch(/^[A-Za-z0-9._-]+$/);
  });

  test("protected items stay in the Keychain", async () => {
    const { storage } = await load();
    await storage.setProtected("sacherd.secrets.x", "s3cret", "unlock");
    expect(keychain.get("sacherd.secrets.x")).toBe("s3cret");
    expect([...files.keys()].some((k) => k.includes("secrets"))).toBe(false);
  });
});

describe("replacing a host's key never loses the old one (hardening item 8)", () => {
  test("an older install (no slot, plain item, both in the Keychain) keeps working, then moves to slot 1", async () => {
    const { profiles } = await load();
    keychain.set("sacherd.profiles", JSON.stringify([profile("pa")]));
    keychain.set("sacherd.keymeta.pa", JSON.stringify({ protection: "none", publicKey: "ssh-ed25519 OLD" }));
    keychain.set("sacherd.secrets.pa", JSON.stringify({ privateKey: "OLDKEY" }));
    await profiles.loadProfiles();
    expect(profiles.profileById("pa")?.host).toBe("server-1");
    expect((await profiles.loadSecrets("pa")).privateKey).toBe("OLDKEY");

    await profiles.saveProfile(profile("pa"), { privateKey: "NEWKEY" });
    expect((await profiles.keyMeta("pa"))?.slot).toBe(1);
    expect(keychain.has("sacherd.secrets.pa")).toBe(false);
    expect(keychain.get("sacherd.secrets.pa.1")).toBe(JSON.stringify({ privateKey: "NEWKEY" }));
    expect((await profiles.loadSecrets("pa")).privateKey).toBe("NEWKEY");
    // non-secrets left the Keychain
    expect(keychain.has("sacherd.profiles")).toBe(false);
    expect(keychain.has("sacherd.keymeta.pa")).toBe(false);
  });

  test("a failed secret write leaves the old key, its meta and the list as they were", async () => {
    const { profiles } = await load();
    await profiles.saveProfile(profile("pb"), { privateKey: "K1" });
    const meta = await profiles.keyMeta("pb");
    failKeychainWrite = (k) => k.startsWith("sacherd.secrets.pb");
    await expect(profiles.saveProfile({ ...profile("pb"), host: "server-2" }, { privateKey: "K2" })).rejects.toThrow("keychain write failed");
    failKeychainWrite = null;
    expect(await profiles.keyMeta("pb")).toEqual(meta);
    expect((await profiles.loadSecrets("pb")).privateKey).toBe("K1");
    expect(profiles.profileById("pb")?.host).toBe("server-1");
    expect(files.get(stateFile("sacherd.profiles"))).not.toContain("server-2");
  });

  test("a failed meta write removes the new slot and keeps the old key", async () => {
    const { profiles } = await load();
    await profiles.saveProfile(profile("pc"), { privateKey: "K1" });
    const meta = await profiles.keyMeta("pc");
    failFileWrite = (uri) => uri.includes("keymeta.pc");
    await expect(profiles.saveProfile(profile("pc"), { privateKey: "K2" })).rejects.toThrow("disk full");
    failFileWrite = null;
    expect(await profiles.keyMeta("pc")).toEqual(meta);
    expect(keychain.has(`sacherd.secrets.pc.${(meta?.slot ?? 0) + 1}`)).toBe(false);
    expect((await profiles.loadSecrets("pc")).privateKey).toBe("K1");
  });

  test("a Keychain read that fails (phone locked) is a retryable failure, never 'gone' (2026-12-03)", async () => {
    const { profiles } = await load();
    await profiles.saveProfile(profile("pl"), { privateKey: "KEY" }, false);
    failKeychainRead = true;
    try {
      await profiles.loadSecrets("pl");
      throw new Error("should have thrown");
    } catch (e: any) {
      expect(e.kind).toBe("failed");
    } finally {
      failKeychainRead = false;
    }
    expect((await profiles.loadSecrets("pl")).privateKey).toBe("KEY");
  });

  test("deleting a profile removes its slot, meta and list entry", async () => {
    const { profiles } = await load();
    await profiles.saveProfile(profile("pd"), { privateKey: "K1" });
    await profiles.saveProfile(profile("pd"), { privateKey: "K2" });
    expect(keychain.has("sacherd.secrets.pd.1")).toBe(false);
    expect(keychain.has("sacherd.secrets.pd.2")).toBe(true);
    await profiles.deleteProfile("pd");
    expect([...keychain.keys()].some((k) => k.includes(".pd"))).toBe(false);
    expect(await profiles.keyMeta("pd")).toBeNull();
    expect(profiles.profileById("pd")).toBeUndefined();
  });
});
