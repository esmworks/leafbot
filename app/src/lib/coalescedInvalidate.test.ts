import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { coalescedInvalidate } from './coalescedInvalidate';

describe('coalescedInvalidate', () => {
  let qc: QueryClient;
  let invalidated: unknown[][];

  beforeEach(() => {
    vi.useFakeTimers();
    qc = new QueryClient();
    invalidated = [];
    vi.spyOn(qc, 'invalidateQueries').mockImplementation(async (filters) => {
      invalidated.push([...(filters?.queryKey ?? [])]);
    });
  });
  afterEach(() => vi.useRealTimers());

  it('refetches at once, then once more for the turns that came close behind', () => {
    const inv = coalescedInvalidate(qc, new Set(['summaries']), 300);
    inv('summaries');
    expect(invalidated).toEqual([['summaries']]);
    inv('summaries');
    inv('summaries');
    expect(invalidated).toHaveLength(1);
    vi.advanceTimersByTime(300);
    expect(invalidated).toHaveLength(2);
    // Nothing more came in the next window: no refetch, and the next ask is at once again.
    vi.advanceTimersByTime(300);
    expect(invalidated).toHaveLength(2);
    inv('summaries');
    expect(invalidated).toHaveLength(3);
  });

  it('keeps the keys of different servers apart', () => {
    const inv = coalescedInvalidate(qc, new Set(['summaries']), 300);
    inv('summaries', 'https://a');
    inv('summaries', 'https://b');
    inv('summaries', 'https://a');
    expect(invalidated).toEqual([
      ['summaries', 'https://a'],
      ['summaries', 'https://b'],
    ]);
    vi.advanceTimersByTime(300);
    expect(invalidated.at(-1)).toEqual(['summaries', 'https://a']);
    expect(invalidated).toHaveLength(3);
  });

  it('invalidates any other key at once', () => {
    const inv = coalescedInvalidate(qc, new Set(['summaries']), 300);
    inv('threads', 'bot-1');
    expect(invalidated).toEqual([['threads', 'bot-1']]);
  });

  it('drops what is still waiting when cancelled', () => {
    const inv = coalescedInvalidate(qc, new Set(['summaries']), 300);
    inv('summaries');
    inv('summaries');
    inv.cancel();
    vi.advanceTimersByTime(300);
    expect(invalidated).toEqual([['summaries']]);
  });
});
