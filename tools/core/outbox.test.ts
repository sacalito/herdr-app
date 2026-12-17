import { describe, expect, test } from "bun:test";
import type { ChatMessage } from "../../src/core/contract";
import { chatKey, splitKey } from "../../src/ui/chat/key";
import { CLOCK_SLACK_MS, SEND_WINDOW_MS, failureOf, matches, revive, settle, stale, type Out } from "../../src/ui/chat/outbox-logic";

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
        out("s", "a", { state: "sending", time: now - 1000, sentAt: now - 1000, checking: true }),
        out("d", "b", { state: "sent" }),
        out("f", "c", { state: "failed" }),
        { id: 3 },
        null,
      ],
      now,
    );
    expect(back.map((o) => [o.id, o.state, o.checking])).toEqual([
      ["s", "unsure", undefined],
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
