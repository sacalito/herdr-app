import { describe, expect, test } from "bun:test";
import type { ChatMessage } from "../../src/core/contract";
import { chatKey, splitKey } from "../../src/ui/chat/key";
import { CLOCK_SLACK_MS, RESEND_AFTER_MS, SEND_WINDOW_MS, failureOf, holds, matches, mayStillLand, nextOut, revive, settle, stale, verdict, type Look, type Out } from "../../src/ui/chat/outbox-logic";

const T = 1_700_000_000_000;
const user = (id: string, text: string, time: number): ChatMessage => ({ id, role: "user", time, blocks: [{ kind: "text", text }] }) as ChatMessage;
const out = (id: string, text: string, extra: Partial<Out> = {}): Out => ({ id, text, time: T, sentAt: T, state: "sent", ...extra });

describe("chatKey", () => {
  test("same address on two hosts = two keys; splits back", () => {
    expect(chatKey("host-a", "t4")).not.toBe(chatKey("host-b", "t4"));
    expect(splitKey(chatKey("host-a", "m1/t4"))).toEqual({ profileId: "host-a", address: "m1/t4" });
  });
});

describe("reconcile", () => {
  test("full text, whitespace aside; a shared first part is not enough", () => {
    expect(matches(out("o", "fix the  build\nnow"), user("u", "fix the build now", T + 1000))).toBe(true);
    const long = "x".repeat(100);
    expect(matches(out("o", `${long} one`), user("u", `${long} two`, T + 1000))).toBe(false);
  });

  test("only messages written after it went out (15 s slack)", () => {
    expect(matches(out("o", "go"), user("u", "go", T - CLOCK_SLACK_MS + 1))).toBe(true);
    expect(matches(out("o", "go"), user("u", "go", T - CLOCK_SLACK_MS - 1))).toBe(false);
  });

  test("typed words match when the attachment paths became images", () => {
    const o = out("o", "look at this\n'/tmp/a.png'", { words: "look at this" });
    expect(matches(o, user("u", "look at this [Image #1]", T + 500))).toBe(true);
    expect(matches(o, user("u", "[Image #17]look at this", T + 500))).toBe(true);
  });

  test("attachments alone match a message that is only their images", () => {
    const o = out("o", "'/tmp/a.png'", { words: "" });
    expect(matches(o, user("u", "[Image #10]", T + 500))).toBe(true);
    expect(matches(o, { id: "u", role: "user", time: T + 500, blocks: [{ kind: "image", mediaType: "image/png" }] } as ChatMessage)).toBe(true);
    expect(matches(o, user("u", "something else [Image #10]", T + 500))).toBe(false);
    expect(matches(o, user("u", "", T + 500))).toBe(false);
  });

  test("a /clear drops what was delivered before it, not what is waiting or sent after", () => {
    const list = [out("old", "'/tmp/a.png'"), out("wait", "hi", { state: "waiting" }), out("new", "later", { sentAt: T + 9000, time: T + 9000 })];
    const r = settle(list, [user("c", "/clear", T + 5000)], new Set(), T + 10_000);
    expect(r.left.map((o) => o.id)).toEqual(["wait", "new"]);
    expect(r.expired).toBe(true);
  });

  test("the same text sent twice settles one entry per message", () => {
    const list = [out("a", "continue"), out("b", "continue", { sentAt: T + 2000, time: T + 2000 })];
    const first = settle(list, [user("m1", "continue", T + 100)], new Set(), T + 5000);
    expect(first.left.map((o) => o.id)).toEqual(["b"]);
    // the next pass: m1 is claimed, it cannot settle b too
    const again = settle(first.left, [user("m1", "continue", T + 100)], new Set(first.used), T + 5000);
    expect(again.left.map((o) => o.id)).toEqual(["b"]);
    const both = settle(first.left, [user("m1", "continue", T + 100), user("m2", "continue", T + 2100)], new Set(first.used), T + 5000);
    expect(both.left).toEqual([]);
  });

  test("delivered ones the transcript never shows go after an hour (a cleared chat)", () => {
    const list = [out("q", "trash it", { state: "queued" }), out("w", "hi", { state: "waiting" })];
    expect(settle(list, [], new Set(), T + 60_000)).toEqual({ left: list, used: [], expired: false });
    const later = settle(list, [], new Set(), T + 3600_001);
    expect([later.left.map((o) => o.id), later.expired]).toEqual([["w"], true]);
  });

  test("waiting ones never went out: never settled", () => {
    expect(settle([out("w", "hi", { state: "waiting" })], [user("u", "hi", T + 10)], new Set(), T + 5000).left.length).toBe(1);
  });
});

describe("send failures", () => {
  const hc = (kind: string, message: string) => Object.assign(new Error(message), { kind });
  test("nothing left the phone = waiting", () => {
    expect(failureOf(hc("closed", "not connected to herdr-core")).state).toBe("waiting");
    expect(failureOf(hc("closed", "hc connection is closed")).state).toBe("waiting");
    expect(failureOf(new Error("not connected")).state).toBe("waiting");
  });
  test("the link or the agent's box, before anything was typed = waiting; only the box says why", () => {
    expect(failureOf(hc("unsent", "hc terminal.attach timed out"))).toEqual({ state: "waiting" });
    expect(failureOf(hc("box", "the agent's input box is not on its screen"))).toEqual({ state: "waiting", error: "the agent's input box is not on its screen" });
  });
  test("timed out or link dropped on the way = unsure; refused = failed", () => {
    expect(failureOf(hc("timeout", "hc terminal.send timed out")).state).toBe("unsure");
    expect(failureOf(hc("closed", "socket reset")).state).toBe("unsure");
    expect(failureOf(hc("error", "no such terminal")).state).toBe("failed");
  });
});

