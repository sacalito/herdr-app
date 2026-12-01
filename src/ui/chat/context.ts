// What every piece of one chat may need: the session, the agent's address and its machine, and the key
// (host + address) its per-agent state is kept under.
import { createContext, useContext } from "react";
import type { ChatFeed, HerdrSession } from "../../core/contract";
import { useSessionControl } from "../session-context";
import { chatKey, type ChatKey } from "./key";

export type ChatCtx = { session: HerdrSession; feed: ChatFeed; address: string; key: ChatKey; machine: string | null; /** the agent's folder, absolute */ folder?: string };
export const ChatContext = createContext<ChatCtx | null>(null);
export const useChat = () => useContext(ChatContext);

/** A terminal address's machine: the part before the slash (none = the host itself). */
export const machineOf = (address: string) => (address.includes("/") ? address.split("/")[0]! : null);

/** The profile (host) a session belongs to; the active one when the session is not among the open ones. */
export function useProfileIdOf(session: HerdrSession | null | undefined): string {
  const { entries, profile } = useSessionControl();
  return entries.find((e) => e.session === session)?.profile.id ?? profile?.id ?? "";
}

/** The key one agent's chat state is kept under: its host and its address. */
export function useChatKey(session: HerdrSession | null | undefined, address: string): ChatKey {
  return chatKey(useProfileIdOf(session), address);
}
