// Interactive notification categories for agent pushes (item 1). The server side (herdr-web) sends APNs / FCM
// pushes with `categoryIdentifier` (iOS: aps.category) set to one of these; the app answers the actions with
// terminal.keys / terminal.send. Call registerNotificationCategories() once at start (idempotent).
// Every action opens the app: answering needs the SSH key (Keychain read) and a live session.
//
// Response handling (app side):
//   Notifications.addNotificationResponseReceivedListener((r) => {
//     r.actionIdentifier === ACTION.approve / ACTION.deny / ACTION.reply (r.userText = the typed reply)
//     r.notification.request.content.data.address = the agent's terminal address
//   });

import { Platform } from "react-native";

/** Agent is blocked on a permission prompt: Approve / Deny / Reply. */
export const CATEGORY_PROMPT = "agentPrompt";
/** Agent finished its turn: Reply. */
export const CATEGORY_DONE = "agentDone";

export const ACTION = {
  approve: "approve",
  deny: "deny",
  reply: "reply",
} as const;

export async function registerNotificationCategories(): Promise<void> {
  if (Platform.OS === "web") return;
  let N: typeof import("expo-notifications");
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    N = require("expo-notifications");
  } catch {
    return; // not in this build
  }
  const reply = {
    identifier: ACTION.reply,
    buttonTitle: "Reply",
    textInput: { placeholder: "Tell the agent…", submitButtonTitle: "Send" },
    options: { opensAppToForeground: true },
  };
  await N.setNotificationCategoryAsync(CATEGORY_PROMPT, [
    { identifier: ACTION.approve, buttonTitle: "Approve", options: { opensAppToForeground: true, isAuthenticationRequired: true } },
    { identifier: ACTION.deny, buttonTitle: "Deny", options: { opensAppToForeground: true, isDestructive: true, isAuthenticationRequired: true } },
    reply,
  ]);
  await N.setNotificationCategoryAsync(CATEGORY_DONE, [reply]);
}
