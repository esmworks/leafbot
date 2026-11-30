import { LATEST_ANNOUNCEMENT } from '@leafbot/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '@/lib/api';
import { WhatsNew } from './WhatsNew';

function show(
  settings: Record<string, unknown>,
  role = 'member',
  look?: { onComputer: boolean; appBots: unknown },
) {
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  qc.setQueryData(['settings'], settings);
  qc.setQueryData(['session'], { user: { role } });
  if (look) qc.setQueryData(['grok-look'], look);
  return render(
    <QueryClientProvider client={qc}>
      <WhatsNew />
    </QueryClientProvider>,
  );
}

describe('the What’s new window', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('shows the newest highlight once, and closing it marks it seen', async () => {
    const save = vi.spyOn(api, 'updateSettings').mockResolvedValue({} as never);
    show({ seenAnnouncement: null, grokMoveOffered: true });
    expect(screen.getByRole('dialog')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /got it|anladım/i }));
    await waitFor(() => expect(save).toHaveBeenCalledWith({ seenAnnouncement: LATEST_ANNOUNCEMENT }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('shows to those the move offer is never shown to, though its flag stays unset', () => {
    // A member may not import, so the offer never comes and its flag stays false.
    show({ seenAnnouncement: null, grokMoveOffered: false }, 'member');
    expect(screen.getByRole('dialog')).toBeTruthy();
    cleanup();
    // An owner on their own computer without the Grok Bot app is not offered the move either.
    show({ seenAnnouncement: null, grokMoveOffered: false }, 'owner', { onComputer: true, appBots: null });
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('stays closed when seen, behind the move offer, and on an older server', () => {
    show({ seenAnnouncement: LATEST_ANNOUNCEMENT, grokMoveOffered: true });
    expect(screen.queryByRole('dialog')).toBeNull();
    cleanup();
    show({ seenAnnouncement: null, grokMoveOffered: false }, 'admin');
    expect(screen.queryByRole('dialog')).toBeNull();
    cleanup();
    show({ grokMoveOffered: true });
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
