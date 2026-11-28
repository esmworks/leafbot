import { CHAT_PAGE } from '@leafbot/shared';
import { QueryClient } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  KEPT_MAX_CHARS,
  KEPT_THREADS,
  keepQueries,
  keptBots,
  pickKept,
  restoreKept,
  serializeKept,
} from './keptQueries';

const keys = (qc: QueryClient) => pickKept(qc).queries.map((q) => q.queryKey[0]);

afterEach(() => {
  vi.useRealTimers();
});

describe('kept screens', () => {
  it('keeps the first screens and never secrets, connections or memory', () => {
    const qc = new QueryClient();
    qc.setQueryData(['bots'], [{ id: 'b1' }]);
    qc.setQueryData(['session'], { authenticated: true });
    qc.setQueryData(['vault'], [{ name: 'token' }]);
    qc.setQueryData(['connections'], []);
    qc.setQueryData(['memory'], []);
    expect(keys(qc).sort()).toEqual(['bots', 'session']);
  });

  it('keeps a full page of the conversations read last', () => {
    const qc = new QueryClient();
    const now = Date.now();
    for (let i = 0; i < KEPT_THREADS + 2; i++)
      qc.setQueryData(
        ['messages', `t${i}`],
        Array.from({ length: 120 }, (_, n) => n),
        { updatedAt: now + i },
      );
    const kept = pickKept(qc).queries;
    expect(kept).toHaveLength(KEPT_THREADS);
    // The two read longest ago go.
    expect(kept.map((q) => q.queryKey[1])).not.toContain('t0');
    expect(kept.map((q) => q.queryKey[1])).not.toContain('t1');
    const messages = kept[0]!.state.data as number[];
    // A full page, its latest messages: the conversation still offers the older ones.
    expect(messages).toHaveLength(CHAT_PAGE);
    expect(messages.at(-1)).toBe(119);
  });

  it('leaves the messages out when the copy would be too large', () => {
    const qc = new QueryClient();
    qc.setQueryData(['bots'], [{ id: 'b1' }]);
    qc.setQueryData(['messages', 't'], [{ text: 'x'.repeat(KEPT_MAX_CHARS) }]);
    const raw = serializeKept(pickKept(qc));
    expect(raw).not.toBeNull();
    const back = new QueryClient();
    expect(restoreKept(back, raw)).toBe(true);
    expect(back.getQueryData(['bots'])).toEqual([{ id: 'b1' }]);
    expect(back.getQueryData(['messages', 't'])).toBeUndefined();
  });

  it('draws a kept copy at once and counts it as stale', () => {
    const qc = new QueryClient();
    qc.setQueryData(['messages', 't'], [{ id: 'm1' }], { updatedAt: Date.now() - 60_000 });
    const raw = serializeKept(pickKept(qc));
    const back = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000 } } });
    expect(restoreKept(back, raw)).toBe(true);
    expect(back.getQueryData(['messages', 't'])).toEqual([{ id: 'm1' }]);
    expect(back.getQueryState(['messages', 't'])?.dataUpdatedAt).toBeLessThan(Date.now() - 30_000);
  });

  it('uses nothing that is not a kept copy', () => {
    const qc = new QueryClient();
    expect(restoreKept(qc, null)).toBe(false);
    expect(restoreKept(qc, 'not json')).toBe(false);
    expect(restoreKept(qc, JSON.stringify({ format: 99, state: { queries: [], mutations: [] } }))).toBe(
      false,
    );
  });

  it('names the bots a kept copy lists, and none from what is no kept copy', () => {
    const qc = new QueryClient();
    qc.setQueryData(
      ['bots'],
      [{ id: 'b1', name: 'Ivy', avatar: 'object:chat', color: '#2b8152', material: 'flat' }],
    );
    expect(keptBots(serializeKept(pickKept(qc)))).toEqual([
      { id: 'b1', avatar: 'object:chat', color: '#2b8152', material: 'flat' },
    ]);
    expect(keptBots(null)).toBeNull();
    expect(keptBots('not json')).toBeNull();
    const empty = new QueryClient();
    empty.setQueryData(['bots'], []);
    expect(keptBots(serializeKept(pickKept(empty)))).toBeNull();
  });

  it('writes once after a burst of answers, and nothing after it stopped', async () => {
    vi.useFakeTimers();
    const qc = new QueryClient();
    const write = vi.fn();
    const stop = keepQueries(qc, write, 1000);
    await qc.fetchQuery({ queryKey: ['bots'], queryFn: () => [{ id: 'b1' }] });
    await qc.fetchQuery({ queryKey: ['summaries'], queryFn: () => [] });
    await qc.fetchQuery({ queryKey: ['vault'], queryFn: () => [] });
    vi.advanceTimersByTime(1000);
    expect(write).toHaveBeenCalledTimes(1);
    await qc.fetchQuery({ queryKey: ['rooms'], queryFn: () => [] });
    stop();
    vi.advanceTimersByTime(1000);
    expect(write).toHaveBeenCalledTimes(1);
  });
});
