import type { BotSummary } from '@leafbot/shared';
import type { QueryClient } from '@tanstack/react-query';
import { chatMessagesQuery, mainThreadQuery } from './queries';

/** How many bots' conversations are read ahead of a click. */
export const PREFETCHED_CHATS = 3;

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

/**
 * Reads ahead the conversations of `botIds` as their chat would read them on a click, so it opens
 * at once: when the page is idle, one after another, since every request shares one channel with
 * what the person is waiting for. A conversation already read and still fresh is not read again.
 * Returns the stop.
 */
export function prefetchChats(qc: QueryClient, botIds: readonly string[]): () => void {
  const queue = [...botIds];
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
    const botId = queue.shift();
    if (stopped || !botId) return;
    try {
      const main = await qc.fetchQuery(mainThreadQuery(botId));
      if (!stopped && main) await qc.prefetchQuery(chatMessagesQuery(qc, main.id));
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
