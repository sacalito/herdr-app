import { describe, expect, test } from "bun:test";
import { ScreenStream, headless, screenText, setHeadless } from "../../src/core/screen";
import { hitKey, mergeHits, searchMessages } from "../../src/core/extras";
import { utf8Encode } from "../../src/core/bytes";
import type { ChatMessage, SearchHit } from "../../src/core/contract";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function fakeHc(size = { cols: 40, rows: 4 }) {
  const s = { h: null as any, params: null as any, closed: false };
  const hc = {
    async open(_m: string, params: any, h: any) {
      s.h = h;
      s.params = params;
      return { result: { channel: 3, terminal: size, resize_notifications: true }, channel: { id: 3, close: () => (s.closed = true), write() {}, resize() {}, focus() {} } };
    },
  };
  return { hc: hc as any, s };
}

describe("ScreenStream (live screen, hardening item 6)", () => {
  test("@xterm/headless loads (pure JS) and renders text like terminal.read", () => {
    const T = headless();
    expect(T).not.toBeNull();
    const t = new T!({ cols: 20, rows: 3, scrollback: 0, allowProposedApi: true });
    t.write("a\r\nb\x1b[31mc\x1b[0m   ");
    return new Promise<void>((r) =>
      t.write("", () => {
        expect(screenText(t)).toBe("a\nbc");
        t.dispose();
        r();
      }),
    );
  });

  test("throttled to 150 ms, latest text wins; RESIZE resizes; close closes the channel", async () => {
    const { hc, s } = fakeHc();
    const seen: string[] = [];
    const st = (await ScreenStream.open(hc, "t1", { cols: 40, rows: 4 }, (x) => seen.push(x)))!;
    expect(s.params).toMatchObject({ observe: true, resize_notifications: true, history: 0 });
    for (let i = 0; i < 20; i++) s.h.onData(utf8Encode(`\x1b[H\x1b[2Jline ${i}`));
    await wait(60);
    for (let i = 20; i < 40; i++) s.h.onData(utf8Encode(`\x1b[H\x1b[2Jline ${i}`));
    await wait(400);
    expect(seen.length).toBeLessThanOrEqual(3);
    expect(seen.at(-1)).toBe("line 39");
    s.h.onResize(10, 2);
    s.h.onData(utf8Encode("\x1b[H\x1b[2J0123456789abc"));
    await wait(250);
    expect(seen.at(-1)).toBe("0123456789\nabc"); // wrapped at the new width
    let ended = "";
    st.onEnd((w) => (ended = w));
    st.close();
    expect([s.closed, ended, st.ended]).toEqual([true, "closed", true]);
  });

  test("the module will not run: open() says so (null) and attaches nothing", async () => {
    const { hc, s } = fakeHc();
    setHeadless(null);
    try {
      expect(await ScreenStream.open(hc, "t1", undefined, () => {})).toBeNull();
      expect(s.params).toBeNull();
    } finally {
      setHeadless(undefined);
    }
  });

  test("ended by hc (terminal gone): onEnd with the reason", async () => {
    const { hc, s } = fakeHc();
    const st = (await ScreenStream.open(hc, "t1", undefined, () => {}))!;
    let why = "";
    st.onEnd((w) => (why = w));
    s.h.onClose({ reason: "finished" });
    expect([why, st.ended]).toEqual(["finished", true]);
  });
});

describe("search on the phone first (hardening item 10)", () => {
  const msg = (id: string, role: ChatMessage["role"], time: number, ...texts: string[]): ChatMessage => ({ id, role, time, blocks: texts.map((text) => ({ kind: "text" as const, text })) });
  const messages: ChatMessage[] = [
    msg("1", "user", 1000, "please fix the parser bug"),
    msg("2", "assistant", 2000, "Looking at the parser now.", "The parser bug was an off-by-one."),
    { id: "3", role: "assistant", time: 3000, blocks: [{ kind: "thinking", text: "parser thoughts" }, { kind: "tool", id: "x", name: "Bash", summary: "grep parser", input: {}, result: { text: "parser.ts", isError: false } }] },
    msg("4", "system", 4000, "parser compacted"),
  ];
  const base = { address: "srv/t1", sessionId: "abc", machine: "srv" };

  test("what the person typed and the assistant's text only, one hit per block, newest first", () => {
    const hits = searchMessages(messages, "Parser", base, 10);
    expect(hits.map((h) => [h.time, h.text])).toEqual([
      [2000, "Looking at the parser now."],
      [2000, "The parser bug was an off-by-one."],
      [1000, "please fix the parser bug"],
    ]);
    expect(hits.every((h) => h.local && h.address === "srv/t1" && h.sessionId === "abc")).toBe(true);
    expect(searchMessages(messages, "parser", base, 2).length).toBe(2);
    expect(searchMessages(messages, "  ", base, 10)).toEqual([]);
  });

  test("machine hits the phone already has are dropped; the rest follow the phone's", () => {
    const local = searchMessages(messages, "parser bug", base, 10);
    const remote: SearchHit[] = [
      { address: "srv/t1", sessionId: "abc", machine: "srv", text: "The parser bug was an off-by-one.", time: 2001 },
      { sessionId: "old-1", machine: "srv", text: "an older parser bug, long ago", time: 10 },
      { sessionId: "abc", machine: "srv", text: "…something else entirely about a parser bug…", time: 5 },
    ];
    const all = mergeHits(local, remote, "parser bug");
    expect(all.map((h) => [h.local === true, h.sessionId, h.time])).toEqual([
      [true, "abc", 2000],
      [true, "abc", 1000],
      [false, "old-1", 10],
      [false, "abc", 5],
    ]);
    expect(hitKey(local[0]!, "parser bug")).toBe(hitKey(remote[0]!, "parser bug"));
  });
});
