// The ONE place a session is made. Everything in the UI takes its HerdrSession from here
// (through session-context.tsx).
//
// Real profiles open createSession(profile, secrets, connect) with the native SSH module
// (modules/sacherd-ssh). The web preview has no native module: there every profile opens the mock
// (and Home says so). The demo profile always opens the mock.
import { Platform } from "react-native";
import { connect as sshConnect } from "../../modules/sacherd-ssh";
import { createSession } from "../core";
import type { Connect, HerdrSession, Profile, ProfileSecrets } from "../core/contract";
import { createMockSession } from "../core/mock";
import { DEMO_PROFILE } from "./profiles";

let connect: Connect | null = Platform.OS === "web" ? null : sshConnect;

/** Gives the app its way to reach a host. Call once at start, before a profile is opened. */
export function setConnect(fn: Connect | null) {
  connect = fn;
}

/** false while real hosts are not wired yet: the UI says so instead of pretending. */
export const realSessionsWired = () => connect !== null;

export function openSession(profile: Profile, secrets: ProfileSecrets): HerdrSession {
  if (profile.id === DEMO_PROFILE.id || !connect) return createMockSession();
  return createSession(profile, secrets, connect);
}