describe("saved outbox", () => {
  test("cut off mid-send comes back unsure; old delivered and bad rows dropped", () => {
    const now = T + 2 * 3600_000;
    const back = revive(
      [
        out("s", "a", { state: "sending", time: now - 1000, sentAt: now - 1000 }),
        out("d", "b", { state: "sent" }),
        out("f", "c", { state: "failed" }),
        { id: 3 },
        null,
      ],
      now,
    );
    expect(back.map((o) => [o.id, o.state, o.lostAt])).toEqual([
      ["s", "unsure", now],
      ["f", "failed", undefined],
    ]);
    expect(revive("junk", now)).toEqual([]);
  });

  test("waiting longer than 10 minutes is never sent by itself", () => {
    const w = out("w", "hi", { state: "waiting", sentAt: undefined });
    expect(stale(w, T + SEND_WINDOW_MS - 1)).toBe(false);
    expect(stale(w, T + SEND_WINDOW_MS + 1)).toBe(true);
  });
});

describe("what may have arrived settles by itself", () => {
  const LOST = T + 1000;
  const SAFE = LOST + RESEND_AFTER_MS;
  const lost = (id: string, text: string, extra: Partial<Out> = {}) => out(id, text, { state: "unsure", lostAt: LOST, after: "m0", ...extra });
  const m0 = user("m0", "before", T - 60_000);
  const look = (extra: Partial<Look> = {}): Look => ({ text: "", box: "", messages: [m0], available: true, claimed: new Set(), working: false, ...extra });
  const queue = (...texts: string[]) => texts.map((t) => `❯ ${t}\n  ⎿  Queued · ctrl+enter to send now`).join("\n");
  const of = (o: Out, l: Partial<Look> = {}, now = SAFE, list = [o]) => verdict(o, list, look(l), now);

  test("not there: sent again only once hc can no longer be typing it", () => {
    const o = lost("a", "go on");
    expect(of(o, {}, SAFE - 1)).toBe("later");
    expect(of(o)).toBe("send");
    expect([mayStillLand(o, SAFE - 1), mayStillLand(o, SAFE)]).toEqual([true, false]);
    // hc: up to 60 s for a person's draft, then ~3 s of quiet
    expect(RESEND_AFTER_MS).toBeGreaterThan(63_000);
  });

  test("in the agent's queue on screen: queued, wrapped or cut too; another one's row is not it", () => {
    const o = lost("a", "please fix the build and then run every test");
    expect(of(o, { text: queue("please fix the build and\n  then run every test") }, LOST)).toBe("queued");
    expect(of(o, { text: queue("please fix the build and th…") }, LOST)).toBe("queued");
    expect(of(lost("a", "look\n'/tmp/a.png'", { words: "look" }), { text: queue("look [Image #2]") }, LOST)).toBe("queued");
    // somebody's: it may be ours, drawn in another way
    expect(of(o, { text: queue("[Pasted text #1 +20 lines]") })).toBe("later");
    // "continue" is queued once, and that one is an earlier entry
    const [first, second] = [out("1", "continue", { state: "queued" }), lost("2", "continue")];
    expect(of(second, { text: queue("continue") }, SAFE, [first, second])).toBe("send");
    expect(of(second, { text: queue("continue", "continue") }, SAFE, [first, second])).toBe("queued");
  });

  test("any doubt: not sent again by itself", () => {
    const o = lost("a", "go on");
    expect(of(o, { box: null })).toBe("later"); // a question covers the box and the queue
    expect(of(o, { messages: [m0, user("x", "something go on", T + 5)] })).toBe("ask"); // it may be this one, joined
    expect(of(o, { messages: [m0, user("x", "earlier one", T + 5)], claimed: new Set(["x"]) })).toBe("send");
    expect(of(o, { messages: [user("n", "hi", T + 5)] })).toBe("ask"); // another conversation
    expect(of(o, { available: false })).toBe("ask");
    expect(of(o, { box: undefined })).toBe("ask"); // not Claude Code
  });

  test("a slash command, or one older than 10 minutes, asks", () => {
    for (const c of ["/clear", "/compact", "/resume abc"]) expect(of(lost("c", c))).toBe("ask");
    const old = lost("o", "go on", { lostAt: T + SEND_WINDOW_MS });
    expect(of(old, {}, T + SEND_WINDOW_MS + RESEND_AFTER_MS)).toBe("ask");
    // Send again was tapped: it goes, unless it may be queued
    expect(of({ ...old, asked: true }, {}, T + SEND_WINDOW_MS + RESEND_AFTER_MS)).toBe("send");
    expect(of({ ...old, asked: true }, { box: null }, T + SEND_WINDOW_MS + RESEND_AFTER_MS)).toBe("ask");
  });

  test("in the order written; one that asks the person holds nobody", () => {
    const next = out("b", "second", { state: "waiting" });
    const o = lost("a", "first");
    expect(nextOut([o, next], T + 2000)?.id).toBe("a");
    expect(nextOut([{ ...o, ask: true }, next], T + 2000)?.id).toBe("b");
    expect(nextOut([lost("a", "/clear"), next], T + 2000)?.id).toBe("b");
    expect(nextOut([out("a", "x", { state: "failed" }), next], T + 2000)?.id).toBe("b");
    // an old one is still looked for, after the others
    const old = lost("a", "first", { time: T - SEND_WINDOW_MS });
    expect([holds(old, T + 2000), nextOut([old, next], T + 2000)?.id, nextOut([old], T + 2000)?.id]).toEqual([false, "b", "a"]);
  });
});
