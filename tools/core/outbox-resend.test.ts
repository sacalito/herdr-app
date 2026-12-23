// A message that never reached herdr-core is sent again, once, and only after the safe wait (RESEND_AFTER_MS). The clock
// is moved on for that, so these are apart from outbox-link.test.ts.
import { describe, expect, test } from "bun:test";
import { chatKey } from "../../src/ui/chat/key";
import { RESEND_AFTER_MS } from "../../src/ui/chat/outbox-logic";
import { ADDRESS, fakeHost, later, loadChat, until, wait } from "./fixtures/fake-agent";

const { store } = await loadChat();

/** A host whose first link loses terminal.send on its way up. */
async function open(id: string) {
  let lose = true;
  const h = fakeHost((l) => (l.onCall = (m) => !(lose && m === "terminal.send") || (lose = false)));
  await h.ready();
  const key = chatKey(id, ADDRESS);
  return { ...h, key, outs: () => store.outboxOf(key), say: (text: string) => void store.sendMessage(h.session, key, text) };
}

describe("lost on its way up", () => {
  test("a silent link is noticed in seconds; the message goes again once, in order; a slash command never does", async () => {
    const [a, b] = [await open("lost"), await open("slash")];
    const t0 = performance.now();
    a.say("one");
    b.say("/compact");
    await until(() => a.outs().length === 1 && a.outs()[0]!.state === "sending");
    a.say("two");
    await until(() => a.outs()[0]!.state === "unsure" && b.outs()[0]!.state === "unsure", 15_000);
    expect(performance.now() - t0).toBeLessThan(14_000); // not the 120 s of terminal.send
    // looked for, not there: too early to say
    await wait(4_000);
    expect([a.agent.sends, a.outs().map((o) => [o.state, !!o.ask])]).toEqual([0, [["unsure", false], ["waiting", false]]]);
    b.say("after the command"); // a command holds nobody
    await until(() => b.agent.got.length === 1, 10_000);
    const back = later(RESEND_AFTER_MS);
    await until(() => a.agent.got.length === 2, 25_000);
    await until(() => !!b.outs()[0]?.ask, 25_000);
    expect([a.agent.got, a.agent.sends]).toEqual([["one", "two"], 2]);
    expect(b.agent.got).toEqual(["after the command"]);
    a.session.close();
    b.session.close();
    back();
  }, 70_000);
});
