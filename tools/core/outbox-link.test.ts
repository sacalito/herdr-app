// The outbox over a link that stalls and drops (src/ui/chat/store.ts, src/core/session.ts), on a fake agent.
// Each test has its own agent and link: they run side by side.
import { describe, expect, test } from "bun:test";
import { chatKey } from "../../src/ui/chat/key";
import { ADDRESS, fakeHost, loadChat, until, wait, type FakeLink } from "./fixtures/fake-agent";

const { store } = await loadChat();
type Out = import("../../src/ui/chat/outbox-logic").Out;

async function open(id: string, setup?: (l: FakeLink, n: number) => void) {
  const h = fakeHost(setup);
  await h.ready();
  const key = chatKey(id, ADDRESS);
  let list: Out[] = [];
  // what the hook in the chat reads
  const states = () => ((list = store.outboxOf(key)), list.map((o) => o.state));
  return { ...h, key, states, out: () => (states(), list[0]), say: (text: string) => void store.sendMessage(h.session, key, text), end: () => h.session.close() };
}

describe("a link that goes", () => {
  test.concurrent("dead before anything was typed: it waits, and goes once by itself on the next link", async () => {
    const c = await open("before");
    await wait(2_100); // nothing heard for a while: the link is asked first
    c.link().silent = true;
    const seen = new Set<string>();
    c.say("hello");
    await until(() => (seen.add(c.states().join()), c.states().join() === "sent"));
    expect(seen.has("unsure")).toBe(false);
    expect(c.links.length).toBe(2);
    expect([c.agent.got, c.agent.sends]).toEqual([["hello"], 1]);
    c.end();
  }, 20_000);

  test.concurrent("dropped after hc got it: found in the transcript, never sent twice, the next one after it", async () => {
    const c = await open("after");
    c.agent.quiet = 4_000; // hc types it long after the phone is gone
    c.say("first");
    await until(() => c.agent.sends === 1);
    c.say("second");
    c.link().drop();
    await until(() => c.states()[0] === "unsure");
    await until(() => c.links.length === 2);
    await wait(1_500);
    expect(c.states()).toEqual(["unsure", "waiting"]);
    expect(c.out()!.ask).toBe(undefined);
    await until(() => c.agent.got.length === 2, 25_000);
    expect([c.agent.got, c.agent.sends]).toEqual([["first", "second"], 2]);
    c.end();
  }, 40_000);

  test.concurrent("the agent is busy: found in its queue on screen", async () => {
    const c = await open("queue");
    c.agent.working = true;
    c.say("do this next");
    await until(() => c.agent.sends === 1);
    c.link().drop();
    await until(() => c.states().join() === "queued", 15_000);
    expect([c.agent.queue, c.agent.sends]).toEqual([["do this next"], 1]);
    c.end();
  }, 30_000);
});
