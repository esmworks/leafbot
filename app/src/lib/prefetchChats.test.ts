import type { BotSummary, Room } from '@leafbot/shared';
import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { chatsToPrefetch, prefetchChats, roomsToPrefetch } from './prefetchChats';

const calls: string[] = [];
vi.mock('./api', () => ({
  ApiError: class extends Error {},
  api: {
    mainThread: async (botId: string) => {
      calls.push(`main:${botId}`);
      return { id: `t-${botId}` };
    },
    messages: async (threadId: string, _before?: string, limit?: number) => {
      calls.push(`messages:${threadId}:${limit}`);
      return [{ id: `m-${threadId}` }];
    },
  },
}));

const summary = (botId: string, previewAt: string | null, repliedAt: string | null = null) =>
  ({ botId, previewAt, repliedAt }) as BotSummary;

describe('reading conversations ahead', () => {
  it('picks the bots written in last, leaving out the one on screen', () => {
    const list = [
      summary('a', '2026-11-28T10:00:00Z'),
      summary('b', '2026-11-28T09:00:00Z', '2026-11-28T12:00:00Z'),
      summary('c', null),
      summary('d', '2026-11-28T11:00:00Z'),
    ];
    expect(chatsToPrefetch(list, 'd', 3)).toEqual(['b', 'a', 'c']);
  });

  it('reads each main conversation, then its latest page as the chat would, one after another', async () => {
    calls.length = 0;
    const qc = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000 } } });
    // Read a moment ago: still fresh, so not read again.
    qc.setQueryData(['main-thread', 'b'], { id: 't-b' });
    qc.setQueryData(['messages', 't-b'], [{ id: 'kept' }]);
    prefetchChats(qc, ['a', 'b']);
    await vi.waitFor(() => expect(qc.getQueryData(['messages', 't-a'])).toEqual([{ id: 'm-t-a' }]));
    await new Promise((r) => setTimeout(r, 1_200));
    expect(calls).toEqual(['main:a', 'messages:t-a:50']);
    expect(qc.getQueryData(['messages', 't-b'])).toEqual([{ id: 'kept' }]);
  });

  it('reads the rooms written in last as a room reads them, after the bots, leaving out the open one', async () => {
    const rooms = ['r1', 'r2', 'r3'].map((id) => ({ id }) as Room);
    expect(roomsToPrefetch(rooms, 'r1')).toEqual(['r2', 'r3']);
    calls.length = 0;
    const qc = new QueryClient();
    prefetchChats(qc, ['a', { roomId: 'r2' }]);
    await vi.waitFor(() => expect(qc.getQueryData(['messages', 'r2'])).toEqual([{ id: 'm-r2' }]), {
      timeout: 3_000,
    });
    expect(calls).toEqual(['main:a', 'messages:t-a:50', 'messages:r2:undefined']);
  });

  it('reads nothing more once stopped', async () => {
    calls.length = 0;
    const qc = new QueryClient();
    prefetchChats(qc, ['a'])();
    await new Promise((r) => setTimeout(r, 700));
    expect(calls).toEqual([]);
  });
});
