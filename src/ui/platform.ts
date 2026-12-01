// The iOS build running on an Apple Silicon Mac ("Designed for iPad"): same binary, iPad layout, but no camera
// picker, no haptics, no Live Activity.
import * as Device from "expo-device";
import { Platform } from "react-native";

export const isMac = Platform.OS === "ios" && Device.deviceType === Device.DeviceType.DESKTOP;
