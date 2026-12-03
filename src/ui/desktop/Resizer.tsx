// The sidebar's right edge on the desktop layout (Mac): drag it to make the sidebar wider or narrower, double
// click it for the default width. A thin strip over the border; it lights up under the pointer and while dragged.
import { useEffect, useState } from "react";
import { View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { useTheme } from "../theme";

/** how wide the strip that takes the pointer is (the line drawn is thinner) */
const GRAB = 13;

// The gesture callbacks only pass plain values on: Reanimated copies what they close over.
function makeGesture(hover: (on: boolean) => void, move: (dx: number) => void, end: (dropped: boolean) => void, reset: () => void) {
  const pan = Gesture.Pan()
    .runOnJS(true)
    .minDistance(2)
    .onUpdate((e) => move(e.translationX))
    .onFinalize((_e, success) => end(success));
  const twice = Gesture.Tap()
    .runOnJS(true)
    .numberOfTaps(2)
    .onEnd((_e, success) => {
      if (success) reset();
    });
  const over = Gesture.Hover()
    .runOnJS(true)
    .onBegin(() => hover(true))
    .onFinalize(() => hover(false));
  return Gesture.Simultaneous(over, Gesture.Race(pan, twice));
}

class EdgeDrag {
  private dragging = false;
  private handlers = { hover: (_on: boolean) => {}, drag: (_dx: number | null) => {}, drop: () => {}, reset: () => {} };
  readonly gesture = makeGesture(
    (on) => this.handlers.hover(on),
    (dx) => {
      this.dragging = true;
      this.handlers.drag(dx);
    },
    (dropped) => {
      if (!this.dragging) return;
      this.dragging = false;
      if (dropped) this.handlers.drop();
      else this.handlers.drag(null);
    },
    () => this.handlers.reset(),
  );
  listen(handlers: EdgeDrag["handlers"]) {
    this.handlers = handlers;
  }
}

/** `onDrag(dx)`: the pointer is dx px from where the drag began (null = called off); `onDrop`: keep it; `onReset`: double click. */
export function SidebarResizer({ onDrag, onDrop, onReset, active }: { onDrag: (dx: number | null) => void; onDrop: () => void; onReset: () => void; /** being dragged now */ active: boolean }) {
  const t = useTheme();
  const [hovered, setHovered] = useState(false);
  const [edge] = useState(() => new EdgeDrag());
  useEffect(() => edge.listen({ hover: setHovered, drag: onDrag, drop: onDrop, reset: onReset }), [edge, onDrag, onDrop, onReset]);
  const on = active || hovered;
  return (
    <GestureDetector gesture={edge.gesture}>
      <View accessibilityLabel="Resize the sidebar" style={{ position: "absolute", top: 0, bottom: 0, right: -Math.floor(GRAB / 2), width: GRAB, zIndex: 5, alignItems: "center", justifyContent: "center" }}>
        {/* an iPad app on a Mac cannot show the Mac's resize cursor: the edge shows itself instead */}
        <View style={{ position: "absolute", top: 0, bottom: 0, width: on ? 3 : 0, backgroundColor: t.colors.accent, opacity: active ? 1 : 0.75 }} />
        {/* the grip, always there: where to take the edge */}
        <View style={{ width: 5, height: 36, borderRadius: 3, backgroundColor: on ? t.colors.accent : t.colors.border }} />
      </View>
    </GestureDetector>
  );
}
