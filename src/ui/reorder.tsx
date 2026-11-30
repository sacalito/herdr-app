// A list whose rows are dragged up and down by a handle (Home > Spaces in "Reorder" mode).
// Rows have one fixed height. The row under the finger lifts and follows it; the others slide out of the way;
// near the top or bottom edge the page scrolls by itself. Letting go calls onMove(id, newIndex).
import { GripVertical } from "lucide-react-native";
import { type ReactNode } from "react";
import { StyleSheet, View, useWindowDimensions } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, { runOnJS, scrollTo, useAnimatedStyle, useDerivedValue, useFrameCallback, useSharedValue, withTiming, type AnimatedRef, type SharedValue } from "react-native-reanimated";
import * as haptics from "./haptics";
import { useTheme } from "./theme";

export type ReorderScroll = { ref: AnimatedRef<Animated.ScrollView>; offset: SharedValue<number> };

type Shared = {
  /** index of the row being dragged, -1 = none */
  active: SharedValue<number>;
  /** how far the dragged row is from its own slot */
  drag: SharedValue<number>;
  /** the slot the dragged row is over now */
  target: SharedValue<number>;
};

const EDGE = 110;
const SPEED = 9;

export function ReorderList({ ids, rowHeight, renderRow, onMove, onDragging, scroll }: { ids: string[]; rowHeight: number; renderRow: (id: string, index: number) => ReactNode; onMove: (id: string, to: number) => void; onDragging?: (on: boolean) => void; scroll?: ReorderScroll }) {
  const active = useSharedValue(-1);
  const target = useSharedValue(-1);
  const finger = useSharedValue(0); // translation of the finger since the drag began
  const fingerY = useSharedValue(0); // where the finger is on the screen
  const startOffset = useSharedValue(0);
  const count = ids.length;
  const { height: windowHeight } = useWindowDimensions();

  // the row follows the finger, plus whatever the page scrolled under it, and never leaves the list
  const drag = useDerivedValue(() => {
    if (active.value < 0) return 0;
    const scrolled = scroll ? scroll.offset.value - startOffset.value : 0;
    const raw = finger.value + scrolled;
    return Math.max(-active.value * rowHeight, Math.min((count - 1 - active.value) * rowHeight, raw));
  });

  // auto-scroll while the finger rests near an edge
  useFrameCallback(() => {
    if (active.value < 0 || !scroll) return;
    if (fingerY.value < EDGE + 40) scrollTo(scroll.ref, 0, Math.max(0, scroll.offset.value - SPEED), false);
    else if (fingerY.value > windowHeight - EDGE) scrollTo(scroll.ref, 0, scroll.offset.value + SPEED, false);
  });

  const shared: Shared = { active, drag, target };

  const begin = (index: number, absoluteY: number) => {
    "worklet";
    active.value = index;
    target.value = index;
    finger.value = 0;
    fingerY.value = absoluteY;
    startOffset.value = scroll ? scroll.offset.value : 0;
    runOnJS(haptics.bump)();
    if (onDragging) runOnJS(onDragging)(true);
  };
  const move = (translationY: number, absoluteY: number) => {
    "worklet";
    if (active.value < 0) return;
    finger.value = translationY;
    fingerY.value = absoluteY;
    const slot = Math.max(0, Math.min(count - 1, Math.round(active.value + drag.value / rowHeight)));
    if (slot !== target.value) {
      target.value = slot;
      runOnJS(haptics.select)();
    }
  };
  const commit = (index: number, to: number) => {
    if (to !== index && ids[index]) onMove(ids[index], to);
    onDragging?.(false);
    // the new order arrives as new `ids`; the rows are let go on the same pass
    active.value = -1;
    target.value = -1;
  };
  const end = () => {
    "worklet";
    if (active.value < 0) return;
    runOnJS(commit)(active.value, target.value);
  };

  return (
    <View>
      {ids.map((id, i) => (
        <Row key={id} index={i} height={rowHeight} shared={shared} begin={begin} move={move} end={end}>
          {renderRow(id, i)}
        </Row>
      ))}
    </View>
  );
}

function Row({ index, height, shared, begin, move, end, children }: { index: number; height: number; shared: Shared; begin: (i: number, y: number) => void; move: (dy: number, y: number) => void; end: () => void; children: ReactNode }) {
  const t = useTheme();
  const { active, drag, target } = shared;

  const pan = Gesture.Pan()
    .activeOffsetY([-2, 2])
    .failOffsetX([-28, 28])
    .onBegin((e) => begin(index, e.absoluteY))
    .onUpdate((e) => move(e.translationY, e.absoluteY))
    .onFinalize(() => end());

  const style = useAnimatedStyle(() => {
    const a = active.value;
    if (a < 0) return { transform: [{ translateY: 0 }, { scale: 1 }], zIndex: 0, shadowOpacity: 0, elevation: 0 };
    if (a === index) return { transform: [{ translateY: drag.value }, { scale: 1.02 }], zIndex: 10, shadowOpacity: 0.4, elevation: 12 };
    const to = target.value;
    const shift = index > a && index <= to ? -height : index < a && index >= to ? height : 0;
    return { transform: [{ translateY: withTiming(shift, { duration: 160 }) }, { scale: 1 }], zIndex: 0, shadowOpacity: 0, elevation: 0 };
  });

  return (
    <Animated.View style={[styles.row, { height, backgroundColor: t.colors.background }, style]}>
      <View style={{ flex: 1, minWidth: 0 }}>{children}</View>
      <GestureDetector gesture={pan}>
        <View style={styles.handle} accessibilityLabel="Drag to reorder" hitSlop={6}>
          <GripVertical size={20} color={t.colors.dim} />
        </View>
      </GestureDetector>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", shadowColor: "#000", shadowRadius: 14, shadowOffset: { width: 0, height: 6 } },
  handle: { width: 52, alignSelf: "stretch", alignItems: "center", justifyContent: "center" },
});
