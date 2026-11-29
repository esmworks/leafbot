import { localPeer, Tunnel, TunnelError } from '@leafbot/client/tunnel';
import { LOCAL_TUNNEL_PASS_PATH } from '@leafbot/shared/tunnel';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testServer, type TestServer } from './helpers';

/**
 * This computer's own way in on the real server: the desktop app asks for a pass with the access
 * key, and its page opens the tunnel with the pass alone.
 */
describe('bu bilgisayarın yerel girişi', () => {
  let t: TestServer;
  let origin: string;
  beforeAll(async () => {
    t = await testServer({ host: '127.0.0.1', port: 0 });
    origin = (await t.listen()).replace('0.0.0.0', '127.0.0.1');
  });
  afterAll(() => t.dispose());

  it('erişim anahtarı bilet alır; bilet tüneli bir kez, sahip olarak açar', async () => {
    const r = await t.api<{ pass: string }>('POST', LOCAL_TUNNEL_PASS_PATH);
    expect(r.status).toBe(200);
    const tunnel = await Tunnel.openLocal({ peer: localPeer({ origin, pass: r.body.pass }) });
    const res = await tunnel.fetch('/api/session');
    expect(await res.json()).toMatchObject({ authenticated: true, user: { role: 'owner' } });
    // A pass opens one connection; the next one needs a new pass.
    await expect(Tunnel.openLocal({ peer: localPeer({ origin, pass: r.body.pass }) })).rejects.toBeInstanceOf(
      TunnelError,
    );
    tunnel.close();
  });

  it('anahtarla değil oturumla gelen kişi bilet alamaz', async () => {
    const admin = await t.person('yonetici', 'admin');
    expect((await admin.api('POST', LOCAL_TUNNEL_PASS_PATH)).status).toBe(403);
  });
});
