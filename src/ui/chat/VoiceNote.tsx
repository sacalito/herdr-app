// The mic stays mounted through a hold. Once a swipe decides the outcome, lifting the finger does nothing.
import { RecordingPresets, requestRecordingPermissionsAsync, setAudioModeAsync, useAudioRecorder, useAudioRecorderState, type AudioRecorder } from "expo-audio";
import { File } from "expo-file-system";
import { ArrowUp, ChevronLeft, ChevronUp, Lock, Mic, Trash2 } from "lucide-react-native";
import { useEffect, useRef, useState } from "react";
import { StyleSheet, Text, View, type ViewStyle } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, { FadeIn, FadeOut, cancelAnimation, useAnimatedStyle, useSharedValue, withRepeat, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { Spinner } from "../bits";
import * as haptics from "../haptics";
import { Tap } from "../kit";
import { toast } from "../overlay";
import { font, themed, useTheme } from "../theme";
import { startVoiceRecording } from "./voice-recording";

// HIGH_QUALITY selects AAC in an m4a container on both phones (LOW_QUALITY is 3gp on Android).
const VOICE = { ...RecordingPresets.HIGH_QUALITY, numberOfChannels: 1, bitRate: 64000 };
const CANCEL = 88;
const LOCK = 70;

const useStyles = themed((t) => ({
  // drawn over the row (text box included, which stays focused so the keyboard stays up), leaving the mic uncovered
  bar: { position: "absolute", left: 0, top: 0, bottom: 0, right: 44, zIndex: 1, flexDirection: "row", alignItems: "center", gap: 8, paddingLeft: 10, backgroundColor: t.colors.popover },
  dot: { width: 9, height: 9, borderRadius: 5, backgroundColor: t.colors.ansi1 },
  timer: { fontFamily: font.medium, fontVariant: ["tabular-nums"], fontSize: 16, color: t.colors.foreground },
  center: { flex: 1, alignItems: "center", overflow: "hidden" },
  slide: { flexDirection: "row", alignItems: "center", gap: 2 },
  label: { fontFamily: font.medium, fontSize: 13.5, color: t.colors.muted },
  lock: { position: "absolute", bottom: 54, width: 40, height: 68, borderRadius: 20, backgroundColor: t.colors.popover, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border, alignItems: "center", justifyContent: "center", gap: 6 },
}));

function Timer({ recorder }: { recorder: AudioRecorder }) {
  const s = useStyles();
  const seconds = Math.floor(useAudioRecorderState(recorder, 250).durationMillis / 1000);
  const pulse = useSharedValue(1);
  useEffect(() => {
    pulse.value = withRepeat(withTiming(0.25, { duration: 600 }), -1, true);
    return () => cancelAnimation(pulse);
  }, [pulse]);
  const dot = useAnimatedStyle(() => ({ opacity: pulse.value }));
  return (
    <>
      <Animated.View style={[s.dot, dot]} />
      <Text style={s.timer}>{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</Text>
    </>
  );
}

const hint = () => toast("Hold to record, release to send", "info");

export function VoiceNote({ active, round, onRecording, onSend }: { active: boolean; round: ViewStyle; onRecording: (recording: boolean) => void; onSend: (uri: string) => Promise<void> }) {
  const s = useStyles();
  const t = useTheme();
  const recorder = useAudioRecorder(VOICE);
  const current = useRef<ReturnType<typeof startVoiceRecording> | null>(null);
  const [phase, setPhase] = useState<"idle" | "starting" | "recording" | "sending">("idle");
  const [locked, setLocked] = useState(false);
  const visible = useRef(active);
  const send = useRef(onSend);
  useEffect(() => { send.current = onSend; }, [onSend]);
  useEffect(() => {
    visible.current = active;
    return () => {
      visible.current = false;
      current.current?.finish("discard");
    };
  }, [active]);

  const begin = async () => {
    if (!visible.current || current.current) return;
    setPhase("starting");
    onRecording(true);
    const note = startVoiceRecording(recorder, { requestRecordingPermissionsAsync, setAudioModeAsync }, () => {
      haptics.bump();
      setPhase("recording");
    });
    current.current = note;
    try {
      const result = await note.done;
      if (result === "denied") return toast("The microphone is not allowed for Sac Herd. Turn it on in Settings.");
      if (result === "discard") return;
      if (result === "short") return hint();
      if (!note.uri) throw new Error("No recording was saved");
      setPhase("sending");
      await send.current(note.uri);
    } catch (e) {
      toast(`Voice note: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      if (note.uri) {
        try { new File(note.uri).delete(); } catch {}
      }
      current.current = null;
      setLocked(false);
      setPhase("idle");
      onRecording(false);
    }
  };

  const discard = () => {
    haptics.warn();
    current.current?.finish("discard");
  };
  const lock = () => {
    if (!current.current) return;
    haptics.tap();
    setLocked(true);
  };
  const release = () => current.current?.finish("send");

  const swipe = useSharedValue<"waiting" | "holding" | "decided">("waiting");
  const x = useSharedValue(0);
  const y = useSharedValue(0);
  const gesture = usePanGesture({
    enabled: active && !locked && phase !== "sending",
    activateAfterLongPress: 450,
    shouldCancelWhenOutside: false,
    onBegin: () => {
      "worklet";
      swipe.value = "waiting";
      x.value = y.value = 0;
    },
    onActivate: () => {
      "worklet";
      swipe.value = "holding";
      scheduleOnRN(begin);
    },
    onUpdate: (e) => {
      "worklet";
      if (swipe.value !== "holding") return;
      x.value = Math.min(0, e.translationX);
      y.value = Math.min(0, e.translationY);
      if (x.value <= -CANCEL) {
        swipe.value = "decided";
        scheduleOnRN(discard);
      } else if (y.value <= -LOCK) {
        swipe.value = "decided";
        scheduleOnRN(lock);
      }
    },
    onFinalize: (e) => {
      "worklet";
      if (swipe.value === "waiting") scheduleOnRN(hint);
      if (swipe.value === "holding") {
        if (e.canceled) scheduleOnRN(discard);
        else scheduleOnRN(release);
      }
    },
  });
  const slide = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }], opacity: Math.max(0, 1 + x.value / CANCEL) }));
  const lift = useAnimatedStyle(() => ({ transform: [{ translateY: y.value * 0.2 }, { scale: 1 - y.value / 400 }] }));
  const button = [round, { backgroundColor: t.colors.accent }];
  const sending = phase === "sending";

  return (
    <>
      {phase !== "idle" && (
        <Animated.View entering={FadeIn.duration(140)} exiting={FadeOut.duration(120)} style={s.bar}>
          {phase === "starting" && <Spinner size={16} color={t.colors.muted} />}
          {phase === "recording" && <Timer recorder={recorder} />}
          <View style={s.center}>
            {sending ? <Text style={s.label}>Sending voice note…</Text> : !locked && (
              <Animated.View style={[s.slide, slide]}>
                <ChevronLeft size={16} color={t.colors.muted} />
                <Text numberOfLines={1} style={s.label}>Slide to cancel</Text>
              </Animated.View>
            )}
          </View>
          {locked && !sending && (
            <Tap style={round} onPress={discard} haptic={false} accessibilityLabel="Discard voice note">
              <Trash2 size={20} color={t.colors.ansi1} />
            </Tap>
          )}
        </Animated.View>
      )}
      <Animated.View entering={FadeIn.duration(140)} exiting={FadeOut.duration(100)}>
        {phase === "recording" && !locked && (
          <Animated.View pointerEvents="none" entering={FadeIn.duration(140)} exiting={FadeOut.duration(100)} style={[s.lock, lift]}>
            <ChevronUp size={18} color={t.colors.muted} />
            <Lock size={17} color={t.colors.accent} />
          </Animated.View>
        )}
        {sending ? (
          <View style={button}><Spinner size={18} color={t.colors.accent_foreground} /></View>
        ) : locked ? (
          <Tap style={button} onPress={release} scale={0.88} haptic={false} accessibilityLabel="Send voice note">
            <ArrowUp size={21} color={t.colors.accent_foreground} strokeWidth={2.6} />
          </Tap>
        ) : (
          <GestureDetector gesture={gesture}>
            <Animated.View accessible accessibilityRole="button" accessibilityLabel="Hold to record a voice note" style={button}>
              <Mic size={21} color={t.colors.accent_foreground} />
            </Animated.View>
          </GestureDetector>
        )}
      </Animated.View>
    </>
  );
}
