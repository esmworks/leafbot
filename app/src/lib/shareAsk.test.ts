import { describe, expect, it } from 'vitest';
import { dayOf, NETWORKS, noteDay, SITE_URL, shareAskDue, shareUrl, type ShareAskState } from './shareAsk';

const fresh: ShareAskState = { days: [], done: false };

describe('share ask', () => {
  it('waits for the third day the app was opened', () => {
    let s = noteDay(fresh, '2026-11-27');
    s = noteDay(s, '2026-11-27');
    s = noteDay(s, '2026-11-28');
    expect(shareAskDue(s)).toBe(false);
    s = noteDay(s, '2026-11-29');
    expect(shareAskDue(s)).toBe(true);
  });

  it('keeps only as many days as it waits for', () => {
    let s = fresh;
    for (const d of ['2026-11-01', '2026-11-02', '2026-11-03', '2026-11-04']) s = noteDay(s, d);
    expect(s.days).toEqual(['2026-11-02', '2026-11-03', '2026-11-04']);
  });

  it('stays away once put away', () => {
    const s: ShareAskState = { days: ['a', 'b', 'c'], done: true };
    expect(shareAskDue(s)).toBe(false);
    expect(noteDay(s, 'd')).toBe(s);
  });

  it('names the day on the device clock', () => {
    expect(dayOf(new Date(2026, 0, 5, 23, 30))).toBe('2026-01-05');
  });

  it('sends only the text and the site address to every network', () => {
    for (const { id } of NETWORKS) {
      const url = new URL(shareUrl(id, 'Hello there'));
      expect(url.protocol).toBe('https:');
      const values = [...url.searchParams.values()].join(' ');
      expect(values).toContain(SITE_URL);
      expect(values.replace(SITE_URL, '').replace('Hello there', '').trim()).toBe('');
    }
  });
});
