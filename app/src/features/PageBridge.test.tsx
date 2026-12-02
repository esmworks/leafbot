import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '@/lib/api';
import { PageCallQuestion, usePageBridge } from './PageBridge';

vi.mock('@/lib/api', () => ({ api: { pageCall: vi.fn(), pageAppCall: vi.fn() } }));
const pageCall = vi.mocked(api.pageCall);
const pageAppCall = vi.mocked(api.pageAppCall);

describe('a page writing to its bot', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    pageCall.mockResolvedValue({ result: { threadId: 't1', messageId: 'm1' } });
    pageAppCall.mockResolvedValue({ result: { threadId: 't1', messageId: 'm1' } });
  });
  afterEach(cleanup);

  const bridge = () => {
    render(<PageCallQuestion />);
    return renderHook(() =>
      usePageBridge(
        { kind: 'page', botId: 'b1', path: 'bots/b1/threads/t1/takip.jsx', threadId: 't1' },
        'Tahsilat',
      ),
    ).result.current;
  };

  it('shows the words and sends them, with the conversation, only on the person’s yes', async () => {
    const onRequest = bridge();
    let answer!: Promise<unknown>;
    act(() => {
      answer = onRequest('leafbot/bot.tell', { text: '  Pınar Soğutma 400.000 ödedi  ' });
    });
    expect(await screen.findByText('Pınar Soğutma 400.000 ödedi')).toBeTruthy();
    expect(pageCall).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await expect(answer).resolves.toEqual({ threadId: 't1', messageId: 'm1' });
    expect(pageCall).toHaveBeenCalledWith(
      'b1',
      'bots/b1/threads/t1/takip.jsx',
      'bot.tell',
      { text: 'Pınar Soğutma 400.000 ödedi' },
      true,
      't1',
    );
  });

  it('sends nothing when the person says no, and the page hears it', async () => {
    const onRequest = bridge();
    let answer!: Promise<unknown>;
    act(() => {
      answer = onRequest('leafbot/bot.tell', { text: 'ikinci' });
    });
    fireEvent.click(await screen.findByRole('button', { name: "Don't send" }));
    await expect(answer).rejects.toThrow('said no');
    await waitFor(() => expect(screen.queryByText('ikinci')).toBeNull());
    expect(pageCall).not.toHaveBeenCalled();
    await expect(onRequest('leafbot/bot.tell', { text: '   ' })).rejects.toThrow('Nothing to send');
  });

  it('a saved app sends through its own address, which knows its conversation', async () => {
    render(<PageCallQuestion />);
    const onRequest = renderHook(() => usePageBridge({ kind: 'app', id: 'a1' }, 'Tahsilat')).result.current;
    let answer!: Promise<unknown>;
    act(() => {
      answer = onRequest('leafbot/bot.tell', { text: 'üçüncü' });
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Send' }));
    await answer;
    expect(pageAppCall).toHaveBeenCalledWith('a1', 'bot.tell', { text: 'üçüncü' }, true);
  });
});
