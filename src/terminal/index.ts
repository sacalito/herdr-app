// The terminal view of Sac Herd: xterm.js in a WebView, the key bar, and a demo stream.
export { TerminalView, quotePath, type TerminalColors, type TerminalHandle, type TerminalViewProps } from "./TerminalView";
export { KeyBar, type KeyBarColors, type KeyBarProps } from "./KeyBar";
export { createDemoStream, demoAttach, type DemoStreamOptions } from "./demo-stream";
export { ATOM_ONE_DARK, DEFAULT_TERM_THEME, FONT_SIZE_DEFAULT, FONT_SIZE_MAX, FONT_SIZE_MIN, HISTORY_STEPS, type KeyName, type TermTheme } from "./protocol";
export { POOL_MAX, POOL_SCROLLBACK, TerminalPoolHost, clearTerminals, hideTerminal, newSlot, pruneTerminals, showTerminal, type PoolRect, type PooledTerminal } from "./TerminalPool";
