import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PersonAvatar } from '@/components/PersonAvatar';
import { api } from '@/lib/api';
import { personPicture } from '@/lib/picture';
import { toast } from 'sonner';
import { ProfilePhoto } from './ProfilePhoto';

vi.mock('@/lib/api', () => ({ api: { setPersonAvatar: vi.fn(), removePersonAvatar: vi.fn() } }));
vi.mock('@/lib/picture', () => ({ personPicture: vi.fn() }));
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));
const me = vi.hoisted(() => ({ value: undefined as unknown }));
vi.mock('@/lib/queries', () => ({
  useMyPerson: () => me.value,
  useSettings: () => ({ data: { userName: 'Ayşe Yılmaz' } }),
}));

const small = 'data:image/jpeg;base64,/9j/AAAA';
const person = (avatar: string | null | undefined) => ({
  id: 'p1',
  username: 'ayse',
  displayName: 'Ayşe Yılmaz',
  avatar,
});

function show() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <ProfilePhoto />
    </QueryClientProvider>,
  );
}
const pick = (file: File) =>
  fireEvent.change(screen.getByTestId('profile-photo-input'), { target: { files: [file] } });

beforeEach(() => {
  me.value = person(null);
  vi.mocked(api.setPersonAvatar).mockResolvedValue(person(small) as never);
  vi.mocked(api.removePersonAvatar).mockResolvedValue(person(null) as never);
  vi.mocked(personPicture).mockResolvedValue(small);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('profil fotoğrafı', () => {
  it('seçilen resim küçültülüp kişinin kendi kimliğiyle gönderilir', async () => {
    show();
    pick(new File(['x'], 'ben.png', { type: 'image/png' }));
    await waitFor(() => expect(api.setPersonAvatar).toHaveBeenCalledWith('p1', small));
  });

  it('resim olmayan dosya ve çok büyük dosya sunucuya gitmez, nedeni söylenir', async () => {
    show();
    pick(new File(['x'], 'cizim.svg', { type: 'image/svg+xml' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
    const big = new File(['x'], 'dev.png', { type: 'image/png' });
    Object.defineProperty(big, 'size', { value: 16 * 1024 * 1024 });
    pick(big);
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(2));
    expect(api.setPersonAvatar).not.toHaveBeenCalled();
  });

  it('küçültülemeyen resim gönderilmez', async () => {
    vi.mocked(personPicture).mockResolvedValue(null);
    show();
    pick(new File(['x'], 'ben.png', { type: 'image/png' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(api.setPersonAvatar).not.toHaveBeenCalled();
  });

  it('fotoğraf varsa kaldır düğmesi çıkar ve fotoğrafı kaldırır; yoksa düğme yoktur', async () => {
    const { unmount } = show();
    expect(screen.queryByRole('button', { name: /Remove|Kaldır/ })).toBeNull();
    unmount();
    me.value = person(small);
    show();
    fireEvent.click(screen.getByRole('button', { name: /Remove|Kaldır/ }));
    await waitFor(() => expect(api.removePersonAvatar).toHaveBeenCalledWith('p1'));
  });

  it('fotoğraf alanı olmayan eski sunucuda hiçbir şey çizmez', () => {
    me.value = person(undefined);
    const { container } = show();
    expect(container.textContent).toBe('');
  });
});

describe('kişi simgesi', () => {
  it('fotoğraf varsa resmi, yoksa baş harfleri gösterir; resim olmayan değeri çizmez', () => {
    const { container, rerender } = render(<PersonAvatar name="Ayşe Yılmaz" avatar={small} />);
    expect(container.querySelector('img')?.getAttribute('src')).toBe(small);
    rerender(<PersonAvatar name="Ayşe Yılmaz" avatar={null} />);
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toBe('AY');
    rerender(<PersonAvatar name="Ayşe Yılmaz" avatar="javascript:alert(1)" />);
    expect(container.querySelector('img')).toBeNull();
  });
});
