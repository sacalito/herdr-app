import { expect, test } from "bun:test";
import { startVoiceRecording } from "../../src/ui/chat/voice-recording";

function hold({ granted = true, durationMillis = 1000, fail = "" } = {}) {
  const calls: string[] = [];
  let ready!: () => void;
  const started = new Promise<void>((resolve) => { ready = resolve; });
  const recorder = {
    uri: "file:///note.m4a",
    async prepareToRecordAsync() {
      calls.push("prepare");
      if (fail === "prepare") throw new Error("prepare failed");
      if (fail === "cancel during prepare") note.finish("discard");
    },
    record() { calls.push("record"); },
    getStatus() { return { durationMillis, isRecording: true }; },
    async stop() {
      calls.push("stop");
      if (fail === "stop") throw new Error("stop failed");
    },
  };
  const audio = {
    async requestRecordingPermissionsAsync() { return { granted }; },
    async setAudioModeAsync({ allowsRecording, playsInSilentMode }: { allowsRecording: boolean; playsInSilentMode: boolean }) {
      expect(playsInSilentMode).toBe(allowsRecording);
      calls.push(allowsRecording ? "mic" : "restore");
    },
  };
  const note = startVoiceRecording(recorder, audio, ready);
  return { note, calls, started };
}

test("release sends at one second of recorded audio, after restoring playback", async () => {
  for (const durationMillis of [999, 1000]) {
    const { note, calls, started } = hold({ durationMillis });
    await started;
    note.finish("send");
    expect(await note.done).toBe(durationMillis === 999 ? "short" : "send");
    expect(note.uri).toBe("file:///note.m4a");
    expect(calls).toEqual(["mic", "prepare", "record", "stop", "restore"]);
  }
});

test("cancel wins over a later finger release", async () => {
  const { note, started, calls } = hold();
  await started;
  note.finish("discard");
  note.finish("send");
  expect(await note.done).toBe("discard");
  expect(calls).toEqual(["mic", "prepare", "record", "stop", "restore"]);
});

test("a denied mic or release during permission never starts recording", async () => {
  const denied = hold({ granted: false });
  expect(await denied.note.done).toBe("denied");
  expect(denied.calls).toEqual([]);
  const early = hold();
  early.note.finish("send");
  expect(await early.note.done).toBe("short");
  expect(early.calls).toEqual([]);
});

test("cancel during setup releases the prepared recorder without recording", async () => {
  const { note, calls } = hold({ fail: "cancel during prepare" });
  expect(await note.done).toBe("discard");
  expect(calls).toEqual(["mic", "prepare", "stop", "restore"]);
});

test("setup and stop errors both restore audio mode", async () => {
  for (const fail of ["prepare", "stop"]) {
    const { note, calls, started } = hold({ fail });
    if (fail === "stop") {
      await started;
      note.finish("send");
    }
    await expect(note.done).rejects.toThrow(`${fail} failed`);
    expect(calls.at(-1)).toBe("restore");
  }
});
