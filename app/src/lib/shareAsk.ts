import type { Network } from '@/components/NetworkIcon';

/**
 * The card that asks someone who uses the app to tell others about it. It waits until the app was
 * opened on a few different days, so it reaches people who have come back to it rather than someone
 * trying it for the first time, and it shows once: closing it or choosing a network puts it away.
 */
export type ShareAskState = { days: string[]; done: boolean };

/** Days on which the app was opened before the card shows. */
export const SHARE_ASK_DAYS = 3;

const KEY = 'leafbot.shareAsk';

/** The site a post points to; nothing about the person or their server goes with it. */
export const SITE_URL = 'https://www.leafbot.app';

/** The networks with a page that opens a new post ready to send, in the order shown. */
export const NETWORKS: { id: Network; name: string }[] = [
  { id: 'x', name: 'X' },
  { id: 'threads', name: 'Threads' },
  { id: 'bluesky', name: 'Bluesky' },
  { id: 'linkedin', name: 'LinkedIn' },
  { id: 'reddit', name: 'Reddit' },
  { id: 'facebook', name: 'Facebook' },
];

/** The day of `now` on this device's clock, such as 2026-11-29. */
export function dayOf(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** The state with `day` counted; only as many days as the card waits for are kept. */
export function noteDay(state: ShareAskState, day: string): ShareAskState {
  if (state.done || state.days.includes(day)) return state;
  return { ...state, days: [...state.days, day].slice(-SHARE_ASK_DAYS) };
}

export function shareAskDue(state: ShareAskState): boolean {
  return !state.done && state.days.length >= SHARE_ASK_DAYS;
}

export function readShareAsk(): ShareAskState {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    if (raw && typeof raw === 'object') {
      const { days, done } = raw as Partial<ShareAskState>;
      return {
        days: Array.isArray(days) ? days.filter((d): d is string => typeof d === 'string') : [],
        done: done === true,
      };
    }
  } catch {
    // Unreadable storage counts as a first day.
  }
  return { days: [], done: false };
}

export function keepShareAsk(state: ShareAskState) {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    // Without storage the card is put away until the app opens again.
  }
}

/** The page of `network` that opens a new post with `text` and the site's address. */
export function shareUrl(network: Network, text: string): string {
  const q = (params: Record<string, string>) => new URLSearchParams(params).toString();
  const both = `${text} ${SITE_URL}`;
  switch (network) {
    case 'x':
      return `https://x.com/intent/post?${q({ text, url: SITE_URL })}`;
    case 'threads':
      return `https://www.threads.com/intent/post?${q({ text: both })}`;
    case 'bluesky':
      return `https://bsky.app/intent/compose?${q({ text: both })}`;
    case 'linkedin':
      return `https://www.linkedin.com/sharing/share-offsite/?${q({ url: SITE_URL })}`;
    case 'reddit':
      return `https://www.reddit.com/submit?${q({ url: SITE_URL, title: text })}`;
    case 'facebook':
      return `https://www.facebook.com/sharer/sharer.php?${q({ u: SITE_URL })}`;
  }
}
