// main.js under stand-ins for the app's modules ("gpui-kit", "gpui-base", "herdr"): the view starts
// the hub, follows the focused terminal and describes the chat (bubbles, tool rows, Markdown). What the real builders
// accept is checked on a Mac with `herdr-app check`; this catches the view's own logic.

import { afterAll, describe, expect, mock, test } from "bun:test";
import { toLines, turn } from "../../../../../tools/core/fixtures/claude";

/** A chainable element: every builder call returns it; children are kept so the text can be read back. */
function element(kind: string): any {
  const el: any = { kind, kids: [] as any[], calls: [] as string[] };
  const p: any = new Proxy(el, {
    get(target, name: string) {
      if (name in target) return target[name];
      return (...args: any[]) => {
        target.calls.push(name);
        if (name === "child") target.kids.push(args[0]);
        if (name === "children") target.kids.push(...args[0]);
        if (name === "when" && args[0]) args[1](p);
        return p;
      };
    },
  });
  return p;
}
const textOf = (el: any): string[] => (el == null ? [] : typeof el === "string" ? [el] : el.kids.flatMap(textOf));

const jsonl = toLines([...turn(1), ...turn(2)]);
const state = {
  checking: false,
  focused: null as any,
  visible: true,
  terminals: [{ address: "srv/t1", title: "api", cwd: "/w", state: "running", pid: 1, foreground: { name: "claude", pid: 2, cwd: "/w" }, status: "idle", report: { app: "claude-code", state: "idle" } }] as any[],
  props: {} as any,
  hcCalls: [] as string[][],
  scrolledTo: [] as number[],
};

mock.module("gpui-kit", () => ({ View: class {}, div: () => element("div"), svg: () => element("svg") }));
mock.module("gpui-base", () => ({
  v_flex: () => element("v_flex"),
  h_flex: () => element("h_flex"),
  ScrollHandle: { new: () => ({ scroll_to_item: (i: number) => state.scrolledTo.push(i), offset: () => ({ x: 0, y: 0 }), viewport_size: () => ({ width: 0, height: 0 }), content_size: () => ({ width: 0, height: 0 }) }) },
  // the Markdown element: its source is its text
  TextView: { markdown: (_id: string, text: string) => element("markdown").child(text) },
  InputState: { new: () => ({ on: () => true, value: () => "", focus: () => {}, release: () => true }) },
  Input: { new: () => element("input") },
}));
mock.module("herdr", () => ({
  checking: () => state.checking,
  focused: () => state.focused,
  props: () => state.props,
  agents: () => [],
  settings: () => ({}),
  shared: () => null,
  nextCommand: () => new Promise(() => {}),
  terminals: () => state.terminals,
  theme: () => new Proxy({}, { get: (_t, name) => `#${String(name)}` }),
  window: () => ({ visible: state.visible }),
  hc: async (args: string[]) => {
    state.hcCalls.push(args);
    const core = await import("../core/sh-chat-core.js");
    const bytes = core.utf8Encode(jsonl);
    const ok = (b: Uint8Array | string) => ({ code: 0, stdout: JSON.stringify({ code: 0, stdout: core.base64Encode(typeof b === "string" ? core.utf8Encode(b) : b), stderr: "" }), stderr: "" });
    const [, , script, , ...a] = args.slice(args.indexOf("--") + 1);
    if (script!.includes('lab="$1"; shift')) return ok(`/c/projects/-w/abc.jsonl\n${bytes.length}\n`);
    if (script!.startsWith('f="$1"')) return ok(core.concat([core.utf8Encode(`abc\n${bytes.length}\n`), bytes.slice(Number(a[1]) - 1, Number(a[1]) - 1 + Number(a[2]))]));
    return ok(bytes.slice(Number(a[1]) - 1, Number(a[1]) - 1 + Number(a[2])));
  },
}));

const { default: ShChat } = await import("../main.js");

