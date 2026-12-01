// The ONE place a session is made. Everything in the UI takes its HerdrSession from here
// (through session-context.tsx).
//
// Real profiles open createSession(profile, secrets, connect) with the native SSH module
// (modules/sacherd-ssh). The web preview has no native module: there every profile opens the mock
// (and Home says so). The demo profile always opens the mock.
import { Platform } from "react-native";
import { connect as sshConnect } from "../../modules/sacherd-ssh";
import { createSession } from "../core";
import type { Connect, HerdrSession, Profile, ProfileSecrets, SessionSnapshot } from "../core/contract";
import type { SessionOptions } from "../core";
import { createMockSession } from "../core/mock";
import { chatCopies } from "./chat-copies";
import { DEMO_PROFILE } from "./profiles";

let connect: Connect | null = Platform.OS === "web" ? null : sshConnect;

/** Gives the app its way to reach a host. Call once at start, before a profile is opened. */
export function setConnect(fn: Connect | null) {
  connect = fn;
}

/** false while real hosts are not wired yet: the UI says so instead of pretending. */
export const realSessionsWired = () => connect !== null;

/** createSession with the options the core takes since the instant start (a 3-argument core ignores them). */
type Create = (profile: Profile, secrets: ProfileSecrets, connect: Connect, opts?: SessionOptions) => HerdrSession;

/**
 * `snapshot` = what this profile looked like last time (snapshots.ts): the session paints it while it connects.
 * Its chats open from their copies on the phone (chat-copies.ts) and only read what is new.
 */
export function openSession(profile: Profile, secrets: ProfileSecrets, snapshot?: SessionSnapshot | null): HerdrSession {
  if (profile.id === DEMO_PROFILE.id || !connect) return createMockSession();
  return (createSession as Create)(profile, secrets, connect, { snapshot: snapshot ?? null, chatStore: chatCopies(profile.id) });
}
