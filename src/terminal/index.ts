// The terminal view of Sac Herd: xterm.js in a WebView, the key bar, and a demo stream.
export { TerminalView, quotePath, type TerminalColors, type TerminalHandle, type TerminalViewProps } from "./TerminalView";
export { KeyBar, type KeyBarColors, type KeyBarProps } from "./KeyBar";
export { createDemoStream, demoAttach, type DemoStreamOptions } from "./demo-stream";
export { ATOM_ONE_DARK, DEFAULT_TERM_THEME, FONT_SIZE_DEFAULT, FONT_SIZE_MAX, FONT_SIZE_MIN, HISTORY_STEPS, type KeyName, type TermCommand, type TermTheme } from "./protocol";
export { POOL_MAX_PHONE, POOL_MAX_TABLET, POOL_SCROLLBACK, getPoolMax, pooledAddresses, setPoolMax, TerminalPoolHost, clearTerminals, hideTerminal, newSlot, preloadTerminals, pruneTerminals, showTerminal, type PoolRect, type PooledTerminal } from "./TerminalPool";
export { getMacros, macroSteps, macroText, newMacroId, setMacros, subscribeMacros, useMacros, type Macro } from "./macros";
export { getViewOnly, isViewOnly, setViewOnly, setViewOnlyList, subscribeViewOnly, useViewOnly } from "./view-only";
