// A list whose rows are moved by holding and dragging, like the iOS home screen (Home: the spaces of a machine,
// and the machines). Each row says which part of it is held (`grip`: the whole row, or only a header).
// Hold it: the row lifts (haptic). Let go without moving = `onHold` (the row's menu). Move = drag: the row follows
// the finger, the others slide out of the way (haptic on each new slot), near the top or bottom edge the page
// scrolls by itself, and letting go calls onMove(id, newIndex). Rows may have different heights (measured).
import { useEffect, useRef, type ReactElement, type ReactNode } from "react";
import { View, useWindowDimensions, type LayoutChangeEvent } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, { runOnJS, scrollTo, useAnimatedStyle, useDerivedValue, useFrameCallback, useSharedValue, withTiming, type AnimatedRef, type SharedValue } from "react-native-reanimated";
import * as haptics from "./haptics";
import { useTheme } from "./theme";

export type ReorderScroll = { ref: AnimatedRef<Animated.ScrollView>; offset: SharedValue<number> };
/** Wraps the part of a row that is held (the whole row, or its header). `onHold`: held and let go without moving. */
export type Grip = (node: ReactElement, onHold?: () => void) => ReactElement;

type Shared = {
  /** index of the row being held, -1 = none */
  active: SharedValue<number>;
  /** how far the held row is from its own slot */
  drag: SharedValue<number>;
  /** the slot the held row is over now */
  target: SharedValue<number>;
  /** row heights, by index */
  heights: SharedValue<number[]>;
};
type Api = {
  begin: (index: number, x: number, y: number, absoluteY: number) => void;
  move: (index: number, x: number, y: number, absoluteY: number) => void;
  /** true = it was a hold (no drag) */
  end: (index: number) => boolean;
};

/** `press` (a mouse): the pointer moves this far with the button down before the row lifts (pt) */
const PRESS_SLOP = 4;
/** how long a row is held before it lifts (ms) */
const HOLD = 450;
/** how far the finger moves after the lift before it is a drag, not a hold (pt) */
const SLOP = 8;
const EDGE = 110;
const SPEED = 9;

const topOf = (h: number[], i: number) => {
  "worklet";
  let y = 0;
  for (let k = 0; k < i; k++) y += h[k] ?? 0;
  return y;
};

