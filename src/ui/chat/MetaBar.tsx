// The line under the Chat | Terminal control: the agent's model, its effort, its permission mode and how full
// its context is. Tap the model to switch it (/model), the effort to set it (/effort), the mode to pick one (shift+tab
// until Claude Code's own mode line shows it; Codex: one shift+tab), the ring to compact when the context is getting full.
import { ChevronDown, Gauge, Shield, ShieldCheck, ShieldOff, Sparkles, Map as MapIcon } from "lucide-react-native";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import Svg, { Circle } from "react-native-svg";
import type { ChatMeta, HerdrSession } from "../../core/contract";
import { parseMode } from "../../core/prompt";
import * as haptics from "../haptics";
import { Tap } from "../kit";
import { sheet, toast } from "../overlay";
import { font, themed, useTheme } from "../theme";
import { setRunning } from "./commands";
import { PickSheet } from "./PickSheet";

const MODELS = [
  { name: "opus", title: "Opus", sub: "The most capable, for hard problems" },
  { name: "sonnet", title: "Sonnet", sub: "Fast and capable, for everyday work" },
  { name: "haiku", title: "Haiku", sub: "The quickest, for small tasks" },
  { name: "default", title: "Default", sub: "Whatever this agent is set up to use" },
];

const EFFORTS = [
  { name: "low", title: "Low", sub: "Quickest answers, least thinking" },
  { name: "medium", title: "Medium", sub: "Balanced" },
  { name: "high", title: "High", sub: "Thinks more on hard steps" },
  { name: "xhigh", title: "Extra high", sub: "Thinks a lot more" },
  { name: "max", title: "Max", sub: "As much as it takes" },
];
const effortTitle = (e: string) => EFFORTS.find((x) => x.name === e)?.title ?? e;

const MODES: Record<string, { label: string; icon: typeof Shield; tone: "muted" | "accent" | "working" | "blocked" }> = {
  default: { label: "Asks first", icon: Shield, tone: "muted" },
  acceptEdits: { label: "Accepts edits", icon: ShieldCheck, tone: "accent" },
  plan: { label: "Plan mode", icon: MapIcon, tone: "working" },
  auto: { label: "Auto", icon: Sparkles, tone: "accent" },
  bypassPermissions: { label: "Bypasses permissions", icon: ShieldOff, tone: "blocked" },
};
const MODE_ROWS = [
  { key: "default", sub: "Asks before edits and commands" },
  { key: "acceptEdits", sub: "Edits files without asking, asks for commands" },
  { key: "plan", sub: "Reads and plans, changes nothing" },
  { key: "auto", sub: "Decides by itself what is safe to run" },
  { key: "bypassPermissions", sub: "Never asks (only if the session was started with it)" },
];
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Presses shift+tab until Claude Code's own mode line shows `target` (at most one full turn of the cycle). Never
 * while a question is open: there shift+tab answers it ("Yes, allow all edits during this session").
 */
async function switchMode(session: HerdrSession, address: string, target: string): Promise<boolean> {
  for (let i = 0; i <= 6; i++) {
    const screen = await session.read(address, 0);
    const now = parseMode(screen);
    if (now === null) throw new Error("answer the open question first");
    if (now === target) return true;
    if (i === 6) break;
    await session.keys(address, ["shift+tab"]);
    await wait(350);
  }
  return false;
}

/** "claude-opus-5-5" -> "Opus 5.5" */
export function modelName(model: string) {
  const m = /^claude-([a-z]+)-(\d+(?:-\d+)?)/.exec(model);
  if (!m) return model.replace(/^claude-/, "");
  return `${m[1]![0]!.toUpperCase()}${m[1]!.slice(1)} ${m[2]!.replace("-", ".")}`;
}

const useStyles = themed((t) => ({
  bar: { flexDirection: "row", alignItems: "center", gap: t.d(7, 5), paddingHorizontal: 14, height: t.d(38, 30), backgroundColor: t.colors.background, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.colors.border },
  chip: { flexDirection: "row", alignItems: "center", gap: t.d(5, 4), height: t.d(26, 21), paddingHorizontal: t.d(9, 7), borderRadius: t.d(13, 6), backgroundColor: t.colors.hover },
  chipText: { color: t.colors.muted, fontFamily: font.medium, fontSize: t.d(12.5, 11.5) },
  pct: { fontFamily: font.medium, fontSize: t.d(12.5, 11.5), fontVariant: ["tabular-nums"] },
}));

function Ring({ pct, color, track }: { pct: number; color: string; track: string }) {
  const r = 6.5;
  const c = 2 * Math.PI * r;
  return (
    <Svg width={18} height={18} viewBox="0 0 18 18">
      <Circle cx={9} cy={9} r={r} stroke={track} strokeWidth={2.6} fill="none" />
      <Circle cx={9} cy={9} r={r} stroke={color} strokeWidth={2.6} fill="none" strokeDasharray={`${(c * Math.min(100, Math.max(0, pct))) / 100} ${c}`} strokeLinecap="round" transform="rotate(-90 9 9)" />
    </Svg>
  );
}

