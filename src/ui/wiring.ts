// The ONE place a session is made. Everything in the UI takes its HerdrSession from here
// (through session-context.tsx).
//
// TODO(wiring): the native SSH connect (modules/sacherd-ssh) is not here yet. When it lands:
//   import { connect } from "../../modules/sacherd-ssh";
//   setConnect(connect);            // or assign `connect` below
// and real profiles open createSession(profile, secrets, connect). Until then every profile opens the mock
// (and Home says so). The demo profile always opens the mock.
import { createSession } from "../core";
import type { Connect, HerdrSession, Profile, ProfileSecrets } from "../core/contract";
import { createMockSession } from "../core/mock";
import { DEMO_PROFILE } from "./profiles";

let connect: Connect | null = null;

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
