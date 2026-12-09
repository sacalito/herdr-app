// Terminal file link handler for Sac Herd: clicking a file path in a terminal opens it in a
// Sac Herd file tab (or pop-up, per Settings > Look > Open files in), local or remote.
import { spaces, panes, updates, layoutOptions, run, openOverlay, fileRun } from "herdr";
import { base, join, whereOf, direct, goArgv, parseGo, fileOpenMode, findOpenFileTab, stripLinkCoords } from "./logic.js";

export async function handleLink(click) {
  const link = click?.link, source = click?.source;
  if (!link || link.kind !== "file") return "pass";
  const machine = source?.machine ?? null;
  const where = whereOf(machine, Boolean(updates()?.hub));
  const candidate = direct(where) && link.path ? link.path : stripLinkCoords(link.raw ?? "");
  if (!candidate) return "pass";
  const r = await fileRun(goArgv(candidate, source?.cwd || "~"), where).catch(() => null);
  const hit = r?.code === 0 ? parseGo(r.stdout) : null;
  // Let folders and missing paths fall back to the OS opener.
  if (!hit?.file) return "pass";
  const path = join(hit.folder, hit.file);

  if (fileOpenMode(layoutOptions()) === "popup") {
    const on = where.on ? where.on : where.core ? "the hub" : null;
    openOverlay({
      mod: "sh-files", kind: "window", frame: "none", width: 1, height: 1, at: { x: 0, y: 0 },
      props: { viewer: { path, where, on } },
    });
    return "handled";
  }

  const allSpaces = spaces(), allPanes = panes();
  const spaceId = source?.space ?? allSpaces.find(s => s.active)?.id ?? null;
  const existing = findOpenFileTab(allSpaces, allPanes, spaceId, path);
  if (existing) {
    run("tab.select", { id: existing.tab });
    run("pane.focus", { pane: existing.pane });
  } else {
    run("tab.new", {
      name: base(path),
      ...(spaceId ? { space: spaceId } : {}),
      mod: "sh-files",
      props: { file: path },
    });
  }
  return "handled";
}
