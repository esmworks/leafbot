import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '@/lib/api';
import { useUi } from '@/lib/store';
import { SearchDialog } from './SearchDialog';
import { usePreview } from './previewStore';

vi.mock('@/lib/api', async (original) => ({
  ...((await original()) as Record<string, unknown>),
  api: {
    bots: vi.fn(),
    session: vi.fn(),
    search: vi.fn(),
    routines: vi.fn(),
    connections: vi.fn(),
    library: vi.fn(),
  },
}));
// The commands bring in the theme, which reads the screen's colour scheme at load.
vi.mock('@/lib/commands', () => ({ paletteCommands: () => [], matchCommands: () => [] }));
vi.mock('./PersonComputer', () => ({ useComputerOffered: () => false }));
vi.mock('@/components/BotAvatar', () => ({ BotAvatar: () => null }));

const bot = { id: 'b1', name: 'Muhasebe', description: '', avatar: null, material: null, color: '#000' };
const routine = { id: 'r1', botId: 'b1', name: 'Haftalık rapor' };
const connection = { id: 'c1', slug: 'drive', name: 'Drive hesabım' };
const file = {
  path: 'b1/rapor-ekim.pdf',
  name: 'rapor-ekim.pdf',
  size: 10,
  modifiedAt: '',
  madeBy: 'bot',
  pinned: false,
  preview: null,
};

function open(query: string) {
  useUi.setState({ botId: 'b1' });
  useUi.getState().openSearch(true, query);
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <SearchDialog />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(api.bots).mockResolvedValue([bot] as never);
  vi.mocked(api.session).mockResolvedValue({ user: { id: 'u1', role: 'member' } } as never);
  vi.mocked(api.search).mockResolvedValue([]);
  vi.mocked(api.routines).mockResolvedValue([routine] as never);
  vi.mocked(api.connections).mockResolvedValue([connection] as never);
  vi.mocked(api.library).mockResolvedValue([file] as never);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  useUi.getState().openSearch(false);
  usePreview.getState().open(null);
});

describe('⌘K: rutin, dosya ve bağlantı', () => {
  it('rutini adıyla bulur ve rutini açar', async () => {
    open('haftalık');
    fireEvent.click(await screen.findByText('Haftalık rapor'));
    expect(useUi.getState().routine).toEqual({ botId: 'b1', routineId: 'r1' });
    expect(useUi.getState().searchOpen).toBe(false);
  });

  it('bağlantıyı adıyla bulur ve bağlantı sayfasını açar', async () => {
    open('drive');
    fireEvent.click(await screen.findByText('Drive hesabım'));
    expect(useUi.getState().apps).toMatchObject({ connectionId: 'c1' });
  });

  it('açık botun kütüphane dosyasını bulur ve önizlemede açar', async () => {
    open('ekim');
    fireEvent.click(await screen.findByText('rapor-ekim.pdf'));
    expect(api.library).toHaveBeenCalledWith('b1');
    expect(usePreview.getState().file).toMatchObject({ botId: 'b1', path: 'b1/rapor-ekim.pdf' });
  });

  it('tek harfte dosya listesini sunucudan istemez', async () => {
    open('r');
    await waitFor(() => expect(api.routines).toHaveBeenCalled());
    expect(api.library).not.toHaveBeenCalled();
  });
});
