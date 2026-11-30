// The Sac Herd mark: the app icon (assets/icon.png), rounded like an app icon.
import { Image } from "expo-image";
import { StyleSheet, View } from "react-native";

const ICON = require("../../assets/icon.png");

export function Logo({ size = 64 }: { size?: number }) {
  const radius = size * 0.225;
  return (
    <View style={{ width: size, height: size, borderRadius: radius, overflow: "hidden", borderWidth: StyleSheet.hairlineWidth, borderColor: "#ffffff22" }}>
      <Image source={ICON} style={{ width: size, height: size }} contentFit="cover" />
    </View>
  );
}
