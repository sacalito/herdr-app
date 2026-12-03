// The iOS build running on an Apple Silicon Mac ("Designed for iPad"): same binary, iPad layout, but no camera
// picker, no haptics, no Live Activity.
import * as Device from "expo-device";
import { Platform } from "react-native";

export const isMac = Platform.OS === "ios" && Device.deviceType === Device.DeviceType.DESKTOP;

/**
 * The desktop layout (sidebar always there, tabs on top, Settings as a pop-up): every Mac. The web preview
 * takes it with EXPO_PUBLIC_DESKTOP=1, to look at it without a Mac.
 */
export const isDesktop: boolean = isMac || (Platform.OS === "web" && process.env.EXPO_PUBLIC_DESKTOP === "1");
