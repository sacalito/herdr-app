import { describe, expect, test } from "bun:test";
import { runLayout, type Caller, type Doc } from "../../src/core/layout";
import { isModOnlyTab, qualify } from "../../src/core/world-builder";
import type { World } from "../../src/core/contract";

/** In-memory hc: one versioned herdr-app document per machine, terminal.run / kill / rm / label logged. */
function fakeHc(docs: Record<string, Doc | null>, opts: { raceOnce?: string } = {}) {
  const versions: Record<string, number> = Object.fromEntries(Object.keys(docs).map((k) => [k, 1]));
  const log: string[] = [];
  let race = opts.raceOnce;
  let t = 10;
  const caller: Caller = {
    async call(method: string, p: any = {}): Promise<any> {
      const m = p.on ?? "";
      switch (method) {
        case "doc.get":
          return { value: structuredClone(docs[m] ?? null), version: versions[m] ?? 0 };
        case "doc.set":
          if (race === m) {
            // someone else writes in between, once
            race = undefined;
            versions[m]!++;
            docs[m]!.spaces.push({ id: "spOther", name: "other", tabs: [] } as any);
            throw new Error("version mismatch");
          }
          if (p.version !== (versions[m] ?? 0)) throw new Error("version mismatch");
          docs[m] = p.value;
          versions[m] = (versions[m] ?? 0) + 1;
          return { version: versions[m] };
        case "terminal.run":
          log.push(`run ${m} ${p.labels["herdr.space"]} ${p.cwd ?? ""}`);
          return { address: m ? `${m}/t${++t}` : `t${++t}` };
        default:
          log.push(`${method} ${p.terminal}`);
          return {};
      }
    },
  };
  return { caller, docs, log };
}

const leaf = (id: string, terminal: string) => ({ id, type: "block", content: { terminal } });
const doc = (): Doc => ({
  spaces: [
    { id: "sp1", name: "one", folder: "", extra: 1, tabs: [{ id: "tb1", name: "", root: { id: "tb1", type: "row", children: [leaf("p1", "t1"), leaf("p2", "t2")] } }, { id: "tb2", name: "b", root: { id: "tb2", type: "row", children: [leaf("p3", "t3")] } }] },
    { id: "sp2", name: "two", tabs: [{ id: "tb3", name: "", root: { id: "tb3", type: "row", children: [leaf("p4", "t4")] } }] },
  ],
  appField: "kept",
});
const world = { machines: [], spaces: [{ id: "srv/sp1", tabs: [{ id: "srv/tb1" }] }], panes: [{ id: "srv/t1", tab: "srv/tb1", path: "/home/user/app" }], agents: [], connected: true } as unknown as World;

describe("layout", () => {
  test("space.new and tab.new start labeled shells and keep unknown fields", async () => {
    const f = fakeHc({ srv: doc() });
    await runLayout(f.caller, { command: "space.new", args: { machine: "srv" } }, world);
    await runLayout(f.caller, { command: "tab.new", args: { space: "srv/sp1" } }, world);
    const d = f.docs.srv!;
    expect(d.appField).toBe("kept");
    expect(d.spaces[0]!.extra).toBe(1);
    expect(d.spaces.length).toBe(3);
    const made = d.spaces[2]!;
    expect(made.id.startsWith("sp")).toBe(true);
    expect(made.tabs[0]!.root.children![0]!.content!.terminal).toBe("t11");
    expect(d.spaces[0]!.tabs.length).toBe(3);
    expect(f.log).toEqual([`run srv ${made.id} `, "run srv sp1 /home/user/app"]);
  });

  test("tab.close kills its terminals; the last tab closes the space", async () => {
    const f = fakeHc({ srv: doc() });
    await runLayout(f.caller, { command: "tab.close", args: { id: "srv/tb3" } }, world);
    expect(f.docs.srv!.spaces.map((s) => s.id)).toEqual(["sp1"]);
    expect(f.log).toEqual(["terminal.kill srv/t4", "terminal.rm srv/t4"]);
  });

  test("renames, moves by index, pane swap, unread", async () => {
    const f = fakeHc({ "": doc() });
    await runLayout(f.caller, { command: "space.rename", args: { id: "sp2", name: "renamed" } }, world);
    await runLayout(f.caller, { command: "tab.rename", args: { id: "tb2", name: "logs" } }, world);
    await runLayout(f.caller, { command: "space.move", args: { id: "sp2", to: 0 } }, world);
    await runLayout(f.caller, { command: "tab.move", args: { id: "tb1", to: 5 } }, world);
    await runLayout(f.caller, { command: "pane.swap", args: { pane: "p1", target: "t2" } }, world);
    await runLayout(f.caller, { command: "agent.unread", args: { terminal: "t1" } }, world);
    const d = f.docs[""]!;
    expect(d.spaces.map((s) => [s.id, s.name])).toEqual([
      ["sp2", "renamed"],
      ["sp1", "one"],
    ]);
    expect(d.spaces[1]!.tabs.map((t) => [t.id, t.name])).toEqual([
      ["tb2", "logs"],
      ["tb1", ""],
    ]);
    expect(d.spaces[1]!.tabs[1]!.root.children!.map((n) => [n.id, n.content!.terminal])).toEqual([
      ["p2", "t2"],
      ["p1", "t1"],
    ]);
    expect(f.log).toEqual(["terminal.label t1"]);
  });

  test("compare-and-set: a write in between is applied again on the fresh document", async () => {
    const f = fakeHc({ srv: doc() }, { raceOnce: "srv" });
    await runLayout(f.caller, { command: "space.rename", args: { id: "srv/sp1", name: "x" } }, world);
    expect(f.docs.srv!.spaces.map((s) => s.name)).toEqual(["x", "two", "other"]);
  });

  test("desktop mod-only tabs are filtered out and mod split panes are omitted from terminal trees", () => {
    const modOnly = { id: "p1", type: "block", content: { mod: "sh-files" } };
    const termOnly = { id: "p2", type: "block", content: { terminal: "t1" } };
    const mixed = { id: "r1", type: "row", children: [termOnly, modOnly] };
    expect(isModOnlyTab(modOnly)).toBe(true);
    expect(isModOnlyTab({ id: "r0", type: "row", children: [modOnly] })).toBe(true);
    expect(isModOnlyTab(termOnly)).toBe(false);
    expect(isModOnlyTab(mixed)).toBe(false);
    expect(qualify(mixed, "srv")).toEqual({ id: "srv/p2", type: "block", weight: 1, terminal: "srv/t1" });
  });
});
