// What every piece of one chat may need: the session, the agent's address and its machine.
import { createContext, useContext } from "react";
import type { ChatFeed, HerdrSession } from "../../core/contract";

export type ChatCtx = { session: HerdrSession; feed: ChatFeed; address: string; machine: string | null; /** the agent's folder, absolute */ folder?: string };
export const ChatContext = createContext<ChatCtx | null>(null);
export const useChat = () => useContext(ChatContext);

/** A terminal address's machine: the part before the slash (none = the host itself). */
export const machineOf = (address: string) => (address.includes("/") ? address.split("/")[0]! : null);
