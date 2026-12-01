// What the chat keeps per agent (drafts, attachment chips, the outbox, the prompt history, the in-chat
// search, terminal inserts, the slash-command cache) is keyed by host AND terminal address: two hosts
// both have a `t4`, and they are not the same agent.

/** One agent on one host: chatKey(profile id, terminal address). Branded, so a bare address cannot slip in. */
export type ChatKey = string & { readonly __chatKey: true };

const SEP = "\n";

export const chatKey = (profileId: string, address: string) => `${profileId}${SEP}${address}` as ChatKey;

export function splitKey(key: ChatKey): { profileId: string; address: string } {
  const i = key.indexOf(SEP);
  return { profileId: key.slice(0, i), address: key.slice(i + 1) };
}
