// Over-the-air JS updates (expo-updates) from sacherd.sacal.dev/updates. At every start the app checks by
// itself and uses a downloaded update at the next start; Settings > "Check for updates" does it now.
// How updates are published: CLAUDE.md -> OTA updates.
import * as Updates from "expo-updates";

/** What JS is running: "embedded" (the one built into the app), "update 1a2b3c4d", or "dev" (no expo-updates). */
export function otaLabel(): string {
  if (!Updates.isEnabled) return "dev";
  if (Updates.isEmbeddedLaunch || !Updates.updateId) return "embedded";
  return `update ${Updates.updateId.slice(0, 8)}`;
}

/** Asks the update server now and downloads what it offers. True = a new update (or a rollback) is ready. */
export async function fetchOta(): Promise<boolean> {
  if (!Updates.isEnabled) return false;
  const check = await Updates.checkForUpdateAsync();
  if (!check.isAvailable && !check.isRollBackToEmbedded) return false;
  const fetched = await Updates.fetchUpdateAsync();
  return fetched.isNew || fetched.isRollBackToEmbedded;
}

/** Restart into the downloaded update. */
export const restartIntoOta = () => {
  Updates.reloadAsync().catch(() => {});
};
