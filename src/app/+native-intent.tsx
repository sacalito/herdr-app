// Links that open the app from outside, turned into routes:
//   sacherd://pane/<terminal address>   (a push notification's link)  -> the pane screen
//   the share extension's URL (targets/share.ts)                       -> Home; the root then opens "Send to agent"
import { redirectSystemPath as shareRedirect } from "../../targets/share";

export function redirectSystemPath(event: { path: string; initial: boolean }): string {
  try {
    const path = shareRedirect(event);
    // the address may hold a slash (server-1/t7), so it cannot be a path segment of a route
    const m = /^(?:[a-z][\w+.-]*:\/\/)?\/?pane\/([^?#]+)(?:\?([^#]*))?/i.exec(path);
    if (!m) return path;
    const query = new URLSearchParams(m[2] ?? "");
    query.set("address", decodeURIComponent(m[1]!));
    return `/pane?${query.toString()}`;
  } catch {
    return "/";
  }
}
