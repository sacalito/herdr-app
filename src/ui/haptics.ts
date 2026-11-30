// Haptics on key actions. Nothing on web (the preview) or when turned off in Settings.
import * as Haptics from "expo-haptics";
import { Platform } from "react-native";
import { prefs } from "./prefs";

const on = () => Platform.OS !== "web" && prefs().haptics;
const run = (p: () => Promise<void>) => {
  if (on()) p().catch(() => {});
};

/** a row or button was pressed */
export const tap = () => run(() => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light));
/** something was sent, picked or toggled */
export const bump = () => run(() => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium));
/** a segmented control or picker moved */
export const select = () => run(() => Haptics.selectionAsync());
export const success = () => run(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success));
export const warn = () => run(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning));
export const fail = () => run(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error));
