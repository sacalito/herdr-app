// Live Activity (Lock Screen + Dynamic Island): "2 need you · 3 working". Same runtime rules as the widget:
// self-contained function, no imports used at runtime. Started / updated / ended by updateAgentSummary().

import { HStack, Image, Spacer, Text, VStack } from "@expo/ui/swift-ui";
import { font, foregroundStyle, padding } from "@expo/ui/swift-ui/modifiers";
import { createLiveActivity, type LiveActivityEnvironment } from "expo-widgets";

import type { AgentSummary } from "./AgentSummaryWidget";

const AgentActivity = (props: AgentSummary, environment: LiveActivityEnvironment) => {
  "widget";
  const needs = props.needs ?? 0;
  const working = props.working ?? 0;
  const amber = environment.isLuminanceReduced ? "#ffffff" : "#e5c07b";
  const blue = environment.isLuminanceReduced ? "#ffffff" : "#61afef";
  const symbol = needs > 0 ? "exclamationmark.bubble.fill" : "terminal.fill";
  return {
    banner: (
      <HStack spacing={12} modifiers={[padding({ all: 14 })]}>
        <Image systemName={symbol} color={needs > 0 ? amber : blue} />
        <VStack alignment="leading" spacing={2}>
          <Text modifiers={[font({ weight: "bold", size: 16 })]}>{needs > 0 ? `${needs} need you` : working > 0 ? "Agents working" : "All done"}</Text>
          <Text modifiers={[font({ size: 13 }), foregroundStyle(blue)]}>{`${working} working`}</Text>
        </VStack>
        <Spacer />
      </HStack>
    ),
    compactLeading: <Image systemName={symbol} color={needs > 0 ? amber : blue} />,
    compactTrailing: <Text modifiers={[foregroundStyle(needs > 0 ? amber : blue)]}>{needs > 0 ? `${needs}` : `${working}`}</Text>,
    minimal: <Text modifiers={[foregroundStyle(needs > 0 ? amber : blue)]}>{needs > 0 ? `${needs}` : `${working}`}</Text>,
    expandedLeading: (
      <VStack alignment="leading" modifiers={[padding({ all: 8 })]}>
        <Text modifiers={[font({ weight: "bold", size: 22 }), foregroundStyle(amber)]}>{`${needs}`}</Text>
        <Text modifiers={[font({ size: 12 })]}>need you</Text>
      </VStack>
    ),
    expandedTrailing: (
      <VStack alignment="trailing" modifiers={[padding({ all: 8 })]}>
        <Text modifiers={[font({ weight: "bold", size: 22 }), foregroundStyle(blue)]}>{`${working}`}</Text>
        <Text modifiers={[font({ size: 12 })]}>working</Text>
      </VStack>
    ),
  };
};

export default createLiveActivity<AgentSummary>("AgentActivity", AgentActivity);
