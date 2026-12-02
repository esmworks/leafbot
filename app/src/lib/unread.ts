import type { BotSummary } from '@leafbot/shared';
import { useEffect, useMemo, useState } from 'react';
import { create } from 'zustand';
import { api } from './api';
import { desktop } from './desktop';
import { isHushed, useNotify, type Mutes } from './notify';
import { useLayout } from './layout';
import { useSummaries } from './queries';
import { useUi } from './store';

const KEY = 'leafbot.seen';

/**
 * Per bot, the time of the latest reply the person has seen ('' for none): on every device when the
 * server keeps the marks, on this one otherwise.
 */
export type Seen = Record<string, string>;

function read(): Seen | null {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null') as unknown;
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    return Object.fromEntries(Object.entries(v).filter(([, at]) => typeof at === 'string')) as Seen;
  } catch {
    return null;
  }
}

function write(seen: Seen) {
  try {
    localStorage.setItem(KEY, JSON.stringify(seen));
  } catch {
    // Private windows may refuse; the marks hold for this page.
  }
}

/**
 * Whether the bot wrote after the person last looked. A device that never kept marks (`seen`
 * null) shows nothing as unread; a bot it has no mark for counts every reply.
 */
export function isUnread(summary: Pick<BotSummary, 'botId' | 'repliedAt'>, seen: Seen | null): boolean {
  if (!seen || !summary.repliedAt) return false;
  return summary.repliedAt > (seen[summary.botId] ?? '');
}

/**
 * The marks after a summary update: a device's first list is taken as read, so the badge starts
 * from what arrives next rather than from the whole history; bots no longer listed are dropped.
 */
export function nextSeen(
  seen: Seen | null,
  summaries: readonly Pick<BotSummary, 'botId' | 'repliedAt'>[],
): Seen {
  if (!seen) return Object.fromEntries(summaries.map((s) => [s.botId, s.repliedAt ?? '']));
  const listed = new Set(summaries.map((s) => s.botId));
  return Object.fromEntries(Object.entries(seen).filter(([id]) => listed.has(id)));
}

/** A count fit for a badge: whole, not negative, at most 999. */
export function badgeCount(n: number): number {
  return Number.isFinite(n) ? Math.min(999, Math.max(0, Math.trunc(n))) : 0;
}

/** The page title with the number of bots waiting to be read in front. */
export function titleWithCount(base: string, count: number): string {
  return count > 0 ? `(${badgeCount(count)}) ${base}` : base;
}

/** Per bot, the marks this page has sent to the server and not yet heard back about. */
const pending = new Map<string, string>();

/**
 * The person's marks as the server keeps them for all their devices, with those still on their way
 * there on top, so a list fetched meanwhile does not show a bot read a moment ago as unread.
 */
export function sharedSeen(
  summaries: readonly Pick<BotSummary, 'botId' | 'readAt'>[],
  sending: ReadonlyMap<string, string> = new Map(),
): Seen {
  return Object.fromEntries(summaries.map((s) => [s.botId, sending.get(s.botId) ?? s.readAt ?? '']));
}

function sameSeen(a: Seen | null, b: Seen): boolean {
  if (!a) return false;
  const keys = Object.keys(b);
  return keys.length === Object.keys(a).length && keys.every((k) => a[k] === b[k]);
}

/** Sends marks to the server, which tells the person's other devices. */
function send(marks: { botId: string; at: string | null }[]) {
  if (!marks.length) return;
  for (const m of marks) pending.set(m.botId, m.at ?? '');
  const done = () => {
    for (const m of marks) if (pending.get(m.botId) === (m.at ?? '')) pending.delete(m.botId);
  };
  // A mark that does not get through shows as the server has it at the next list.
  api.markRead(marks).then(done, done);
}

export const useSeen = create<{
  seen: Seen | null;
  /** Whether the server keeps the marks for every device; older servers leave them to each page. */
  shared: boolean;
  sync(summaries: readonly BotSummary[]): void;
  markSeen(botId: string, at: string): void;
  markUnread(botId: string): void;
  markAllSeen(summaries: readonly BotSummary[]): void;
}>((set, get) => ({
  seen: read(),
  shared: false,
  sync: (summaries) => {
    if (summaries.some((s) => s.readAt !== undefined)) {
      const seen = sharedSeen(summaries, pending);
      if (get().shared && sameSeen(get().seen, seen)) return;
      // Kept here too, so the next start shows where reading stopped before the list comes.
      write(seen);
      set({ seen, shared: true });
      return;
    }
    const before = get().seen;
    const seen = nextSeen(before, summaries);
    if (!get().shared && before && Object.keys(before).length === Object.keys(seen).length) return;
    write(seen);
    set({ seen, shared: false });
  },
  markSeen: (botId, at) => {
    const seen = get().seen ?? {};
    if ((seen[botId] ?? '') >= at) return;
    const next = { ...seen, [botId]: at };
    write(next);
    set({ seen: next });
    if (get().shared) send([{ botId, at }]);
  },
  markAllSeen: (summaries) => {
    const next = { ...(get().seen ?? {}) };
    const marks: { botId: string; at: string }[] = [];
    for (const s of summaries)
      if (s.repliedAt && (next[s.botId] ?? '') < s.repliedAt) {
        next[s.botId] = s.repliedAt;
        marks.push({ botId: s.botId, at: s.repliedAt });
      }
    write(next);
    set({ seen: next });
    if (get().shared) send(marks);
  },
  markUnread: (botId) => {
    const next = { ...(get().seen ?? {}), [botId]: '' };
    write(next);
    set({ seen: next });
    if (get().shared) send([{ botId, at: null }]);
  },
}));

