import { QueryClient } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * A channel through the tunnel, shaped like a WebSocket, that answers as a server would: the
 * Engine.IO handshake once open, and a Socket.IO connect for the namespace the client asks for.
 */
class FakeChannel {
  static asked: string[] = [];
  binaryType = 'arraybuffer';
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() {
    setTimeout(() => {
      this.readyState = 1;
      this.onopen?.();
      this.onmessage?.({
        data: '0{"sid":"s","upgrades":[],"pingInterval":25000,"pingTimeout":20000,"maxPayload":1000000}',
      });
    }, 0);
  }
  send(data: string) {
    if (!data.startsWith('40')) return;
    FakeChannel.asked.push(data);
    // Only the root namespace exists on the server.
    const reply = data === '40' ? '40{"sid":"x"}' : '44{"message":"Invalid namespace"}';
    setTimeout(() => this.onmessage?.({ data: reply }), 0);
  }
  close() {
    this.readyState = 3;
  }
}

vi.mock('./transport', () => ({ currentTunnel: () => ({ realtime: () => new FakeChannel() }) }));
vi.mock('./liveCatchUp', () => ({ catchUp: vi.fn(), catchUpWatched: vi.fn() }));

const { connectRealtime } = await import('./realtime');
const { useUi } = await import('./store');

describe('realtime through the tunnel', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each(['https://www.leafbot.app/bots/', 'leafbot-app://bots/bots/'])(
    'connects to the root namespace from a page at %s',
    async (href) => {
      const u = new URL(href);
      vi.stubGlobal('location', {
        href,
        protocol: u.protocol,
        host: u.host,
        hostname: u.hostname,
        port: u.port,
      });
      FakeChannel.asked = [];
      useUi.setState({ connection: { kind: 'connecting' } });
      const stop = connectRealtime(new QueryClient(), { notices: false });
      try {
        await vi.waitFor(() => expect(useUi.getState().connection.kind).toBe('live'), { timeout: 2000 });
        expect(FakeChannel.asked).toEqual(['40']);
      } finally {
        stop();
      }
    },
  );
});
