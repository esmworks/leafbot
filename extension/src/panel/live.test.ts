// @vitest-environment node
import type { Tunnel } from '@leafbot/client/tunnel';
import { afterEach, expect, it, vi } from 'vitest';
import { Live } from './live';

afterEach(() => vi.unstubAllGlobals());

it('joins the main namespace through the tunnel from the extension’s page', () => {
  // Socket.IO reads the page's own address when it is given none.
  vi.stubGlobal('location', {
    protocol: 'chrome-extension:',
    host: 'hpfchdohofeihlakkipacokgnkaegkbd',
    port: '',
    href: 'chrome-extension://hpfchdohofeihlakkipacokgnkaegkbd/sidepanel.html',
  });
  const realtime = vi.fn(() => ({ readyState: 0, send() {}, close() {} }));
  const live = new Live({ realtime } as unknown as Tunnel, true, async () => false, {
    onConnected() {},
    onDelta() {},
    onTurn() {},
    onRefresh() {},
  });
  // The socket and its namespace are private; the namespace is what the server is asked to join.
  const socket = (live as unknown as { socket: { nsp: string } }).socket;
  expect(socket.nsp).toBe('/');
  expect(realtime).toHaveBeenCalled();
  live.close();
});
