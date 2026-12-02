// The line under the Chat | Terminal control: the agent's model, its effort, its permission mode and how full
// its context is. Tap the model to switch it (/model), the effort to set it (/effort), the mode to cycle it
// (shift+tab, as in Claude Code), the ring to compact when the context is getting full.
import { ChevronDown, Gauge, Shield, ShieldCheck, ShieldOff, Map as MapIcon } from "lucide-react-native";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import Svg, { Circle } from "react-native-svg";
import type { ChatMeta, HerdrSession } from "../../core/contract";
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
  bypassPermissions: { label: "Bypasses permissions", icon: ShieldOff, tone: "blocked" },
};

/** "claude-opus-5-5" -> "Opus 5.5" */
export function modelName(model: string) {
  const m = /^claude-([a-z]+)-(\d+(?:-\d+)?)/.exec(model);
  if (!m) return model.replace(/^claude-/, "");
  return `${m[1]![0]!.toUpperCase()}${m[1]!.slice(1)} ${m[2]!.replace("-", ".")}`;
}

const useStyles = themed((t) => ({
  bar: { flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 14, height: 38, backgroundColor: t.colors.background, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.colors.border },
  chip: { flexDirection: "row", alignItems: "center", gap: 5, height: 26, paddingHorizontal: 9, borderRadius: 13, backgroundColor: t.colors.hover },
  chipText: { color: t.colors.muted, fontFamily: font.medium, fontSize: 12.5 },
  pct: { fontFamily: font.medium, fontSize: 12.5, fontVariant: ["tabular-nums"] },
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
  const [picking, setPicking] = useState<null | "model" | "effort">(null);
  const claude = !meta.model || meta.model.startsWith("claude");
  const mode = meta.mode ? MODES[meta.mode] ?? { label: meta.mode, icon: Shield, tone: "muted" as const } : null;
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
          accessibilityLabel={`${mode.label}. Tap to switch the mode`}
          onPress={() => {
            haptics.select();
            session.keys(address, ["shift+tab"]).catch((e) => toast(`Mode: ${e instanceof Error ? e.message : String(e)}`));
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