export function ReorderList({ ids, renderRow, onMove, onDragging, scroll, background, press }: { ids: string[]; renderRow: (id: string, index: number, grip: Grip) => ReactNode; onMove: (id: string, to: number) => void; onDragging?: (on: boolean) => void; scroll?: ReorderScroll; /** row background while lifted (default: the card colour) */ background?: string; /** desktop (a mouse): press and drag lifts the row at once, no still hold first (then `onHold` never fires) */ press?: boolean }) {
  const active = useSharedValue(-1);
  const target = useSharedValue(-1);
  const moved = useSharedValue(false);
  const finger = useSharedValue(0); // vertical travel of the finger since the lift
  const fingerY = useSharedValue(0); // where the finger is on the screen
  const start = useSharedValue({ x: 0, y: 0, offset: 0 });
  const heights = useSharedValue<number[]>([]);
  const measured = useRef(new Map<string, number>());
  const { height: windowHeight } = useWindowDimensions();

  const key = ids.join("\n");
  useEffect(() => {
    heights.set(key ? key.split("\n").map((id) => measured.current.get(id) ?? 0) : []);
  }, [key, heights]);
  const onLayout = (id: string) => (e: LayoutChangeEvent) => {
    measured.current.set(id, e.nativeEvent.layout.height);
    heights.set(ids.map((x) => measured.current.get(x) ?? 0));
  };

  // the row follows the finger, plus whatever the page scrolled under it, and never leaves the list
  const dragOf = () => {
    "worklet";
    const a = active.value;
    if (a < 0) return 0;
    const h = heights.value;
    const scrolled = scroll ? scroll.offset.value - start.value.offset : 0;
    const top = topOf(h, a);
    return Math.max(-top, Math.min(topOf(h, h.length) - top - (h[a] ?? 0), finger.value + scrolled));
  };
  const drag = useDerivedValue(dragOf);

  // the slot the held row is over: it passes a row once its edge crosses that row's middle
  const retarget = () => {
    "worklet";
    const a = active.value;
    if (a < 0 || !moved.value) return;
    const h = heights.value;
    const top = topOf(h, a) + dragOf();
    const bottom = top + (h[a] ?? 0);
    let to = a;
    let y = 0;
    for (let j = 0; j < h.length; j++) {
      const mid = y + (h[j] ?? 0) / 2;
      if (j < a && mid > top) to--;
      else if (j > a && mid < bottom) to++;
      y += h[j] ?? 0;
    }
    if (to !== target.value) {
      target.set(to);
      runOnJS(haptics.select)();
    }
  };

  // auto-scroll while a dragged row rests near an edge
  useFrameCallback(() => {
    if (active.value < 0 || !moved.value || !scroll) return;
    if (fingerY.value < EDGE + 40) scrollTo(scroll.ref, 0, Math.max(0, scroll.offset.value - SPEED), false);
    else if (fingerY.value > windowHeight - EDGE) scrollTo(scroll.ref, 0, scroll.offset.value + SPEED, false);
    else return;
    retarget();
  });

  const finish = () => {
    onDragging?.(false);
    active.set(-1);
    target.set(-1);
    moved.set(false);
  };
  const commit = (index: number, to: number) => {
    if (to !== index && ids[index]) onMove(ids[index], to);
    // the new order arrives as new `ids`; the rows are let go on the same pass
    finish();
  };

  const api: Api = {
    begin: (index, x, y, absoluteY) => {
      "worklet";
      if (active.value >= 0) return;
      active.set(index);
      target.set(index);
      moved.set(false);
      finger.set(0);
      fingerY.set(absoluteY);
      start.set({ x, y, offset: scroll ? scroll.offset.value : 0 });
      runOnJS(haptics.bump)();
      if (onDragging) runOnJS(onDragging)(true);
    },
    move: (index, x, y, absoluteY) => {
      "worklet";
      if (active.value !== index) return;
      const dx = x - start.value.x;
      const dy = y - start.value.y;
      if (!moved.value && dx * dx + dy * dy > SLOP * SLOP) moved.set(true);
      finger.set(dy);
      fingerY.set(absoluteY);
      retarget();
    },
    end: (index) => {
      "worklet";
      if (active.value !== index) return false;
      const hold = !moved.value;
      if (hold) runOnJS(finish)();
      else runOnJS(commit)(index, target.value);
      return hold;
    },
  };
  const shared: Shared = { active, drag, target, heights };

  return (
    <View>
      {ids.map((id, i) => (
        <Row key={id} index={i} shared={shared} background={background} onLayout={onLayout(id)}>
          {renderRow(id, i, (node, onHold) => (
            <Hold index={i} api={api} onHold={onHold} press={press}>
              {node}
            </Hold>
          ))}
        </Row>
      ))}
    </View>
  );
}

/** the held part of a row: a pan that starts only after a still hold, so taps and scrolling pass through */
function Hold({ index, api, onHold, press, children }: { index: number; api: Api; onHold?: () => void; press?: boolean; children: ReactNode }) {
  const pan = (press ? Gesture.Pan().minDistance(PRESS_SLOP) : Gesture.Pan().activateAfterLongPress(HOLD))
    .onStart((e) => api.begin(index, e.translationX, e.translationY, e.absoluteY))
    .onUpdate((e) => api.move(index, e.translationX, e.translationY, e.absoluteY))
    .onFinalize(() => {
      if (api.end(index) && onHold) runOnJS(onHold)();
    });
  return (
    <GestureDetector gesture={pan}>
      <View collapsable={false}>{children}</View>
    </GestureDetector>
  );
}

function Row({ index, shared, background, onLayout, children }: { index: number; shared: Shared; background?: string; onLayout: (e: LayoutChangeEvent) => void; children: ReactNode }) {
  const t = useTheme();
  const { active, drag, target, heights } = shared;

  const style = useAnimatedStyle(() => {
    const a = active.value;
    if (a < 0) return { transform: [{ translateY: 0 }, { scale: 1 }], zIndex: 0, shadowOpacity: 0, elevation: 0 };
    if (a === index) return { transform: [{ translateY: drag.value }, { scale: withTiming(1.03, { duration: 140 }) }], zIndex: 10, shadowOpacity: 0.35, elevation: 12 };
    const to = target.value;
    const h = heights.value[a] ?? 0;
    const shift = index > a && index <= to ? -h : index < a && index >= to ? h : 0;
    return { transform: [{ translateY: withTiming(shift, { duration: 160 }) }, { scale: 1 }], zIndex: 0, shadowOpacity: 0, elevation: 0 };
  });

  return (
    <Animated.View onLayout={onLayout} style={[{ backgroundColor: background ?? t.colors.background, shadowColor: "#000", shadowRadius: 14, shadowOffset: { width: 0, height: 6 } }, style]}>
      {children}
    </Animated.View>
  );
}
