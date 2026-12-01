// What a notification's buttons may do (src/core/push-answer.ts), on a fake session: nothing acts on the wrong
// hub, a question the agent moved past, or a prompt without a yes option.
import { describe, expect, test } from "bun:test";
import type { ChatPrompt, HerdrSession } from "../../src/core/contract";
import { answer, canAct, findHub, hostToOpen, MOVED_ON, OpenInstead, readAnswer, type Answer } from "../../src/core/push-answer";

const YES_NO: ChatPrompt = {
  question: "Run npm test?",
  options: [
    { label: "1. Yes", keys: ["1"] },
    { label: "2. Yes, and don't ask again", keys: ["2"] },
    { label: "3. No, and tell Claude what to do differently", keys: ["3"] },
  ],
  tellInsteadKeys: ["3"],
};

function fake(opts: { coreId?: string | null; status?: string; turn?: number; since?: number; prompt?: ChatPrompt | null; state?: string } = {}) {
  const did: string[] = [];
  const session = {
    coreId: opts.coreId === undefined ? "core-1" : opts.coreId,
    state: { kind: opts.state ?? "connected", version: "0.1.21" },
    world: {
      connected: true,
      machines: [],
      spaces: [],
      panes: [],
      agents: [{ address: "server-1/t7", status: opts.status ?? "blocked", since: opts.since ?? 1000, machine: "server-1" }],
    },
    turnOf: (a: string) => (a === "server-1/t7" ? (opts.turn ?? 4) : undefined),
    subscribe: () => () => {},
    wake: () => did.push("wake"),
    chat: () => ({
      prompt: opts.prompt === undefined ? YES_NO : opts.prompt,
      loading: false,
      subscribe: () => () => {},
      choose: async (i: number | null, text?: string) => void did.push(`choose ${i}${text ? ` ${text}` : ""}`),
    }),
    keys: async (_a: string, k: string[]) => void did.push(`keys ${k.join(" ")}`),
    send: async (_a: string, t: string) => void did.push(`send ${t}`),
  } as unknown as HerdrSession;
  return { session, did };
}

const push = (p: Partial<Answer> = {}): Answer => ({ action: "approve", address: "server-1/t7", hub: "core-1", turn: 4, since: 1000, kind: "blocked", at: Date.now(), ...p });

async function refused(p: Promise<unknown>): Promise<Error> {
  try {
    await p;
  } catch (e) {
    return e as Error;
  }
  throw new Error("expected a refusal");
}

