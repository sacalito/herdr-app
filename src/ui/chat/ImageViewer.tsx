// An image from the chat, full screen: pinch to zoom, drag to move, double tap to zoom in and out,
// tap or the X to close.
import { Image } from "expo-image";
import { X } from "lucide-react-native";
import { Modal, StyleSheet, View, useWindowDimensions } from "react-native";
import { Gesture, GestureDetector, GestureHandlerRootView } from "react-native-gesture-handler";
import Animated, { runOnJS, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Tap } from "../kit";
import { closeImage, useOpenImage } from "./store";

export function ImageViewer() {
  const uri = useOpenImage();
  if (!uri) return null;
  return <Viewer uri={uri} />;
}

function Viewer({ uri }: { uri: string }) {
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const scale = useSharedValue(1);
  const start = useSharedValue(1);
  const x = useSharedValue(0);
  const y = useSharedValue(0);
  const startX = useSharedValue(0);
  const startY = useSharedValue(0);

  const settle = () => {
    "worklet";
    if (scale.value <= 1) {
      scale.value = withTiming(1);
      x.value = withTiming(0);
      y.value = withTiming(0);
      return;
    }
    const maxX = (width * (scale.value - 1)) / 2;
    const maxY = (height * (scale.value - 1)) / 2;
    x.value = withTiming(Math.max(-maxX, Math.min(maxX, x.value)));
    y.value = withTiming(Math.max(-maxY, Math.min(maxY, y.value)));
  };

  const pinch = Gesture.Pinch()
    .onStart(() => {
      start.value = scale.value;
    })
    .onUpdate((e) => {
      scale.value = Math.max(0.8, Math.min(6, start.value * e.scale));
    })
    .onEnd(settle);
  const pan = Gesture.Pan()
    .onStart(() => {
      startX.value = x.value;
      startY.value = y.value;
    })
    .onUpdate((e) => {
      if (scale.value <= 1) return;
      x.value = startX.value + e.translationX;
      y.value = startY.value + e.translationY;
    })
    .onEnd(settle);
  const double = Gesture.Tap()
    .numberOfTaps(2)
    .onEnd(() => {
      const zoomed = scale.value > 1.2;
      scale.value = withTiming(zoomed ? 1 : 2.5);
      if (zoomed) {
        x.value = withTiming(0);
        y.value = withTiming(0);
      }
    });
  const single = Gesture.Tap()
    .requireExternalGestureToFail(double)
    .onEnd(() => {
      if (scale.value <= 1.05) runOnJS(closeImage)();
    });
  const gesture = Gesture.Simultaneous(pinch, pan, Gesture.Exclusive(double, single));

  const style = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }, { translateY: y.value }, { scale: scale.value }] }));

  return (
    <Modal visible transparent animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={closeImage}>
      <GestureHandlerRootView style={styles.back}>
        <GestureDetector gesture={gesture}>
          <Animated.View style={[{ width, height }, style]}>
            <Image source={{ uri }} style={{ width, height }} contentFit="contain" />
          </Animated.View>
        </GestureDetector>
        <View style={[styles.close, { top: insets.top + 10 }]}>
          <Tap style={styles.closeBtn} onPress={closeImage} accessibilityLabel="Close">
            <X size={22} color="#fff" />
          </Tap>
        </View>
      </GestureHandlerRootView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  back: { flex: 1, backgroundColor: "rgba(0,0,0,0.96)", alignItems: "center", justifyContent: "center" },
  close: { position: "absolute", right: 14 },
  closeBtn: { width: 40, height: 40, borderRadius: 20, backgroundColor: "rgba(255,255,255,0.16)", alignItems: "center", justifyContent: "center" },
});
