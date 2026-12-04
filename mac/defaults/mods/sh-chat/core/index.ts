// The chat core of the sh-chat mod. Everything from src/core/ is the phone app's code, unchanged:
// this file only names what the mod uses, and mac/scripts/build-sh-chat.ts bundles it into
// sh-chat-core.js (run `just sh-chat` in mac/ after changing src/core/ or this folder).

export { AgentChat, Limiter, applySubagents, configOf, CHAT_COPY_VERSION, type ChatCopy, type ChatStore, type ChatDeps } from "../../../../../src/core/chat";
export { Transcript, parseLines, clipJsonLine, contextWindow, claudeProjectDir, toolSummary, classifyUserText } from "../../../../../src/core/transcript";
export { base64Decode, base64Encode, utf8Decode, utf8Encode, Utf8Stream, concat, b64text, shq } from "../../../../../src/core/bytes";
export { parsePrompt, parseActivity, parsePartial, parseResumePicker, parseLogin, parseContinue, parseSetup, parseSelectMenu, parseMode, keysOnScreen, enrichPrompt } from "../../../../../src/core/prompt";
export { LIST_SESSIONS, MAX_SESSIONS, parseSessions, isSessionId } from "../../../../../src/core/sessions";
export { SEARCH, COMMANDS, parseSearch, parseCommands, builtinCommands, searchMessages, mergeHits, hitKey, snippet } from "../../../../../src/core/extras";
export { machineOf, programOf, statusOf, type HcTerminal } from "../../../../../src/core/world-builder";
export { HcError } from "../../../../../src/core/hc";
export type * from "../../../../../src/core/contract";

export { ModHc, hcArgs, MAX_EXEC_S, type HcRun } from "./adapter";
export { ChatHub, toHcTerminal, type HubDeps } from "./hub";
export { Clock, clock, installTimers, type TimerImpl } from "./clock";
export { rowsOf, type Row } from "./rows";
