import { loadStored, writeStored } from '@/lib/stored';

/** Where a conversation's unsent text is kept on this phone, so it outlives leaving and closing. */
export const draftStoreKey = (origin: string | null, threadId: string) =>
  `leafbot.draft.${origin}.${threadId}`;

/**
 * Puts text in a conversation's message box for the person to read and send; nothing is sent. It
 * goes under what the person already started there, not over it. A box that is open takes it up.
 */
export async function addToDraft(origin: string | null, threadId: string, text: string) {
  const key = draftStoreKey(origin, threadId);
  const kept = await loadStored<string>(key);
  writeStored(key, kept?.trim() ? `${kept}\n\n${text}` : text);
}
