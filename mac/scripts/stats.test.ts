import { expect, test } from "bun:test";
import { parseStats, cpuPercent, statsLine, decodeBase64, ARGS } from "../defaults/mods/sh-stats/stats.js";

// What the command prints on Linux (/proc/stat's cpu line, meminfo, the fullest /dev disk) and on
// macOS (hw.memsize, hw.ncpu, ps's %cpu sum, vm_stat, then df).
const linux = (cpu: string) => `cpu  ${cpu}
MemTotal:       131072000 kB
MemFree:         2000000 kB
MemAvailable:   102000000 kB
disk 45
`;
const before = linux("1000 0 500 8000 500 0 0 0 0 0");
const after = linux("1240 0 600 8600 560 0 0 0 0 0");
const mac = `hw.memsize: 17179869184
hw.ncpu: 8
ps.cpu: 272.5
Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                               20000.
Pages active:                            300000.
Pages inactive:                          280000.
Pages speculative:                         5000.
Pages throttled:                              0.
Pages wired down:                        150000.
Pages purgeable:                          10000.
"Translation faults":                1000000000.
Pages occupied by compressor:            100000.
--df--
Filesystem     1024-blocks     Used Available Capacity Mounted on
/dev/disk3s1s1   482797652 11000000 200000000     6% /
`;

test("Linux: CPU counters, memory is 1 - MemAvailable / MemTotal, disk is the fullest /dev disk", () => {
  const s = parseStats(after)!;
  expect(s).toEqual({ cpu: { idle: 8600 + 560, total: 11000 }, memory: 22, disk: 45 });
});

test("Linux CPU: the busy share since the last read, none on the first", () => {
  const first = parseStats(before)!, second = parseStats(after)!;
  expect(cpuPercent(undefined, first.cpu)).toBeNull();
  // 1000 ticks, 660 of them idle or iowait.
  expect(cpuPercent(first.cpu, second.cpu)).toBe(34);
  // Counters that didn't move (or went back: a reboot) give none.
  expect(cpuPercent(second.cpu, second.cpu)).toBeNull();
  expect(cpuPercent(second.cpu, first.cpu)).toBeNull();
  expect(cpuPercent(first.cpu, null)).toBeNull();
  expect(statsLine({ ...first, cpu: cpuPercent(undefined, first.cpu) })).toBe("Memory 22% · Disk 45%");
  expect(statsLine({ ...second, cpu: cpuPercent(first.cpu, second.cpu) })).toBe("CPU 34% · Memory 22% · Disk 45%");
});

test("macOS: CPU is ps's sum over the cores, memory is active + wired + compressed, disk is the size less what is free", () => {
  const s = parseStats(mac)!;
  expect(s).toEqual({ cpu: { busy: 34 }, memory: 52, disk: 59 });
  // Read at once: no earlier read needed.
  expect(cpuPercent(undefined, s.cpu)).toBe(34);
  expect(statsLine({ ...s, cpu: cpuPercent(undefined, s.cpu) })).toBe("CPU 34% · Memory 52% · Disk 59%");
  // More busy processes than cores can show is still 100%.
  expect(parseStats(mac.replace("ps.cpu: 272.5", "ps.cpu: 900"))!.cpu).toEqual({ busy: 100 });
});

test("a part that can't be read is left out; nothing readable is unavailable", () => {
  const onlyDisk = parseStats("disk 45\n");
  expect(onlyDisk).toEqual({ cpu: null, memory: null, disk: 45 });
  expect(statsLine(onlyDisk)).toBe("Disk 45%");
  expect(parseStats(after.replace("disk 45\n", ""))?.disk).toBeNull();
  expect(parseStats(mac.split("--df--")[0])?.disk).toBeNull();
  for (const bad of ["", "sh: not found", undefined, "--df--\ndf: /: No such file", "sh: 1: df: not found"]) expect(parseStats(bad as string)).toBeNull();
  expect(statsLine(null)).toBe("stats unavailable");
});

test("an old kernel without MemAvailable falls back to MemFree", () => {
  expect(parseStats("MemTotal: 1000 kB\nMemFree: 400 kB\n")?.memory).toBe(60);
});

test("hc exec's base64 output decodes", () => {
  expect(decodeBase64(Buffer.from(after).toString("base64"))).toBe(after);
  expect(decodeBase64("")).toBe("");
});

test("the command only reads", () => {
  expect(ARGS[0]).toBe("-c");
  expect(ARGS[1]).not.toMatch(/[>]|rm |tee |mv /);
});

test("the command runs here and its answer reads", () => {
  const r = Bun.spawnSync(["sh", ...ARGS]);
  expect(r.exitCode).toBe(0);
  const s = parseStats(r.stdout.toString())!;
  expect(s.memory).toBeGreaterThanOrEqual(0);
  expect(s.memory).toBeLessThanOrEqual(100);
});
