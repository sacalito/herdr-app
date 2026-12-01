// Which notifications on the phone are over (src/core/push-clear.ts): the silent clear push and the in-app sweep.
import { describe, expect, test } from "bun:test";
import { overNow, readClear, sameAgent } from "../../src/core/push-clear";

const host = (coreId: string | null, agents: { address: string; status: string }[], o: { active?: boolean; state?: string; connected?: boolean } = {}) => ({
  active: o.active ?? true,
  session: { coreId, state: { kind: o.state ?? "connected" }, world: { connected: o.connected ?? true, agents, machines: [], spaces: [], panes: [] } } as any,
});

describe("readClear", () => {
  test("the task payload's dataString, only for kind clear", () => {
    expect(readClear({ data: { dataString: '{"kind":"clear","address":"t4","hub":"core-1"}' } })).toEqual({ address: "t4", hub: "core-1" });
    expect(readClear({ data: { dataString: '{"kind":"clear","address":"t4"}' } })).toEqual({ address: "t4" });
    expect(readClear({ data: { dataString: '{"kind":"blocked","address":"t4"}' } })).toBeNull();
    expect(readClear({ data: { dataString: "not json" } })).toBeNull();
    expect(readClear({ data: {} })).toBeNull();
    expect(readClear(null)).toBeNull();
  });
  test("same agent: address, and hub when both have one", () => {
    expect(sameAgent({ address: "t4", hub: "core-1" }, "t4", "core-1")).toBe(true);
    expect(sameAgent({ address: "t4", hub: "core-2" }, "t4", "core-1")).toBe(false);
    expect(sameAgent({ address: "t4" }, "t4", "core-1")).toBe(true);
    expect(sameAgent({ address: "t5", hub: "core-1" }, "t4", "core-1")).toBe(false);
  });
});

describe("overNow", () => {
  const n = (id: string, kind: string, address: string, hub?: string) => ({ id, data: { kind, address, ...(hub ? { hub } : {}) } });
  test("moved on, gone or on screen = over; still waiting = kept", () => {
    const hosts = [host("core-1", [{ address: "t1", status: "blocked" }, { address: "t2", status: "working" }, { address: "t3", status: "idle" }, { address: "t5", status: "done" }])];
    const shown = [n("a", "blocked", "t1", "core-1"), n("b", "blocked", "t2", "core-1"), n("c", "done", "t3", "core-1"), n("d", "done", "t4", "core-1"), n("e", "blocked", "t5", "core-1")];
    expect(overNow(shown, hosts, null)).toEqual(["b", "c", "d", "e"]);
    expect(overNow([n("a", "blocked", "t1", "core-1")], hosts, "t1")).toEqual(["a"]);
  });
  test("left alone: no live host for its hub, a host not connected, tests and our own reports", () => {
    expect(overNow([n("a", "blocked", "t1", "core-9")], [host("core-1", [])], null)).toEqual([]);
    expect(overNow([n("a", "blocked", "t1", "core-1")], [host("core-1", [], { state: "reconnecting" })], null)).toEqual([]);
    expect(overNow([n("a", "blocked", "t1", "core-1")], [host("core-1", [], { connected: false })], null)).toEqual([]);
    expect(overNow([{ id: "r", data: { address: "t1" } }], [host("core-1", [])], null)).toEqual([]);
  });
  test("on screen counts only on the active host", () => {
    const hosts = [host("core-1", [{ address: "t1", status: "blocked" }], { active: false }), host("core-2", [{ address: "t1", status: "blocked" }])];
    expect(overNow([n("a", "blocked", "t1", "core-1"), n("b", "blocked", "t1", "core-2")], hosts, "t1")).toEqual(["b"]);
  });
  test("no hub (older herdr-web): only when exactly one host has the agent", () => {
    const one = [host("core-1", [{ address: "t1", status: "working" }]), host("core-2", [])];
    expect(overNow([n("a", "blocked", "t1")], one, null)).toEqual(["a"]);
    const two = [host("core-1", [{ address: "t1", status: "working" }]), host("core-2", [{ address: "t1", status: "blocked" }])];
    expect(overNow([n("a", "blocked", "t1")], two, null)).toEqual([]);
  });
});
