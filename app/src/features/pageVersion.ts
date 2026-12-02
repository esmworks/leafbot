import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';

/** How often a page on screen is asked whether the bot has made a new version of it. */
export const PAGE_CHECK_MS = 10_000;

/**
 * Tells when the file of a page on screen has changed since the page was drawn: the page keeps what
 * it shows, so the person is not thrown to a new version in the middle of reading, and `stale` lets
 * the card offer to load it. `reload` takes the new version as the one shown and counts a reload,
 * which the card gives its frame as a key.
 */
export function usePageVersion(botId: string, path: string) {
  // The card element, as a callback ref, to know when it is on screen.
  const [card, setCard] = useState<HTMLElement | null>(null);
  const [visible, setVisible] = useState(typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (!card || typeof IntersectionObserver === 'undefined') return;
    const watch = new IntersectionObserver(([entry]) => setVisible(!!entry?.isIntersecting));
    watch.observe(card);
    return () => watch.disconnect();
  }, [card]);
  // Asked once as the page is drawn, to know what it shows, then again only while it is on screen.
  // Nothing is kept from an earlier card of the same page, which may have shown an older version.
  const { data } = useQuery({
    queryKey: ['page-stat', botId, path],
    queryFn: () => api.fileStat(botId, path),
    refetchInterval: visible ? PAGE_CHECK_MS : false,
    retry: false,
    gcTime: 0,
  });
  const stamp = data ? `${data.modifiedAt}|${data.size}` : null;
  // What the page shows: the first version heard of, until the person loads a newer one.
  const [taken, setTaken] = useState<string | null>(null);
  if (stamp && taken === null) setTaken(stamp);
  const [reloads, setReloads] = useState(0);
  return {
    track: setCard,
    stale: !!stamp && taken !== null && stamp !== taken,
    reloads,
    reload: () => {
      setTaken(stamp);
      setReloads((n) => n + 1);
    },
  };
}