export function MetaBar({ meta, session, address, feedKey, working }: { meta: ChatMeta; session: HerdrSession; address: string; feedKey: string; working: boolean }) {
  const s = useStyles();
  const t = useTheme();
  const [picking, setPicking] = useState<null | "model" | "effort" | "mode">(null);
  // the transcript tells the mode only with the next message: the one just picked is shown until then
  const [picked, setPicked] = useState<{ from: string | undefined; mode: string } | null>(null);
  // the transcript moved on: what it says wins from now on
  if (picked && picked.from !== meta.mode) setPicked(null);
  const claude = !meta.model || meta.model.startsWith("claude");
  const modeKey = picked && picked.from === meta.mode ? picked.mode : meta.mode;
  const mode = modeKey ? MODES[modeKey] ?? { label: modeKey, icon: Shield, tone: "muted" as const } : null;
  const pct = meta.contextPct;
  const pctColor = pct === undefined ? t.colors.dim : pct >= 85 ? t.colors.blocked : pct >= 70 ? t.colors.working : t.colors.muted;
  const toneColor = { muted: t.colors.muted, accent: t.colors.accent, working: t.colors.working, blocked: t.colors.blocked };

  const run = (command: string) => {
    setRunning(address, `Running ${command.split(" ")[0]}…`, feedKey);
    session.send(address, command).catch((e) => toast(`${command}: ${e instanceof Error ? e.message : String(e)}`));
  };

  const context = () =>
    sheet({
      title: `Context ${pct}% full`,
      message: pct !== undefined && pct >= 70 ? "It is getting full. Compacting summarizes the conversation so far and frees most of it; the agent keeps the summary." : "Plenty of room left. Compacting summarizes the conversation so far and frees most of the context.",
      actions: [
        { label: "Compact now", hint: "/compact", disabled: working, onPress: () => run("/compact") },
        { label: "Start fresh", hint: "/clear", danger: true, disabled: working, onPress: () => run("/clear") },
      ],
    });

  return (
    <View style={s.bar}>
      {!!meta.model && (
        <Tap style={s.chip} onPress={() => setPicking("model")} accessibilityLabel={`Model ${modelName(meta.model)}. Change`}>
          <Text style={s.chipText}>{modelName(meta.model)}</Text>
          <ChevronDown size={13} color={t.colors.dim} />
        </Tap>
      )}
      {claude && !!meta.model && (
        <Tap style={s.chip} onPress={() => setPicking("effort")} accessibilityLabel={`Effort ${meta.effort ? effortTitle(meta.effort) : "not known"}. Change`}>
          <Gauge size={13} color={t.colors.dim} strokeWidth={2.2} />
          <Text style={s.chipText}>{meta.effort ? effortTitle(meta.effort) : "Effort"}</Text>
        </Tap>
      )}
      {mode && (
        <Tap
          style={s.chip}
          haptic={false}
          accessibilityLabel={`${mode.label}. Change the mode`}
          onPress={() => {
            haptics.select();
            if (claude) setPicking("mode");
            else session.keys(address, ["shift+tab"]).catch((e) => toast(`Mode: ${e instanceof Error ? e.message : String(e)}`));
          }}
        >
          <mode.icon size={13} color={toneColor[mode.tone]} strokeWidth={2.2} />
          <Text style={[s.chipText, { color: toneColor[mode.tone] }]}>{mode.label}</Text>
        </Tap>
      )}
      <View style={{ flex: 1 }} />
      {pct !== undefined && (
        <Tap style={[s.chip, { backgroundColor: "transparent", paddingHorizontal: 4 }]} onPress={context} accessibilityLabel={`Context ${pct} percent full`}>
          <Ring pct={pct} color={pctColor} track={t.colors.hover} />
          <Text style={[s.pct, { color: pctColor }]}>{pct}%</Text>
        </Tap>
      )}
      {picking === "model" && (
        <PickSheet
          title="Model"
          tall={false}
          empty=""
          rows={MODELS.map((m) => ({ key: m.name, title: m.title, sub: m.sub, badge: meta.model?.includes(m.name) ? "Now" : undefined }))}
          onClose={() => setPicking(null)}
          onPick={(row) => {
            setPicking(null);
            haptics.bump();
            run(`/model ${row.key}`);
          }}
        />
      )}
      {picking === "mode" && (
        <PickSheet
          title="Mode"
          tall={false}
          empty=""
          rows={MODE_ROWS.map((m) => ({ key: m.key, title: MODES[m.key]!.label, sub: m.sub, badge: modeKey === m.key ? "Now" : undefined }))}
          onClose={() => setPicking(null)}
          onPick={(row) => {
            setPicking(null);
            haptics.bump();
            const from = meta.mode;
            switchMode(session, address, row.key).then(
              (ok) => {
                if (ok) setPicked({ from, mode: row.key });
                toast(ok ? `${MODES[row.key]!.label}` : `${MODES[row.key]!.label} is not available in this session`);
              },
              (e: unknown) => toast(`Mode: ${e instanceof Error ? e.message : String(e)}`),
            );
          }}
        />
      )}
      {picking === "effort" && (
        <PickSheet
          title="Effort"
          tall={false}
          empty=""
          rows={EFFORTS.map((e) => ({ key: e.name, title: e.title, sub: e.sub, badge: meta.effort === e.name ? "Now" : undefined }))}
          onClose={() => setPicking(null)}
          onPick={(row) => {
            setPicking(null);
            haptics.bump();
            run(`/effort ${row.key}`);
          }}
        />
      )}
    </View>
  );
}