/** The app's side of a view: init with a cx whose timer is driven by hand. */
function mount() {
  const ticks: ((cx: any) => void)[] = [];
  let notified = 0;
  const cx = { notify: () => notified++, spawn: () => {}, timer: { every: (_ms: number, fn: (cx: any) => void) => ticks.push(fn), after: () => {} } };
  const view: any = new ShChat();
  view.init({}, cx);
  return { view, tick: () => ticks.forEach((fn) => fn(cx)), ticks, notified: () => notified, render: () => view.render(cx) };
}
const settle = async (m: ReturnType<typeof mount>, ok: () => boolean) => {
  const end = Date.now() + 5000;
  while (!ok()) {
    if (Date.now() > end) throw new Error("timed out");
    m.tick();
    await new Promise((r) => setTimeout(r, 5));
  }
};

describe("the view", () => {
  const mounted: ReturnType<typeof mount>[] = [];
  afterAll(async () => {
    for (const m of mounted) await m.view.close();
  });

  test("herdr-app check: renders without the hub, hc or timers", () => {
    state.checking = true;
    const m = mount();
    state.checking = false;
    expect(m.ticks.length).toBe(0);
    expect(textOf(m.render())).toEqual(["Chat"]);
    expect(state.hcCalls.length).toBe(0);
  });

  test("nothing focused: a hint; the focused terminal's messages as role + text; focus on a mod pane keeps them", async () => {
    const m = mount();
    mounted.push(m);
    expect(m.ticks.length).toBe(1);
    expect(textOf(m.render())).toEqual(["No chat here", "Focus an agent's terminal to see its chat."]);
    expect(state.hcCalls.length).toBe(0);

    // the first read is on its way: the skeleton, no words
    state.focused = { terminal: "srv/t1", agent: null };
    expect(textOf(m.render())).toEqual([]);
    await settle(m, () => m.notified() > 0 && !m.view.hub.feed("srv/t1").loading && !m.view.hub.feed("srv/t1").backfilling);
    // your bubble with its time, the tool call as a thin row (name + summary), the answer as Markdown
    const want = textOf(m.render());
    const words = want.filter((w) => !/^\d\d:\d\d$|^[A-Z][a-z]{2} \d+$/.test(w));
    // the model chip of the meta bar, then per turn: bubble, folded thought, tool row, answer
    expect(words).toEqual(["m", "question 1", "Thought", "Bash", "echo 1 …", "answer 1", "question 2", "Thought", "Bash", "echo 2 …", "answer 2"]);
    expect(want.length).toBe(words.length + 2);
    // the end of the list is in view: children are [top note, 6 rows, the live end]
    expect(state.scrolledTo.at(-1)).toBe(7);
    expect(state.hcCalls.every((a) => a[0] === "exec" && a.includes("srv"))).toBe(true);

    // the chat mod's own pane takes the focus: no terminal, the chat stays
    state.focused = { terminal: null, agent: null };
    expect(textOf(m.render())).toEqual(want);

    // a hidden window stops the fast reads; showing it again starts them
    state.visible = false;
    m.tick();
    expect(m.view.hub.showing).toBe(null);
    state.visible = true;
    m.tick();
    expect(m.view.hub.showing).toBe("srv/t1");

    // the terminal goes away: back to the hint
    const kept = state.terminals;
    state.terminals = [];
    expect(textOf(m.render())).toEqual(["No chat here", "Focus an agent's terminal to see its chat."]);
    state.terminals = kept;
  });

  test("props.terminal pins the chat whatever has the focus", async () => {
    state.focused = null;
    state.props = { terminal: "srv/t1" };
    const m = mount();
    mounted.push(m);
    expect(textOf(m.render())).toEqual([]);
    await settle(m, () => !m.view.hub.feed("srv/t1").loading);
    expect(textOf(m.render())).toContain("answer 2");
    state.props = {};
  });
});
