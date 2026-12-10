// Reading a machine's CPU, memory and disk use from what its own tools print. No imports: plain
// text in, numbers out, so it is tested by itself (scripts/stats.test.ts). Same rules as herdr-web.

// Linux: the first `cpu` line of /proc/stat (counters: CPU is the change since the last read),
// MemTotal + MemAvailable, and the fullest local /dev/* filesystem's Use% as "disk N".
// No ">" anywhere: the command only reads.
const LINUX = String.raw`head -1 /proc/stat; grep -E '^(MemTotal|MemAvailable|MemFree):' /proc/meminfo; df -P -l -x tmpfs -x devtmpfs -x overlay -x squashfs -x efivarfs | awk '$1 ~ /^\/dev\// {sub("%","",$5); v=$5+0; n=1; if (d<v) d=v} END {if (n) print "disk " d}'`;
// macOS: no counter to diff, so CPU is every process's %cpu (ps) over the core count; memory is
// hw.memsize + vm_stat; disk is `df -kP /`.
const MAC = String.raw`echo "hw.memsize: $(sysctl -n hw.memsize)"; echo "hw.ncpu: $(sysctl -n hw.ncpu)"; LC_ALL=C ps -A -o %cpu= | awk '{s+=$1} END {print "ps.cpu: " s+0}'; vm_stat; echo "--df--"; df -kP /`;

// One read-only command for any machine. "sh-stats" is $0, only a name for the process.
export const SCRIPT = `if [ -r /proc/stat ]; then ${LINUX}; else ${MAC}; fi`;
export const ARGS = ["-c", SCRIPT, "sh-stats"];

const percent = (part, whole) => Math.min(100, Math.max(0, Math.round((part / whole) * 100)));

// Linux CPU counters: idle = idle + iowait (fields 4 and 5), total = every field.
function linuxCpu(text) {
  const fields = /^cpu\s+(.*)$/m.exec(text)?.[1]?.trim().split(/\s+/).map(Number);
  if (!fields || fields.length < 4 || fields.some(n => !Number.isFinite(n))) return null;
  return { idle: fields[3] + (fields[4] ?? 0), total: fields.reduce((a, b) => a + b, 0) };
}

// Linux: 1 - MemAvailable / MemTotal (MemFree on a kernel without MemAvailable).
function linuxMemory(text) {
  const kb = name => {
    const found = new RegExp(`^${name}:\\s+(\\d+)\\s*kB`, "m").exec(text);
    return found ? Number(found[1]) : null;
  };
  const total = kb("MemTotal"), available = kb("MemAvailable") ?? kb("MemFree");
  return total && available !== null ? percent(total - available, total) : null;
}

// macOS CPU: the sum of every process's %cpu over the core count, read at once.
function macCpu(text) {
  const busy = Number(/^ps\.cpu:\s*([\d.]+)/m.exec(text)?.[1]);
  const cores = Number(/^hw\.ncpu:\s*(\d+)/m.exec(text)?.[1]);
  return Number.isFinite(busy) && cores > 0 ? { busy: percent(busy, cores * 100) } : null;
}

// macOS: used = active + wired + compressed pages; the rest (free, inactive, speculative,
// file cache) can be given away.
function macMemory(text) {
  const total = Number(/^hw\.memsize:\s*(\d+)/m.exec(text)?.[1]);
  const page = Number(/page size of (\d+) bytes/.exec(text)?.[1]);
  const pages = name => {
    const found = new RegExp(`^${name}:\\s+(\\d+)\\.?\\s*$`, "m").exec(text);
    return found ? Number(found[1]) : null;
  };
  const active = pages("Pages active"), wired = pages("Pages wired down");
  if (!total || !page || active === null || wired === null) return null;
  return percent((active + wired + (pages("Pages occupied by compressor") ?? 0)) * page, total);
}

// macOS `df -kP /`: / is the sealed system volume and its Used counts only the system, so used
// is the size less what is available there.
function macDisk(text) {
  const line = text.split("\n").map(l => l.trim()).find(l => /\s\/$/.test(l));
  const found = line && /\s(\d+)\s+\d+\s+(\d+)\s+\d+%\s+\/$/.exec(line);
  if (!found) return null;
  const [total, available] = found.slice(1).map(Number);
  return total ? percent(Math.max(0, total - available), total) : null;
}

// `{ cpu, memory, disk }`: cpu is Linux counters `{ idle, total }` or macOS `{ busy }` (a
// percent), memory and disk are whole percents; each null when it can't be read. null when
// nothing can.
export function parseStats(stdout) {
  const text = String(stdout ?? "");
  const mac = /^hw\.memsize:/m.test(text);
  let stats;
  if (mac) {
    const cut = text.indexOf("--df--");
    stats = { cpu: macCpu(text), memory: macMemory(cut < 0 ? text : text.slice(0, cut)), disk: cut < 0 ? null : macDisk(text.slice(cut + 6)) };
  } else {
    const disk = /^disk (\d+)\s*$/m.exec(text);
    stats = { cpu: linuxCpu(text), memory: linuxMemory(text), disk: disk ? Math.min(100, Number(disk[1])) : null };
  }
  return stats.cpu || stats.memory !== null || stats.disk !== null ? stats : null;
}

// The CPU percent from the last read (`prev`, kept by the mod per machine) and this one: Linux =
// busy share of the time between them (none on the first read), macOS = what was read now.
export function cpuPercent(prev, now) {
  if (!now) return null;
  if (now.busy !== undefined) return now.busy;
  if (!prev || prev.total === undefined || !(now.total > prev.total)) return null;
  return percent(now.total - prev.total - (now.idle - prev.idle), now.total - prev.total);
}

// "CPU 34% · Memory 9% · Disk 45%": only the parts that are known. null: "stats unavailable".
export function statsLine(stats) {
  if (!stats) return "stats unavailable";
  const part = (label, value) => (value === null || value === undefined ? null : `${label} ${value}%`);
  return [part("CPU", stats.cpu), part("Memory", stats.memory), part("Disk", stats.disk)].filter(Boolean).join(" · ");
}

// `hc exec --json` answers with base64 output (a hub's own core is asked this way).
export function decodeBase64(text) {
  const table = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let out = "", bits = 0, held = 0;
  for (const c of String(text ?? "")) {
    const v = table.indexOf(c);
    if (v < 0) continue;
    held = (held << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out += String.fromCharCode((held >> bits) & 255);
    }
  }
  return out;
}
