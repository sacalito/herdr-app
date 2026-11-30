// herdr-core client: everything the UI needs from src/core.
export { createSession, isFatal, BACKOFF_MS, type SessionExtras } from "./session";
export { HcClient, HcError, FRAME, FrameReader, frame } from "./hc";
export { WorldBuilder, programOf, statusOf, spaceColor, machineOf, PALETTE } from "./world-builder";
export { runLayout, split as splitId } from "./layout";
export { AgentChat, Limiter } from "./chat";
export { Transcript, toolSummary, parseLines, claudeProjectDir } from "./transcript";
export { parsePrompt } from "./prompt";
export { base64Decode, base64Encode, utf8Decode, utf8Encode, Utf8Stream } from "./bytes";
export type * from "./contract";
