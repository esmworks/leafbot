import type { BotSummary, Room } from '@leafbot/shared';
import type { QueryClient } from '@tanstack/react-query';
import { chatMessagesQuery, mainThreadQuery, roomMessagesQuery } from './queries';

/** How many bots' conversations are read ahead of a click. */
export const PREFETCHED_CHATS = 3;
/** How many rooms are read ahead of a click. */
export const PREFETCHED_ROOMS = 2;

const when = (iso: string | null) => (iso ? Date.parse(iso) || 0 : 0);

/** The bots whose conversation a click is likeliest to open next: written in last, the open one left out. */
export function chatsToPrefetch(
  summaries: readonly BotSummary[],
  open: string | null,
  count = PREFETCHED_CHATS,
): string[] {
  const at = (s: BotSummary) => Math.max(when(s.previewAt), when(s.repliedAt));
  return summaries
    .filter((s) => s.botId !== open)
    .sort((a, b) => at(b) - at(a))
    .slice(0, count)
    .map((s) => s.botId);
}

/** The rooms a click is likeliest to open next: the list comes written in last first, the open one left out. */
export function roomsToPrefetch(
  rooms: readonly Room[],
  open: string | null,
  count = PREFETCHED_ROOMS,
): string[] {
  return rooms
    .filter((r) => r.id !== open)
    .slice(0, count)
    .map((r) => r.id);
}

/** What is read ahead: a bot's main conversation, or a room. */
export type Ahead = { botId: string } | { roomId: string };

/**
 * Reads ahead the conversations of bots and rooms as their chat would read them on a click, so it
 * opens at once: when the page is idle, one after another, since every request shares one channel
 * with what the person is waiting for. A conversation already read and still fresh is not read
 * again. Returns the stop.
 */
export function prefetchChats(qc: QueryClient, ahead: readonly (string | Ahead)[]): () => void {
  const queue = ahead.map((a) => (typeof a === 'string' ? { botId: a } : a));
  let stopped = false;
  let cancel = () => {};
  const idle = (fn: () => void) => {
    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(fn, { timeout: 5_000 });
      cancel = () => window.cancelIdleCallback(id);
    } else {
      const id = setTimeout(fn, 500);
      cancel = () => clearTimeout(id);
    }
  };
  const next = async () => {
    const item = queue.shift();
    if (stopped || !item) return;
    try {
      if ('roomId' in item) await qc.prefetchQuery(roomMessagesQuery(item.roomId));
      else {
        const main = await qc.fetchQuery(mainThreadQuery(item.botId));
        if (!stopped && main) await qc.prefetchQuery(chatMessagesQuery(qc, main.id));
      }
    } catch {
      // Not read ahead: a click reads it as before.
    }
    if (!stopped) idle(() => void next());
  };
  idle(() => void next());
  return () => {
    stopped = true;
    cancel();
  };
}
