// @vitest-environment node
import type { Tunnel } from '@leafbot/client/tunnel';
import { afterEach, expect, it, vi } from 'vitest';
import { tunnelSocket } from './tunnelSocket';

afterEach(() => vi.unstubAllGlobals());

it('joins the main namespace through the tunnel from the desktop app’s page', () => {
  // Socket.IO reads the page's own address when it is given none.
  vi.stubGlobal('location', {
    protocol: 'leafbot-app:',
    host: 'bots',
    port: '',
    href: 'leafbot-app://bots/',
  });
  const realtime = vi.fn(() => ({ readyState: 0, send() {}, close() {} }));
  const s = tunnelSocket({ realtime } as unknown as Tunnel);
  // The namespace is private in the types; it is what the server is asked to join.
  expect((s as unknown as { nsp: string }).nsp).toBe('/');
  expect(realtime).toHaveBeenCalled();
  s.close();
});
