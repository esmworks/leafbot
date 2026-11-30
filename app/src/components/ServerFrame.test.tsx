import type { Tunnel } from '@leafbot/client/tunnel';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '@/lib/api';
import { rememberLoopback, setTunnel } from '@/lib/transport';
import { ServerFrame } from './ServerFrame';

vi.mock('@/lib/api', () => ({ api: { frameKey: vi.fn() } }));

const PATH = '/api/page-apps/a1/page?theme=dark';

describe('sunucunun çerçevesi', () => {
  let box: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    box = document.createElement('div');
    document.body.append(box);
    root = createRoot(box);
  });
  afterEach(() => {
    act(() => root.unmount());
    box.remove();
    setTunnel(null);
    vi.mocked(api.frameKey).mockReset();
  });
  const draw = async () => {
    await act(async () => {
      root.render(<ServerFrame title="Uygulama" path={PATH} elsewhere={<p>başka yerde</p>} />);
    });
  };

  it('sunucunun kendi sayfasında çerçeve adresi yolun kendisidir', async () => {
    await draw();
    expect(box.querySelector('iframe')?.getAttribute('src')).toBe(PATH);
    expect(api.frameKey).not.toHaveBeenCalled();
  });

  it('hesabın tüneliyle açılan sayfada çerçeve yerine not çıkar', async () => {
    setTunnel({ local: false } as Tunnel);
    await draw();
    expect(box.querySelector('iframe')).toBeNull();
    expect(box.textContent).toBe('başka yerde');
  });

  it("bu bilgisayarın yerel girişinde çerçeve anahtarla loopback'ten yüklenir", async () => {
    const tunnel = { local: true } as Tunnel;
    rememberLoopback(tunnel, 'http://127.0.0.1:4319');
    setTunnel(tunnel);
    vi.mocked(api.frameKey).mockResolvedValue({ key: 'k1' });
    await draw();
    expect(api.frameKey).toHaveBeenCalledWith(PATH);
    const frame = box.querySelector('iframe');
    expect(frame?.getAttribute('src')).toBe(`http://127.0.0.1:4319${PATH}&fk=k1`);
    expect(frame?.getAttribute('sandbox')).toBe('allow-scripts allow-forms');
  });

  it('anahtar alınamazsa not çıkar', async () => {
    const tunnel = { local: true } as Tunnel;
    rememberLoopback(tunnel, 'http://127.0.0.1:4319');
    setTunnel(tunnel);
    vi.mocked(api.frameKey).mockRejectedValue(new Error('403'));
    await draw();
    expect(box.querySelector('iframe')).toBeNull();
    expect(box.textContent).toBe('başka yerde');
  });
});
