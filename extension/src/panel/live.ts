import type {
  ClientToServerEvents,
  DeltaEvent,
  RefreshScope,
  ServerToClientEvents,
  TurnEvent,
} from '@leafbot/shared';
import type { Tunnel } from '@leafbot/client/tunnel';
import { io, type Socket, WebSocket as WebSocketTransport } from 'socket.io-client';
import { answerAsk, chromeBrowser, type Browser } from '../share';

export interface LiveHandlers {
  onConnected(connected: boolean): void;
  onDelta(e: DeltaEvent): void;
  onTurn(e: TurnEvent): void;
  onRefresh(e: RefreshScope): void;
}

/**
 * The panel's live connection to the server: the bot's reply as it is written, and the questions
 * the server puts to this Chrome. It offers Chrome only while sharing is on, and tells the server
 * again after every reconnect, since the server forgets a socket that went away.
 */
export class Live {
  private socket: Socket<ServerToClientEvents, ClientToServerEvents>;
  private sharing: boolean;
  private browser: Browser;

  constructor(tunnel: Tunnel, sharing: boolean, askToRead: Browser['askToRead'], h: LiveHandlers) {
    this.sharing = sharing;
    this.browser = chromeBrowser(askToRead);
    // Each connection is a channel of its own in the tunnel; the server never sees an address.
    // The address is a placeholder the tunnel ignores. Without one Socket.IO builds an address from
    // the page's own, `chrome-extension://<id>`, which it misreads into a namespace the server does
    // not have; a refused namespace is never tried again, so the panel got no reply live and its
    // messages went without the panel's id, leaving the bots unable to read this Chrome.
    this.socket = io('http://tunnel.invalid', {
      path: '/socket.io',
      transports: [
        class TunnelTransport extends WebSocketTransport {
          override createSocket() {
            return tunnel.realtime() as unknown as WebSocket;
          }
        },
      ],
    });
    this.socket.on('connect', () => {
      this.socket.emit('chrome:offer', this.sharing);
      h.onConnected(true);
    });
    this.socket.on('disconnect', () => h.onConnected(false));
    this.socket.on('delta', h.onDelta);
    this.socket.on('turn', h.onTurn);
    this.socket.on('refresh', h.onRefresh);
    // Answered with what sharing is at the moment of the question, not when the panel opened.
    this.socket.on('chrome:ask', (ask, ack) => {
      // No page of the server is open in Chrome over the tunnel, so no site is the server's own.
      void answerAsk(ask, this.sharing, this.browser, '').then(ack);
    });
  }

  /**
   * This panel's socket while it is connected and shares Chrome; a message sent with it lets its turn
   * read this Chrome, and no other the person has.
   */
  get panelId(): string | undefined {
    return this.sharing && this.socket.connected ? this.socket.id : undefined;
  }

  setSharing(sharing: boolean) {
    this.sharing = sharing;
    if (this.socket.connected) this.socket.emit('chrome:offer', sharing);
  }

  close() {
    this.socket.removeAllListeners();
    this.socket.disconnect();
  }
}
