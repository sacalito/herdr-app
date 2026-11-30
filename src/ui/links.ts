// The app's public pages (the website repo: sacalito/sacherd.sacal.dev). Change a URL here, nowhere else.
import { Linking } from "react-native";

export const WEBSITE_URL = "https://sacherd.sacal.dev";
export const PRIVACY_URL = "https://sacherd.sacal.dev/privacy";
export const SUPPORT_URL = "https://sacherd.sacal.dev/support";
export const TERMS_URL = "https://sacherd.sacal.dev/terms";

/** Opens a link in the phone's browser. Nothing happens if no app can open it. */
export const openLink = (url: string) => {
  Linking.openURL(url).catch(() => {});
};
