// "Sac Herd update ready" pushes (src/core/update-push.ts): when the phone registers / unregisters its token with
// the update server, and that such a push is never read as an agent alert.
import { describe, expect, test } from "bun:test";
import { readAnswer } from "../../src/core/push-answer";
import { overNow, readClear } from "../../src/core/push-clear";
import { isUpdatePush, readSavedUpdateDevice, REFRESH_MS, settled, updatePushStep } from "../../src/core/update-push";

const dev = { token: "abc", platform: "ios" as const, runtimeVersion: "r1", channel: "main" };
const NOW = 1_800_000_000_000;

describe("updatePushStep", () => {
  test("off: removes what was registered, else nothing", () => {
    expect(updatePushStep({ ...dev, at: NOW }, null, NOW)).toBe("unregister");
    expect(updatePushStep(null, null, NOW)).toBeNull();
  });
  test("on: new, changed runtime or channel, or old = register; fresh and same = nothing", () => {
    expect(updatePushStep(null, dev, NOW)).toBe("register");
    expect(updatePushStep({ ...dev, at: NOW - 1000 }, dev, NOW)).toBeNull();
    expect(updatePushStep({ ...dev, at: NOW - 1000 }, { ...dev, runtimeVersion: "r2" }, NOW)).toBe("register");
    expect(updatePushStep({ ...dev, at: NOW - 1000 }, { ...dev, channel: "beta" }, NOW)).toBe("register");
    expect(updatePushStep({ ...dev, at: NOW - REFRESH_MS - 1 }, dev, NOW)).toBe("register");
  });
  test("a new token: the old one goes first", () => {
    expect(updatePushStep({ ...dev, at: NOW }, { ...dev, token: "def" }, NOW)).toBe("unregister");
  });
});

describe("saved record and answers", () => {
  test("readSavedUpdateDevice takes only a real record", () => {
    expect(readSavedUpdateDevice(JSON.stringify({ ...dev, at: NOW }))).toEqual({ ...dev, at: NOW });
    expect(readSavedUpdateDevice(null)).toBeNull();
    expect(readSavedUpdateDevice("not json")).toBeNull();
    expect(readSavedUpdateDevice(JSON.stringify({ token: "abc", platform: "web" }))).toBeNull();
  });
  test("settled: done or refused for good; 429, 5xx and offline are tried again", () => {
    expect([200, 201, 400, 401, 404].map(settled)).toEqual([true, true, true, true, true]);
    expect([0, 429, 500, 503].map(settled)).toEqual([false, false, false, false]);
  });
});

describe("an update push is not an agent alert", () => {
  const data = { kind: "ota", updateId: "u1" };
  test("isUpdatePush", () => {
    expect(isUpdatePush(data)).toBe(true);
    expect(isUpdatePush({ kind: "blocked", address: "t1" })).toBe(false);
    expect(isUpdatePush(null)).toBe(false);
  });
  test("a tap answers nothing, the clear task and the sweep leave it alone", () => {
    expect(readAnswer(data, "open", null, NOW)).toBeNull();
    expect(readAnswer({ ...data, address: "t1" }, "approve", null, NOW)).toBeNull();
    expect(readClear({ data: { dataString: JSON.stringify(data) } })).toBeNull();
    expect(overNow([{ id: "n1", data: { kind: "ota" } }], [], null)).toEqual([]);
  });
});
