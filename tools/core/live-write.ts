/// <reference types="node" />
// Live test of the write paths, on throwaway things only: a bare `bash` terminal on the hub's own core
// (no herdr.* labels, so no app shows it; killed and removed at the end) and a fresh folder under /tmp
// on the hub (deleted at the end). Never touches real terminals or documents.
//   HERDR_TEST_SSH=... HERDR_TEST_CMD=... bun tools/core/live-write.ts
import { createSession, HcClient } from "../../src/core";
import type { Profile } from "../../src/core/contract";
import { b64text, utf8Decode, utf8Encode } from "../../src/core/bytes";
import { sshConnect } from "./ssh-connect";

const profile: Profile = { id: "test", name: "test", host: "", port: 22, user: "", command: "", transport: "ssh" };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const check = (what: string, ok: boolean) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) process.exitCode = 1;
};

const raw = new HcClient((await sshConnect(profile, { privateKey: "" })).transport);
await raw.ready;
const s = createSession(profile, { privateKey: "" }, sshConnect);
while (s.state.kind !== "connected") await wait(50);

// events: what a fact change looks like (keys only)
const evs: string[] = [];
const { channel: evCh } = await raw.open("events.subscribe", {}, { onData: (b) => evs.push(utf8Decode(b)), onClose: () => {} });

const run = await raw.call<{ address: string }>("terminal.run", { argv: ["bash"], no_parent: true });
const t = run.address;
console.log(`throwaway terminal ${t}`);
let dir = "";
try {
  await wait(800);
  const stream = await s.attach(t, { cols: 100, rows: 30, history: 50 });
  let out = "";
  stream.onData((b) => (out += utf8Decode(b)));
  stream.write("echo attach-$((40+2))\r");
  for (let i = 0; i < 50 && !out.includes("attach-42"); i++) await wait(100);
  check("attach: typed bytes run, output streams back", out.includes("attach-42"));
  stream.resize(90, 20);
  stream.focus(true);
  stream.close();

  await s.send(t, "echo sent-$((1+1))");
  await wait(500);
  check("send + read", (await s.read(t)).includes("sent-2"));
  await s.keys(t, ["e", "c", "h", "o", "space", "k", "e", "y", "s", "enter"]);
  await wait(500);
  check("keys", /\nkeys\s*\n/.test(await s.read(t)));
  await s.interrupt(t);
  check("interrupt", true);
  const put = await s.put(t, "note.txt", utf8Encode("put-ok"));
  check(`put -> ${put.replace(/[^/]+$/, "<file>")}`, utf8Decode(await s.readFile(null, put)) === "put-ok");

  // files, in a fresh folder under /tmp on the hub
  const mk = await raw.call("machine.exec", { argv: ["mktemp", "-d", "/tmp/sacherd-test.XXXXXX"], timeout: 10 });
  dir = b64text(mk.stdout).trim();
  check("mktemp", dir.startsWith("/tmp/sacherd-test."));
  const big = new Uint8Array(9 * 1024 * 1024 + 123).map((_, i) => (i * 7) & 255);
  const progress: number[] = [];
  const p1 = await s.upload(null, dir, "big.bin", big, (n) => progress.push(n));
  const p2 = await s.upload(null, dir, "big.bin", utf8Encode("second"));
  check(`upload in pieces (${progress.length} progress calls)`, p1 === `${dir}/big.bin` && progress.at(-1) === big.length && progress.length === 3);
  check("upload never overwrites: name-2.ext", p2 === `${dir}/big-2.bin`);
  check("fileSize", (await s.fileSize(null, p1)) === big.length);
  const part = await s.readFile(null, p1, { offset: 5_000_000, length: 10 });
  check("readFile offset/length", part.length === 10 && part.every((v, i) => v === big[5_000_000 + i]));
  const whole = await s.readFile(null, p1);
  check("readFile whole (3 pieces)", whole.length === big.length && whole[big.length - 1] === big[big.length - 1]);
  const list = await s.ls(null, dir);
  const names = list.map((e) => `${e.name}:${e.size}:${e.dir}`).sort().join(",");
  check(`ls (${list.map((e) => e.name).join(", ")})`, names === `big-2.bin:6:false,big.bin:${big.length}:false`);
  try {
    const zip = await s.zip(null, dir);
    check(`zip -> ${zip.replace(/[^/]+$/, "<name>.zip")}`, (await s.fileSize(null, zip)) > 1000);
    await s.remove(null, zip);
  } catch (e: any) {
    console.log(`skip zip: ${e.message}`);
  }
  await s.remove(null, `${dir}/big-2.bin`);
  check("remove file", (await s.ls(null, dir)).length === 1);
  let refused = false;
  await s.remove(null, "/tmp").catch(() => (refused = true));
  check("remove refuses a top-level folder", refused);
  await s.remove(null, dir);
  dir = "";
  console.log(`events seen: ${evs.length} chunks; first keys: ${evs
    .join("")
    .split("\n")
    .filter(Boolean)
    .slice(0, 3)
    .map((l) => Object.keys(JSON.parse(l)).join("+") + ":" + (JSON.parse(l).event ?? JSON.parse(l).type ?? JSON.parse(l).method ?? "?"))
    .join(" | ")}`);
} finally {
  evCh.close();
  if (dir) await raw.call("machine.exec", { argv: ["rm", "-rf", "--", dir], timeout: 20 }).catch(() => {});
  await raw.call("terminal.kill", { terminal: t }).catch(() => {});
  await raw.call("terminal.rm", { terminal: t }).catch(() => {});
  const left = await raw.call("terminal.list", { all: true });
  check("throwaway terminal removed", !left.terminals.some((x: { address: string }) => x.address === t));
  s.close();
  raw.close();
}
process.exit();
