import {
  BUFFER_LOW,
  CHANNEL,
  LOCAL_TUNNEL_PASS_PREFIX,
  LOCAL_TUNNEL_PATH,
  LOCAL_TUNNEL_PROTOCOL,
} from '@leafbot/shared/tunnel';
import type { Channel, Peer } from './channel';
import { randomB64url } from './device';

export interface LocalPeerOptions {
  /** This computer's server as the desktop app reaches it, e.g. `http://127.0.0.1:4318`. */
  origin: string;
  /** A pass onto the local way in, which the desktop app asks for with the access key it keeps. */
  pass: string;
  /** The page's languages, so the server answers Socket.IO messages in them. */
  language?: string;
  /** The WebSocket to use; the runtime's own by default. */
  WebSocket?: typeof WebSocket;
}

/** How often a channel that is backed up looks whether it drained, in ms. */
const DRAIN_POLL_MS = 20;

/**
 * A connection to this computer's own server on the local way in (`LOCAL_TUNNEL_PATH`): each
 * channel is a WebSocket on loopback that carries the pass, joined into one connection by a random
 * id. It ends when its `ctl` channel does, as a WebRTC connection ends with its peer. A pass opens
 * one connection, so a new one needs a new pass.
 */
export function localPeer(opts: LocalPeerOptions): Peer {
  const WS = opts.WebSocket ?? WebSocket;
  const id = randomB64url(18);
  const base = new URL(LOCAL_TUNNEL_PATH, opts.origin);
  base.protocol = base.protocol === 'https:' ? 'wss:' : 'ws:';
  const sockets = new Set<WebSocket>();
  const closeCbs: (() => void)[] = [];
  let over = false;
  const end = () => {
    if (over) return;
    over = true;
    for (const ws of [...sockets]) ws.close();
    for (const cb of closeCbs.splice(0)) cb();
  };
  return {
    localFingerprint: '',
    remoteFingerprint: '',
    open(label) {
      if (over) return Promise.reject(new Error('closed'));
      const url = new URL(base);
      url.searchParams.set('peer', id);
      url.searchParams.set('label', label);
      if (label === CHANNEL.ctl && opts.language) url.searchParams.set('lang', opts.language);
      const ws = new WS(url, [LOCAL_TUNNEL_PROTOCOL, `${LOCAL_TUNNEL_PASS_PREFIX}${opts.pass}`]);
      ws.binaryType = 'arraybuffer';
      sockets.add(ws);
      return new Promise<Channel>((resolve, reject) => {
        ws.onopen = () => {
          ws.onerror = null;
          const ch = wsChannel(ws, label);
          ch.onClose(() => {
            sockets.delete(ws);
            if (label === CHANNEL.ctl) end();
          });
          resolve(ch);
        };
        ws.onerror = () => {
          sockets.delete(ws);
          reject(new Error('closed'));
        };
      });
    },
    onClose(cb) {
      closeCbs.push(cb);
    },
    close: end,
  };
}

/** A page's WebSocket as a tunnel channel; it says nothing when it drains, so that is looked for. */
function wsChannel(ws: WebSocket, label: string): Channel {
  const drains: (() => void)[] = [];
  let polling: ReturnType<typeof setInterval> | null = null;
  const stopPolling = () => {
    if (polling) clearInterval(polling);
    polling = null;
  };
  return {
    label,
    get bufferedAmount() {
      return ws.bufferedAmount;
    },
    send(data) {
      if (ws.readyState !== ws.OPEN) throw new Error('closed');
      ws.send(data as string | ArrayBufferView<ArrayBuffer>);
      if (polling || ws.bufferedAmount < BUFFER_LOW) return;
      polling = setInterval(() => {
        if (ws.readyState !== ws.OPEN) return stopPolling();
        if (ws.bufferedAmount >= BUFFER_LOW) return;
        stopPolling();
        for (const cb of drains) cb();
      }, DRAIN_POLL_MS);
    },
    close() {
      stopPolling();
      ws.close();
    },
    onMessage(cb) {
      ws.addEventListener('message', (e) => {
        const data = (e as { data: string | ArrayBuffer }).data;
        cb(typeof data === 'string' ? data : new Uint8Array(data));
      });
    },
    onClose(cb) {
      ws.addEventListener('close', () => {
        stopPolling();
        cb();
      });
    },
    onDrain(cb) {
      drains.push(cb);
    },
  };
}
