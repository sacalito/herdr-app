// Getting to a pane, a space or a folder from anywhere. Each of them belongs to one host: its profile id
// rides in the route (`profile`), and that host is made the active one before the screen opens.
// On a wide window (iPad, a wide Stage Manager window) Home stays on the left as a sidebar, and what is
// picked there takes the place of what the right side shows instead of piling up on it.
import { router, useGlobalSearchParams, usePathname, type Href } from "expo-router";
import { useMemo } from "react";
import { useWindowDimensions } from "react-native";
import { isDesktop } from "./platform";
import { useSessionControl } from "./session-context";

/** Two columns from this window width up (and tall enough: a phone on its side stays one column). */
export const WIDE_MIN_WIDTH = 900;
const WIDE_MIN_HEIGHT = 520;

/** A Mac is always two columns, however small its window (the desktop layout, src/ui/desktop). */
export function useWide(): boolean {
  const { width, height } = useWindowDimensions();
  return isDesktop || (width >= WIDE_MIN_WIDTH && height >= WIDE_MIN_HEIGHT);
}

/** The sidebar's width for a window this wide (desktop: the Herdr desktop app's narrow one, and only the default: its edge is dragged). */
export const sidebarWidth = (width: number) => (isDesktop ? (width >= 1100 ? 288 : width >= 700 ? 268 : 232) : width >= 1280 ? 400 : width >= 1080 ? 372 : 340);

/** Desktop layout: how narrow and how wide the sidebar can be dragged in a window this wide. */
export const SIDEBAR_MIN = 200;
export const sidebarMax = (width: number) => Math.max(SIDEBAR_MIN, Math.round(width * 0.45));

export type NewAgentAt = { machine?: string | null; space?: string };

export function useNav() {
  const { focus } = useSessionControl();
  const wide = useWide();
  const path = usePathname();
  return useMemo(() => {
    // wide: the right side shows one thing picked in the sidebar at a time
    const show = (href: Href) => (wide && router.canDismiss() ? router.replace(href) : router.push(href));
    return {
      pane(profileId: string, address: string, view?: "chat" | "terminal") {
        focus(profileId);
        // desktop, a pane shown already: the same screen takes the new pane (no new screen, nothing slides in)
        if (isDesktop && path === "/pane") return void router.setParams({ address, profile: profileId, view });
        show({ pathname: "/pane", params: view ? { address, profile: profileId, view } : { address, profile: profileId } });
      },
      space(profileId: string, id: string) {
        focus(profileId);
        show({ pathname: "/space", params: { id, profile: profileId } });
      },
      files(profileId: string, address: string) {
        focus(profileId);
        show({ pathname: "/files", params: { address, profile: profileId } });
      },
      /** the "New agent" sheet; machine: null = the host itself, undefined = not picked yet */
      newAgent(profileId: string, at: NewAgentAt = {}) {
        focus(profileId);
        router.push({ pathname: "/agent-new", params: { profile: profileId, ...(at.space ? { space: at.space } : {}), ...(at.machine !== undefined ? { machine: at.machine ?? LOCAL } : {}) } });
      },
    };
  }, [focus, wide, path]);
}

/** How "the host itself" (machine null) is written in a route. */
export const LOCAL = "@host";

/** What the right side shows now, for the sidebar's highlight. */
export function useShown(): { profile?: string; address?: string; space?: string } {
  const path = usePathname();
  const params = useGlobalSearchParams<{ address?: string; id?: string; profile?: string }>();
  return useMemo(() => {
    if (path === "/pane" || path === "/files" || path === "/file") return { profile: params.profile, address: params.address };
    if (path === "/space") return { profile: params.profile, space: params.id };
    return {};
  }, [path, params.address, params.id, params.profile]);
}
