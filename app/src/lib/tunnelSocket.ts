import type { ClientToServerEvents, ServerToClientEvents } from '@leafbot/shared';
import type { Tunnel } from '@leafbot/client/tunnel';
import { io, type Socket, WebSocket as WebSocketTransport } from 'socket.io-client';
import { currentTunnel } from './transport';

export type AppSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

/**
 * The realtime socket through the tunnel: each connection is a channel of its own, and the server
 * never sees this origin's address or cookies.
 *
 * The address is a placeholder the tunnel ignores. Without one Socket.IO builds an address from
 * the page's own, and in the desktop app that is `leafbot-app://bots`, which it misreads into a
 * namespace the server does not have; a refused namespace is never tried again, so the page would
 * stay "connecting" with nothing arriving live.
 */
export function tunnelSocket(tunnel: Tunnel, now: () => Tunnel | null = currentTunnel): AppSocket {
  return io('http://tunnel.invalid', {
    path: '/socket.io',
    transports: [
      class TunnelTransport extends WebSocketTransport {
        override createSocket() {
          // The tunnel in use now: after a dropped one is opened again, reconnects go through the
          // new one. Until then the old one refuses, and Socket.IO keeps backing off. A page that
          // holds several servers' tunnels says which is this one's with `now`.
          return (now() ?? tunnel).realtime() as unknown as WebSocket;
        }
      },
    ],
  });
}
