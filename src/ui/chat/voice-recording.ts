// One hold owns the recorder until stop and audio-mode restoration have both finished.
// Release, cancel and leaving the chat can all happen while permission or setup is pending.
type Recorder = {
  prepareToRecordAsync(): Promise<void>;
  record(): void;
  getStatus(): { durationMillis: number; isRecording: boolean };
  stop(): Promise<void>;
  uri: string | null;
};

type Audio = {
  requestRecordingPermissionsAsync(): Promise<{ granted: boolean }>;
  setAudioModeAsync(mode: { allowsRecording: boolean; playsInSilentMode: boolean }): Promise<void>;
};

export function startVoiceRecording(recorder: Recorder, audio: Audio, started: () => void) {
  let uri: string | null = null;
  let action: "send" | "discard" | undefined;
  let wake: () => void;
  const ended = new Promise<void>((resolve) => { wake = resolve; });
  const finish = (choice: "send" | "discard") => {
    if (action) return;
    action = choice;
    wake();
  };

  const capture = async (): Promise<"denied" | "discard" | "short" | "send"> => {
    const { granted } = await audio.requestRecordingPermissionsAsync();
    if (!granted) return "denied";
    if (action) return action === "send" ? "short" : "discard";
    let prepared = false;
    try {
      await audio.setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      if (!action) {
        await recorder.prepareToRecordAsync();
        prepared = true;
        uri = recorder.uri;
      }
      if (action) return action === "send" ? "short" : "discard";
      recorder.record();
      started();
      await ended;
      if (action === "discard") return "discard";
      // stop() resets the duration. Permission and startup time don't count.
      const status = recorder.getStatus();
      if (!status.isRecording) throw new Error("Recording was interrupted");
      return status.durationMillis < 1000 ? "short" : "send";
    } finally {
      try {
        if (prepared) await recorder.stop();
      } finally {
        await audio.setAudioModeAsync({ allowsRecording: false, playsInSilentMode: false });
      }
    }
  };

  return { finish, done: capture(), get uri() { return uri; } };
}
