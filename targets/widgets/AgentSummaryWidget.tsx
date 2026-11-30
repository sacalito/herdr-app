// Home-screen / Lock Screen widget: "2 need you · 3 working". Rendered by expo-widgets in the widget
// extension's own runtime: everything the layout needs must be inside the function (no imports used at
// runtime, no module constants, no hooks). Data comes from updateAgentSummary() in ./index.ts.

import { HStack, Spacer, Text, VStack } from "@expo/ui/swift-ui";
import { containerBackground, font, foregroundStyle, padding, widgetURL } from "@expo/ui/swift-ui/modifiers";
import { createWidget, type WidgetEnvironment } from "expo-widgets";

export type AgentSummary = { needs: number; working: number; done: number; updatedAt?: number };

const AgentSummaryWidget = (props: AgentSummary, environment: WidgetEnvironment) => {
  "widget";
  const needs = props.needs ?? 0;
  const working = props.working ?? 0;
  const done = props.done ?? 0;
  const bg = "#16191d";
  const amber = "#e5c07b";
  const blue = "#61afef";
  const green = "#98c379";
  const dim = "#8b929c";
  const line =
    needs + working + done === 0
      ? "No agents"
      : [needs ? `${needs} need you` : "", working ? `${working} working` : "", done ? `${done} done` : ""]
          .filter(Boolean)
          .join(" · ");

  if (environment.widgetFamily === "accessoryInline") {
    return <Text modifiers={[widgetURL("sacherd://")]}>{line}</Text>;
  }
  if (environment.widgetFamily === "accessoryCircular") {
    return (
      <VStack modifiers={[containerBackground("clear", "widget"), widgetURL("sacherd://")]}>
        <Text modifiers={[font({ weight: "bold", size: 22 })]}>{`${needs}`}</Text>
        <Text modifiers={[font({ size: 9 })]}>need you</Text>
      </VStack>
    );
  }
  if (environment.widgetFamily === "accessoryRectangular") {
    return (
      <VStack alignment="leading" modifiers={[containerBackground("clear", "widget"), widgetURL("sacherd://")]}>
        <Text modifiers={[font({ weight: "bold", size: 13 })]}>Sac Herd</Text>
        <Text modifiers={[font({ size: 13 })]}>{`${needs} need you`}</Text>
        <Text modifiers={[font({ size: 13 })]}>{`${working} working · ${done} done`}</Text>
      </VStack>
    );
  }
  if (environment.widgetFamily === "systemMedium") {
    return (
      <HStack spacing={16} modifiers={[containerBackground(bg, "widget"), padding({ all: 8 }), widgetURL("sacherd://")]}>
        <VStack alignment="leading" spacing={2}>
          <Text modifiers={[font({ weight: "bold", size: 40 }), foregroundStyle(amber)]}>{`${needs}`}</Text>
          <Text modifiers={[font({ size: 13 }), foregroundStyle(dim)]}>need you</Text>
        </VStack>
        <VStack alignment="leading" spacing={2}>
          <Text modifiers={[font({ weight: "bold", size: 40 }), foregroundStyle(blue)]}>{`${working}`}</Text>
          <Text modifiers={[font({ size: 13 }), foregroundStyle(dim)]}>working</Text>
        </VStack>
        <VStack alignment="leading" spacing={2}>
          <Text modifiers={[font({ weight: "bold", size: 40 }), foregroundStyle(green)]}>{`${done}`}</Text>
          <Text modifiers={[font({ size: 13 }), foregroundStyle(dim)]}>done</Text>
        </VStack>
        <Spacer />
      </HStack>
    );
  }
  return (
    <VStack alignment="leading" spacing={4} modifiers={[containerBackground(bg, "widget"), widgetURL("sacherd://")]}>
      <Text modifiers={[font({ weight: "semibold", size: 13 }), foregroundStyle(dim)]}>Sac Herd</Text>
      <Spacer />
      <Text modifiers={[font({ weight: "bold", size: 34 }), foregroundStyle(amber)]}>{`${needs}`}</Text>
      <Text modifiers={[font({ size: 13 }), foregroundStyle(dim)]}>need you</Text>
      <Text modifiers={[font({ size: 13 }), foregroundStyle(blue)]}>{`${working} working · ${done} done`}</Text>
    </VStack>
  );
};

export default createWidget<AgentSummary>("AgentSummary", AgentSummaryWidget, { needs: 0, working: 0, done: 0 });
