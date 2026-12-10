// Sac Herd's machine line under the terminals: the CPU, memory and disk use of the machine the
// shown tab runs on (the machine, not the tab), as herdr-web shows it: "CPU 34% · Memory 9% ·
// Disk 45%" (the tooltip adds the machine's name). Asked about every 10 s while the window is
// visible, one request per machine at a time; the last answer per machine is kept, so switching
// tabs shows it at once. Linux CPU is the change since that machine's last read (kept here), so
// the first read has none. A machine that can't be asked shows "stats unavailable": never a
// notification.

import { View, div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { spaces, exec, hc, theme, updates, window, checking } from "herdr";
import { ARGS, parseStats, cpuPercent, statsLine, decodeBase64 } from "./stats.js";

const EVERY = 10000;
const LIMIT = 8000;
const keyOf = machine => machine ?? "";

export default class Stats extends View {
  init(_props, cx) {
    this.seen = {}; // machine -> { stats (null: unavailable), at }
    this.asked = {}; // machine -> when it was last asked
    this.busy = new Set(); // machines with a request in flight
    this.cpu = {}; // machine -> its last Linux CPU counters, for the next read's percent
    if (checking()) return;
    cx.timer.every(EVERY, cx => { if (window()?.visible) this.refresh(this.machine(), cx); });
  }

  // The shown tab's machine: its space's (null: this computer), undefined with no space.
  machine() {
    const space = spaces().find(s => s.active);
    return space ? space.machine ?? null : undefined;
  }

  // The command's output, null when it failed.
  async read(machine) {
    // This computer's spaces live in a hub's core when the core is a hub's: ask that core.
    if (machine === null && updates().hub) {
      const r = await hc(["exec", "--json", "--timeout", String(LIMIT / 1000), "--", "sh", ...ARGS]);
      const reply = JSON.parse(r.stdout || r.stderr);
      return reply.code === 0 ? decodeBase64(reply.stdout) : null;
    }
    const r = await exec("sh", ARGS, { timeout: LIMIT, ...(machine ? { on: machine } : {}) });
    return r.code === 0 ? r.stdout : null;
  }

  // What a machine answered (null: it couldn't be asked), kept until its next answer.
  ingest(machine, stdout) {
    const key = keyOf(machine);
    const read = stdout === null ? null : parseStats(stdout);
    let stats = null;
    if (read) {
      stats = { cpu: cpuPercent(this.cpu[key], read.cpu), memory: read.memory, disk: read.disk };
      if (read.cpu?.total !== undefined) this.cpu[key] = read.cpu;
    }
    this.seen[key] = { stats, at: Date.now() };
  }

  refresh(machine, cx) {
    const key = keyOf(machine);
    if (machine === undefined || this.busy.has(key)) return;
    this.busy.add(key);
    this.asked[key] = Date.now();
    cx.spawn(async cx => {
      let stdout = null;
      try { stdout = await this.read(machine); } catch {}
      this.busy.delete(key);
      this.ingest(machine, stdout);
      cx.notify();
    });
  }

  render(cx) {
    const t = theme();
    const machine = this.machine();
    const bar = h_flex().id("sh-stats").size_full().min_w(0).px(8).items_center().justify_end().text_size(11).text_color(t.dim);
    if (machine === undefined) return bar;
    const key = keyOf(machine);
    // A machine shown for the first time (or after a pause) is asked now, not at the next tick.
    if (!checking() && window()?.visible !== false && Date.now() - (this.asked[key] ?? 0) >= EVERY) this.refresh(machine, cx);
    const seen = this.seen[key];
    const line = seen ? statsLine(seen.stats) : "";
    if (!line) return bar;
    const tip = `${machine ?? "This computer"} \u00b7 ${line}`;
    return bar.child(div().id("sh-stats-line").min_w(0).truncate().tooltip(tip).child(line));
  }
}
