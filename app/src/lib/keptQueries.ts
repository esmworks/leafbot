import { CHAT_PAGE, type BotMaterial } from '@leafbot/shared';
import { dehydrate, hydrate, type DehydratedState, type QueryClient } from '@tanstack/react-query';

/**
 * What the screens of a server reached through the tunnel showed last, kept by the desktop app so
 * that the next time the server opens they are drawn at once and read again behind them, instead of
 * each list and conversation waiting for its answer. Only the lists the first screens show and the
 * latest page of the conversations read last: secrets, connections, people and memory are never
 * kept. Which server and who signed in is the desktop app's to tell apart (a file per server,
 * forgotten when the person signs out).
 */
const FORMAT = 1;

/** The first part of each query key that is kept. */
const KEPT = new Set([
  'session',
  'settings',
  'bots',
  'summaries',
  'groups',
  'rooms',
  'info',
  'today',
  'threads',
  'main-thread',
  'thread',
  'messages',
]);
/** Conversations whose latest page is kept, most recently read first. */
export const KEPT_THREADS = 6;
/** Under what the desktop app writes for one server. */
export const KEPT_MAX_CHARS = 7_000_000;

const kept = (key: readonly unknown[]) => KEPT.has(String(key[0]));

/**
 * The part of the cache worth keeping: loaded lists only, and the latest page of the conversations
 * read last. A full page, so a conversation opened from it still offers its older messages.
 */
export function pickKept(qc: QueryClient): DehydratedState {
  const state = dehydrate(qc, {
    shouldDehydrateQuery: (q) =>
      q.state.status === 'success' && q.state.data !== undefined && kept(q.queryKey),
  });
  const messages = state.queries
    .filter((q) => q.queryKey[0] === 'messages' && Array.isArray(q.state.data))
    .sort((a, b) => b.state.dataUpdatedAt - a.state.dataUpdatedAt);
  const keptThreads = new Set(messages.slice(0, KEPT_THREADS).map((q) => q.queryHash));
  const queries = state.queries
    .filter((q) => q.queryKey[0] !== 'messages' || keptThreads.has(q.queryHash))
    .map((q) =>
      q.queryKey[0] === 'messages' && Array.isArray(q.state.data)
        ? { ...q, state: { ...q.state, data: (q.state.data as unknown[]).slice(-CHAT_PAGE) } }
        : q,
    );
  return { mutations: [], queries };
}

/** The copy as it is kept; without the messages when it would be too large, null when even that is. */
export function serializeKept(state: DehydratedState): string | null {
  const fit = (s: DehydratedState) => {
    const raw = JSON.stringify({ format: FORMAT, state: s });
    return raw.length <= KEPT_MAX_CHARS ? raw : null;
  };
  return fit(state) ?? fit({ ...state, queries: state.queries.filter((q) => q.queryKey[0] !== 'messages') });
}

/** Puts a kept copy into the cache before the first screen asks for it; false when there was none to use. */
export function restoreKept(qc: QueryClient, raw: string | null): boolean {
  if (!raw) return false;
  try {
    const kept = JSON.parse(raw) as { format?: number; state?: DehydratedState };
    if (kept.format !== FORMAT || !Array.isArray(kept.state?.queries)) return false;
    // The entries keep the time they were read, so they count as stale and are read again on use.
    hydrate(qc, kept.state);
    return true;
  } catch {
    return false;
  }
}

/** How a bot is drawn, as the kept bot list has it. */
export interface KeptBot {
  id: string;
  avatar: string;
  color: string;
  material?: BotMaterial;
}

/** The bots a kept copy lists, to draw while the server opens; null when it lists none. */
export function keptBots(raw: string | null): KeptBot[] | null {
  if (!raw) return null;
  try {
    const kept = JSON.parse(raw) as { format?: number; state?: DehydratedState };
    if (kept.format !== FORMAT) return null;
    const list = kept.state?.queries.find((q) => q.queryKey[0] === 'bots' && q.queryKey.length === 1)?.state
      .data;
    if (!Array.isArray(list)) return null;
    const bots = list.filter(
      (b): b is KeptBot =>
        !!b &&
        typeof b === 'object' &&
        typeof (b as KeptBot).id === 'string' &&
        typeof (b as KeptBot).avatar === 'string' &&
        typeof (b as KeptBot).color === 'string',
    );
    return bots.length
      ? bots.map(({ id, avatar, color, material }) => ({ id, avatar, color, material }))
      : null;
  } catch {
    return null;
  }
}

/**
 * Keeps the cache from now on: a while after an answer came in, so a burst of answers is written
 * once. Returns the stop, which drops a write still waiting.
 */
export function keepQueries(qc: QueryClient, write: (text: string) => unknown, delayMs = 2_000): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    timer = null;
    const state = pickKept(qc);
    if (!state.queries.length) return;
    const raw = serializeKept(state);
    // Not kept only means the next opening waits for the answers, as it did before.
    if (raw) void Promise.resolve(write(raw)).catch(() => undefined);
  };
  const off = qc.getQueryCache().subscribe((e) => {
    if (e.type !== 'updated' || e.action.type !== 'success' || timer || !kept(e.query.queryKey)) return;
    timer = setTimeout(flush, delayMs);
  });
  return () => {
    off();
    if (timer) clearTimeout(timer);
    timer = null;
  };
}
