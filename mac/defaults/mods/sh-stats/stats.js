// Reading a machine's memory and disk use from what its own tools print. No imports: plain
// text in, numbers (bytes) out, so it is tested by itself (scripts/stats.test.ts).

// One read-only command for any machine: Linux has /proc/meminfo, macOS has sysctl and vm_stat;
// both have df. "sh-stats" is $0, only a name for the process.
export const SCRIPT = 'if [ -r /proc/meminfo ]; then cat /proc/meminfo; else echo "hw.memsize: $(sysctl -n hw.memsize)"; vm_stat; fi; echo "--df--"; df -kP /';
export const ARGS = ["-c", SCRIPT, "sh-stats"];

const KIB = 1024;

// Linux: used = MemTotal - MemAvailable (what `free` calls used + buffers that can't go).
function linuxRam(text) {
  const kb = name => {
    const found = new RegExp(`^${name}:\\s+(\\d+)\\s*kB`, "m").exec(text);
    return found ? Number(found[1]) * KIB : null;
  };
  const total = kb("MemTotal"), available = kb("MemAvailable") ?? kb("MemFree");
  return total && available !== null ? { used: Math.max(0, total - available), total } : null;
}

// macOS: used = active + wired + compressed pages; the rest (free, inactive, speculative,
// file cache) can be given away.
function macRam(text) {
  const total = Number(/^hw\.memsize:\s*(\d+)/m.exec(text)?.[1]);
  const page = Number(/page size of (\d+) bytes/.exec(text)?.[1]);
  const pages = name => {
    const found = new RegExp(`^${name}:\\s+(\\d+)\\.?\\s*$`, "m").exec(text);
    return found ? Number(found[1]) : null;
  };
  const active = pages("Pages active"), wired = pages("Pages wired down");
  if (!total || !page || active === null || wired === null) return null;
  return { used: Math.min(total, (active + wired + (pages("Pages occupied by compressor") ?? 0)) * page), total };
}

// `df -kP /`: one line, 1024-blocks then Used and Available. On macOS / is the sealed system
// volume and its Used counts only the system, so used is the size less what is available there.
function disk(text, mac) {
  const line = text.split("\n").map(l => l.trim()).filter(Boolean).find(l => /\s\/$/.test(l) && /\s\d+\s+\d+\s+\d+\s+\d+%/.test(l));
  const found = line && /\s(\d+)\s+(\d+)\s+(\d+)\s+\d+%\s+\/$/.exec(line);
  if (!found) return null;
  const [total, used, available] = found.slice(1).map(n => Number(n) * KIB);
  if (!total) return null;
  return { used: mac ? Math.max(0, total - available) : used, total };
}

// `{ ram, disk }`, each `{ used, total }` in bytes or null when its part can't be read; null
// when neither can.
export function parseStats(stdout) {
  const text = String(stdout ?? "");
  const cut = text.indexOf("--df--");
  const memory = cut < 0 ? text : text.slice(0, cut);
  const mac = /^hw\.memsize:/m.test(memory);
  const ram = mac ? macRam(memory) : linuxRam(memory);
  const d = disk(cut < 0 ? "" : text.slice(cut + 6), mac);
  return ram || d ? { ram, disk: d } : null;
}

const GIB = 1024 ** 3;
const amount = bytes => {
  const n = bytes / GIB;
  return n >= 100 ? String(Math.round(n)) : n.toFixed(1);
};
// "27.7 / 125 GiB (22%)"
export const usage = ({ used, total }) => `${amount(used)} / ${amount(total)} GiB (${Math.round((used / total) * 100)}%)`;

// "debian-desktop · RAM 27.7 / 125 GiB (22%) · Disk 412 / 930 GiB (44%)"
export function statsLine(name, stats) {
  if (!stats) return `${name} · stats unavailable`;
  return [name, stats.ram && `RAM ${usage(stats.ram)}`, stats.disk && `Disk ${usage(stats.disk)}`].filter(Boolean).join(" · ");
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
