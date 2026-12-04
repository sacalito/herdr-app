import { expect, test } from "bun:test";
import { parseStats, statsLine, usage, decodeBase64, ARGS } from "../defaults/mods/sh-stats/stats.js";

const GIB = 1024 ** 3;
const linux = `MemTotal:       131072000 kB
MemFree:         2000000 kB
MemAvailable:   102000000 kB
Buffers:          500000 kB
Cached:         90000000 kB
SwapTotal:             0 kB
--df--
Filesystem     1024-blocks      Used Available Capacity Mounted on
/dev/nvme0n1p2   975000000 432000000 493000000      47% /
`;
const mac = `hw.memsize: 17179869184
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

test("Linux: RAM is MemTotal less MemAvailable, disk is df's Used", () => {
  const s = parseStats(linux)!;
  expect(s.ram).toEqual({ used: (131072000 - 102000000) * 1024, total: 131072000 * 1024 });
  expect(s.disk).toEqual({ used: 432000000 * 1024, total: 975000000 * 1024 });
  expect(statsLine("debian-desktop", s)).toBe("debian-desktop · RAM 27.7 / 125 GiB (22%) · Disk 412 / 930 GiB (44%)");
});

test("macOS: RAM is active + wired + compressed pages, disk is the size less what is free", () => {
  const s = parseStats(mac)!;
  expect(s.ram).toEqual({ used: (300000 + 150000 + 100000) * 16384, total: 16 * GIB });
  expect(s.disk).toEqual({ used: (482797652 - 200000000) * 1024, total: 482797652 * 1024 });
  expect(statsLine("This computer", s)).toBe("This computer · RAM 8.4 / 16.0 GiB (52%) · Disk 270 / 460 GiB (59%)");
});

test("a part that can't be read is left out; nothing readable is unavailable", () => {
  const onlyDisk = parseStats(linux.replace(/^Mem.*\n/gm, "").replace(/^(Buffers|Cached|SwapTotal).*\n/gm, ""));
  expect(onlyDisk?.ram).toBeNull();
  expect(statsLine("box", onlyDisk)).toBe("box · Disk 412 / 930 GiB (44%)");
  expect(parseStats(linux.split("--df--")[0])?.disk).toBeNull();
  for (const bad of ["", "sh: not found", undefined, "--df--\ndf: /: No such file"]) expect(parseStats(bad as string)).toBeNull();
  expect(statsLine("jarvis", null)).toBe("jarvis · stats unavailable");
});

test("an old kernel without MemAvailable falls back to MemFree", () => {
  expect(parseStats("MemTotal: 1000 kB\nMemFree: 400 kB\n")?.ram).toEqual({ used: 600 * 1024, total: 1000 * 1024 });
});

test("amounts: one decimal under 100 GiB, whole above", () => {
  expect(usage({ used: 0.5 * GIB, total: 99.94 * GIB })).toBe("0.5 / 99.9 GiB (1%)");
  expect(usage({ used: 100 * GIB, total: 2048 * GIB })).toBe("100 / 2048 GiB (5%)");
});

test("hc exec's base64 output decodes", () => {
  expect(decodeBase64(Buffer.from(linux).toString("base64"))).toBe(linux);
  expect(decodeBase64("")).toBe("");
});

test("the command only reads", () => {
  expect(ARGS[0]).toBe("-c");
  expect(ARGS[1]).not.toMatch(/[>]|rm |tee |mv /);
});
