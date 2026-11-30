// Names as shown, when the real one is empty (a tab made by herdr-web has no name until renamed).
import type { Tab } from "../core/contract";

export const tabTitle = (tab: Tab, index: number) => tab.name || tab.program?.name || `Tab ${index + 1}`;