/** Whether the person can see the page right now. */
function looking() {
  return document.visibilityState === 'visible' && document.hasFocus();
}

/**
 * The bot's latest reply when it is in a conversation other than the open one, and the person has
 * neither had that conversation open since nor written on here after it. Opening the bot marks
 * it read wherever the reply is, so without this a routine's answer would go unseen.
 */
export function replyElsewhere(
  summary: Pick<BotSummary, 'repliedAt' | 'repliedThreadId'> | undefined,
  open: { id: string; updatedAt?: string },
  seenIn: Readonly<Record<string, string>>,
): string | null {
  const at = summary?.repliedAt;
  const where = summary?.repliedThreadId;
  if (!at || !where || where === open.id) return null;
  if ((seenIn[where] ?? '') >= at) return null;
  if (open.updatedAt && open.updatedAt >= at) return null;
  return where;
}

/** Per conversation, the latest reply of its bot the person has had open, for this page only. */
export const useThreadSeen = create<{
  seenIn: Record<string, string>;
  mark(threadId: string, at: string): void;
}>((set, get) => ({
  seenIn: {},
  mark: (threadId, at) => {
    if ((get().seenIn[threadId] ?? '') >= at) return;
    set({ seenIn: { ...get().seenIn, [threadId]: at } });
  },
}));

/**
 * Marks the open bot's replies as read while the person looks at its chat, and puts the number
 * of bots with unread replies in the page title and on the desktop app's icon.
 */
export function useUnreadTracking() {
  const { data: summaries } = useSummaries();
  const botId = useUi((s) => s.botId);
  const phonePane = useUi((s) => s.phonePane);
  const { phone } = useLayout();
  const seen = useSeen((s) => s.seen);
  const chatShown = !!botId && (!phone || phonePane === 'chat');

  useEffect(() => {
    if (!summaries) return;
    useSeen.getState().sync(summaries);
    useNotify.getState().fromServer(summaries);
  }, [summaries]);

  useEffect(() => {
    const mark = () => {
      if (!chatShown || !looking()) return;
      const at = summaries?.find((s) => s.botId === botId)?.repliedAt;
      if (at) useSeen.getState().markSeen(botId, at);
    };
    mark();
    window.addEventListener('focus', mark);
    document.addEventListener('visibilitychange', mark);
    return () => {
      window.removeEventListener('focus', mark);
      document.removeEventListener('visibilitychange', mark);
    };
  }, [summaries, botId, chatShown]);

  const busy = !!summaries?.some((s) => s.state === 'running' || s.state === 'queued');
  useEffect(() => {
    void desktop?.setBusy?.(busy);
  }, [busy]);

  // A muted bot is left out of the number, as it makes no notification either; so is one whose
  // replies alone are muted.
  const mutes = useNotify((s) => s.mutes);
  const quiet = useNotify((s) => s.quiet);
  const both = useMemo(() => ({ ...quiet, ...mutes }), [mutes, quiet]);
  const now = useMuteClock(both);
  const count =
    summaries?.filter((s) => isUnread(s, seen) && !isHushed({ mutes, quiet }, s.botId, now)).length ?? 0;
  useEffect(() => {
    document.title = titleWithCount('Leaf Bot', count);
    void desktop?.setUnread?.(badgeCount(count));
  }, [count]);
}

/** The time, moved on when the next of these mutes runs out, so what it left out counts again. */
function useMuteClock(mutes: Mutes): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = Date.now();
    const next = Math.min(
      ...Object.values(mutes).filter((until): until is number => typeof until === 'number' && until > t),
    );
    if (!Number.isFinite(next)) return;
    // Timers longer than about 24.8 days fire at once; a later mute is looked at again then.
    const timer = setTimeout(() => setNow(Date.now()), Math.min(next - t + 50, 2 ** 31 - 1));
    return () => clearTimeout(timer);
  }, [mutes, now]);
  return now;
}
