import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { useState, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { usePageVersion } from './pageVersion';

const stat = vi.fn();
vi.mock('@/lib/api', () => ({ api: { fileStat: (...a: unknown[]) => stat(...a) } }));

afterEach(() => {
  cleanup();
  stat.mockReset();
});

const Wrapper = ({ children }: { children: ReactNode }) => {
  const [client] = useState(() => new QueryClient());
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
};

describe('usePageVersion', () => {
  it('turns stale when a later check finds a different file, and reload clears it', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      stat.mockResolvedValue({ modifiedAt: '2026-12-02T10:00:00Z', size: 10 });
      const { result } = renderHook(() => usePageVersion('b2', 'p.html'), { wrapper: Wrapper });
      // No IntersectionObserver in this test window: the card counts as in view, and is checked often.
      await waitFor(() => expect(stat).toHaveBeenCalledTimes(1));
      stat.mockResolvedValue({ modifiedAt: '2026-12-02T10:05:00Z', size: 12 });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_500);
      });
      await waitFor(() => expect(result.current.stale).toBe(true));
      act(() => result.current.reload());
      expect(result.current.stale).toBe(false);
      expect(result.current.reloads).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