describe("push buttons", () => {
  test("approve picks the yes option of the same question", async () => {
    const { session, did } = fake();
    await answer(session, push(), 50);
    expect(did.filter((d) => d !== "wake")).toEqual(["choose 0"]);
  });

  test("a stale turn is refused, nothing sent", async () => {
    const { session, did } = fake({ turn: 5 });
    expect((await refused(answer(session, push(), 50))).message).toBe(MOVED_ON);
    expect(did.filter((d) => d !== "wake")).toEqual([]);
  });

  test("a later Needs you in the same turn (other status time) is refused", async () => {
    const { session, did } = fake({ since: 2000 });
    expect((await refused(answer(session, push({ action: "deny" }), 50))).message).toBe(MOVED_ON);
    expect(did.filter((d) => d !== "wake")).toEqual([]);
  });

  test("not blocked any more is refused", async () => {
    const { session } = fake({ status: "working" });
    expect((await refused(answer(session, push(), 50))).message).toBe(MOVED_ON);
  });

  test("no yes option: the agent opens, never option 0", async () => {
    const { session, did } = fake({ prompt: { question: "Which?", options: [{ label: "1. Postgres", keys: ["1"] }, { label: "2. SQLite", keys: ["2"] }] } });
    const e = await refused(answer(session, push(), 50));
    expect(e).toBeInstanceOf(OpenInstead);
    expect(did.filter((d) => d !== "wake")).toEqual([]);
  });

  test("deny picks the no option that is not 'tell it instead', else esc", async () => {
    const a = fake({ prompt: { question: "?", options: [{ label: "1. Yes", keys: ["1"] }, { label: "2. No", keys: ["2"] }] } });
    await answer(a.session, push({ action: "deny" }), 50);
    expect(a.did.filter((d) => d !== "wake")).toEqual(["choose 1"]);
    const b = fake();
    await answer(b.session, push({ action: "deny" }), 50);
    expect(b.did.filter((d) => d !== "wake")).toEqual(["keys esc"]);
  });

  test("reply: to a prompt as 'do this instead'; to Done as a message only while that turn is the last", async () => {
    const a = fake();
    await answer(a.session, push({ action: "reply", text: "use bun" }), 50);
    expect(a.did.filter((d) => d !== "wake")).toEqual(["choose null use bun"]);
    const b = fake({ status: "done" });
    await answer(b.session, push({ action: "reply", kind: "done", text: "thanks" }), 50);
    expect(b.did.filter((d) => d !== "wake")).toEqual(["send thanks"]);
    const c = fake({ status: "working", turn: 5 });
    expect((await refused(answer(c.session, push({ action: "reply", kind: "done", text: "x" }), 50))).message).toBe(MOVED_ON);
    expect(c.did.filter((d) => d !== "wake")).toEqual([]);
  });

  test("no hub or no turn (older herdr-web): buttons only open", async () => {
    expect(canAct(push({ hub: undefined }))).toBe(false);
    expect(canAct(push({ turn: undefined }))).toBe(false);
    const { session, did } = fake();
    expect(await refused(answer(session, push({ turn: undefined }), 50))).toBeInstanceOf(OpenInstead);
    expect(did).toEqual([]);
  });

  test("too old (from delivery, not tap) is refused", async () => {
    const { session, did } = fake();
    expect((await refused(answer(session, push({ at: Date.now() - 10 * 60_000 }), 50))).message).toMatch(/too long ago/);
    expect(did).toEqual([]);
  });
});

describe("which host", () => {
  const host = (id: string, coreId: string | null, state = "connected", active = false) => ({ profile: { id }, session: fake({ coreId, state }).session, active });

  test("the hub's host only; a wrong hub finds none once every host is connected", async () => {
    const hosts = [host("a", "core-1", "connected", true), host("b", "core-2")];
    expect((await findHub(() => hosts, "core-2", 50, 5))?.profile.id).toBe("b");
    expect(await findHub(() => hosts, "core-9", 1000, 5)).toBeUndefined();
  });

  test("waits for a host still connecting", async () => {
    const late = host("b", null, "connecting");
    const hosts = [host("a", "core-1"), late];
    setTimeout(() => ((late.session as any).coreId = "core-2"), 20);
    expect((await findHub(() => hosts, "core-2", 1000, 5))?.profile.id).toBe("b");
  });

  test("plain open falls back to a host with the agent, then the active one", () => {
    const hosts = [host("a", "core-1", "connected", true), host("b", "core-2")];
    expect(hostToOpen(hosts, push({ hub: "core-2" }))?.profile.id).toBe("b");
    expect(hostToOpen(hosts, push({ hub: "core-9", profile: "b" }))?.profile.id).toBe("b");
    expect(hostToOpen(hosts, push({ hub: undefined }))?.profile.id).toBe("a");
  });
});

describe("reading a notification", () => {
  test("data + delivery date", () => {
    const a = readAnswer({ kind: "blocked", address: "server-1/t7", hub: "core-1", turn: 4, since: 1000 }, "approve", null, 1_800_000_000_000);
    expect(a).toEqual({ action: "approve", address: "server-1/t7", hub: "core-1", turn: 4, since: 1000, kind: "blocked", at: 1_800_000_000_000 });
    // seconds tolerated; numbers as strings tolerated
    expect(readAnswer({ address: "t1", turn: "3" }, "open", "", 1_800_000_000)).toEqual({ action: "open", address: "t1", turn: 3, at: 1_800_000_000_000 });
    expect(readAnswer({ kind: "done" }, "open", null, 1)).toBeNull();
    expect(readAnswer({ address: "t1" }, null, null, 1)).toBeNull();
  });
});
