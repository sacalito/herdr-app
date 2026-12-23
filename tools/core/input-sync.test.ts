// The draft and the agent's box over a weak link (src/ui/chat/input-sync.ts, src/core/box.ts), on a fake agent.
// Each test has its own agent and link: they run side by side (most of the time is waiting).
import { describe, expect, test } from "bun:test";
import { boxEdit, clearKeys, fromBox } from "../../src/core/input";
import { chatKey } from "../../src/ui/chat/key";
import { ADDRESS, fakeHost, loadChat, until, wait } from "./fixtures/fake-agent";

const { sync, drafts } = await loadChat();

/** A chat on screen, its box followed live. */
async function open(id: string, lag = 0) {
  const h = fakeHost((l) => (l.lag = lag));
  await h.ready();
  const key = chatKey(id, ADDRESS);
  const feed = h.session.chat(ADDRESS);
  feed.watch(true);
  const stop = sync.startSync(h.session, feed, ADDRESS, key);
  await until(() => feed.typed === "");
  const type = (text: string) => (drafts.setDraft(key, text), sync.draftTyped(key));
  return { ...h, key, feed, type, draft: () => drafts.getDraft(key), end: () => (stop(), feed.close(), h.session.close()) };
}

describe("rules", () => {
  test("an edit is built on what we typed only when the screen agrees", () => {
    expect(boxEdit("herdr app", "herdr app ", "herdr app ip")).toEqual(["ip"]);
    expect(boxEdit("herdr app ip", "herdr", "herdr app ip")).toEqual([]);
    expect(boxEdit("herdr app ip", "herdr", "herdr app iphone")).toEqual([clearKeys("herdr app ip"), "herdr app iphone"]);
    expect(boxEdit("", "herdr", "herdr app")).toEqual(["herdr app"]);
  });
  test("the box becomes the draft only over a draft it is known to have held", () => {
    expect(fromBox("fix it", "", "", true, false)).toBe("take");
    expect(fromBox("fix it now", "fix it", "fix it", true, false)).toBe("take");
    expect(fromBox("", "fix it", "fix it", true, false)).toBe("take"); // sent or cleared in the terminal
    expect(fromBox("fix", "fix it", "fix it", false, false)).toBe("keep"); // the screen is behind our own write
    expect(fromBox("fix", "fix it", "fix", true, false)).toBe("keep"); // the box never had all of it
    expect(fromBox("fi", "fix it", "fix", true, true)).toBe("keep"); // a write cut off half way
    expect(fromBox("", "fix it", "fix it", true, true)).toBe("keep"); // the chat just opened
    expect(fromBox("fix  it", "fix it", "", true, false)).toBe("same");
  });
});

describe("over a lagging link", () => {
  test.concurrent("a draft typed on while the screen is behind is never typed twice (2026-12-22)", async () => {
    const c = await open("lag", 350);
    const text = "herdr app iphone the send now button should be ctrl enter not ctrl b";
    for (const n of [12, 36, 58, text.length]) {
      c.type(text.slice(0, n));
      await wait(700);
    }
    await until(() => c.agent.box === text, 20_000);
    for (const b of c.agent.boxes) expect(text.startsWith(b)).toBe(true);
    await wait(2_500);
    expect(c.draft()).toBe(text);
    expect(c.agent.box).toBe(text);
    // Enter alone sends what the box really holds
    await c.session.send(ADDRESS, text);
    expect([c.agent.got, c.agent.sends, c.agent.pressed]).toEqual([[text], 0, ["enter"]]);
    c.end();
  }, 40_000);
});

describe("a link that goes", () => {
  test.concurrent("a write that was lost: the draft stays, the next key reads the box again", async () => {
    const c = await open("lost");
    c.type("one two");
    await until(() => c.agent.box === "one two");
    c.link().silent = true;
    c.type("one two three");
    await wait(600);
    c.link().drop();
    // typed on the machine meanwhile, half of something
    c.agent.box = "one two th";
    await until(() => c.links.length === 2 && c.feed.typed === "one two th", 10_000);
    await wait(1_600);
    c.agent.changed();
    expect(c.draft()).toBe("one two three");
    c.type("one two three four");
    await until(() => c.agent.box === "one two three four");
    c.end();
  }, 20_000);

  test.concurrent("not connected: nothing is mirrored, the draft stays", async () => {
    const c = await open("off");
    c.link().drop();
    c.type("offline words");
    await until(() => c.links.length === 2 && c.agent.watchers.size === 1, 10_000);
    await wait(500);
    expect([c.agent.box, c.draft()]).toEqual(["", "offline words"]);
    c.end();
  }, 20_000);
});

describe("Send now", () => {
  test.concurrent("the queued message goes without the draft; the draft stays here and goes back into the box", async () => {
    const c = await open("now");
    c.agent.working = true;
    await c.session.send(ADDRESS, "first");
    expect(c.agent.queue).toEqual(["first"]);
    c.type("half a dra");
    await until(() => c.agent.box === "half a dra");
    c.type("half a draft");
    await c.session.sendQueued(ADDRESS);
    expect([c.agent.got, c.agent.pressed.at(-1)]).toEqual([["first"], "ctrl+enter"]);
    expect(c.draft()).toBe("half a draft");
    await until(() => c.agent.box === "half a draft");
    await wait(1_700);
    c.agent.changed();
    expect(c.draft()).toBe("half a draft");
    // cleared in the terminal by the person: that does come over
    c.agent.type("\x15");
    await until(() => c.draft() === "");
    c.end();
  }, 20_000);

  test.concurrent("a box that cannot be emptied: the key is not pressed", async () => {
    const c = await open("stuck");
    c.agent.working = true;
    c.agent.box = "not mine";
    c.agent.stuck = true;
    c.agent.asking = true;
    c.agent.changed();
    await expect(c.session.sendQueued(ADDRESS)).rejects.toMatchObject({ kind: "box" });
    expect(c.agent.pressed).toEqual([]);
    // a message is not typed over it either
    await expect(c.session.send(ADDRESS, "hello")).rejects.toMatchObject({ kind: "box" });
    expect(c.agent.sends).toBe(0);
    c.end();
  }, 30_000);
});
