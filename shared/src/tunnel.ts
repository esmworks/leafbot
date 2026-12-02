import { z } from 'zod';

/**
 * How a browser reaches a Leaf Bot server that opens no port. Both find each other through the
 * signalling relay, then talk over WebRTC data channels. The relay and any TURN server in between
 * see only encrypted DTLS. Both ends prove who they are inside the channel (`ctl`): the browser
 * with its device key, which its ticket names, and the server with its own key, which the ticket
 * names too. Both proofs cover both ends' DTLS fingerprints, so neither the relay nor TURN can
 * sit in the middle by making a DTLS connection of its own to each side.
 *
 * Kept free of Node APIs (Uint8Array, DataView, TextEncoder) because the browser uses it too.
 */

// ---- Data channels ---------------------------------------------------------------------------

/**
 * The browser opens the channels. `ctl` carries the proof of who it is and fresh tickets; `rt` is
 * one Socket.IO connection per channel, one WebSocket message per channel message; `http` carries
 * many requests as numbered streams. Nothing but `ctl` is served before the proof is accepted.
 */
export const CHANNEL = { ctl: 'ctl', rt: 'rt', http: 'http' } as const;

/**
 * This computer's own way into its server, for the desktop app: the same channels over WebSockets on
 * loopback instead of WebRTC, one WebSocket per channel, grouped into one connection by `peer` in
 * the address. Each channel carries a pass as a second protocol, `pass.<pass>`, since a page's
 * WebSocket cannot send headers; the server answers with `LOCAL_TUNNEL_PROTOCOL`. No relay or
 * account takes part, so it works offline and on a server linked to no account.
 *
 * The pass comes from `LOCAL_TUNNEL_PASS_PATH`, which the desktop app asks with the access key, so
 * the key itself stays in the app and never reaches the page, which also shows other people's
 * servers. A pass opens one connection within a minute of being issued, and is then good only for
 * that connection's other channels.
 */
export const LOCAL_TUNNEL_PATH = '/api/tunnel/local';
export const LOCAL_TUNNEL_PASS_PATH = '/api/tunnel/local/pass';
export const LOCAL_TUNNEL_PROTOCOL = 'leafbot-local';
export const LOCAL_TUNNEL_PASS_PREFIX = 'pass.';

/** Socket.IO channels one connection may hold open; each reconnect opens a fresh one. */
export const MAX_RT_CHANNELS = 4;

/**
 * The largest message put on any channel. Browsers and WebRTC libraries agree on 16 KiB on every
 * pairing; larger messages work on some and close the channel on others.
 */
export const MAX_MESSAGE = 16 * 1024;

// ---- Socket.IO over `rt` --------------------------------------------------------------------

/**
 * A WebSocket message can be far larger than a channel message (a screen frame, a long event), so
 * it is cut into pieces: each piece starts with one flag byte, and the last one carries RT_FIN.
 * Text travels as UTF-8 with RT_BINARY unset.
 */
export const RT_FIN = 1;
export const RT_BINARY = 2;
/** The largest WebSocket message put back together; a longer one closes the channel. */
export const MAX_RT_MESSAGE = 16 * 1024 * 1024;

/** The pieces of one WebSocket message, each a channel message. */
export function encodeRt(data: string | Uint8Array): Uint8Array[] {
  const binary = typeof data !== 'string';
  const bytes = binary ? data : new TextEncoder().encode(data);
  const step = MAX_MESSAGE - 1;
  const out: Uint8Array[] = [];
  for (let i = 0; i === 0 || i < bytes.byteLength; i += step) {
    const part = bytes.subarray(i, i + step);
    const piece = new Uint8Array(part.byteLength + 1);
    piece[0] = (i + step >= bytes.byteLength ? RT_FIN : 0) | (binary ? RT_BINARY : 0);
    piece.set(part, 1);
    out.push(piece);
  }
  return out;
}

/** Puts pieces back together; `push` returns the whole message once its last piece arrived. */
export class RtAssembler {
  private parts: Uint8Array[] = [];
  private size = 0;

  /** Throws on a malformed piece or a message past MAX_RT_MESSAGE: the channel should close. */
  push(piece: Uint8Array): string | Uint8Array | null {
    if (piece.byteLength < 1 || piece.byteLength > MAX_MESSAGE) throw new RangeError('bad piece');
    const flags = piece[0]!;
    this.size += piece.byteLength - 1;
    if (this.size > MAX_RT_MESSAGE) throw new RangeError('message too large');
    this.parts.push(piece.subarray(1));
    if (!(flags & RT_FIN)) return null;
    const whole = new Uint8Array(this.size);
    let at = 0;
    for (const p of this.parts) {
      whole.set(p, at);
      at += p.byteLength;
    }
    this.parts = [];
    this.size = 0;
    return flags & RT_BINARY ? whole : new TextDecoder().decode(whole);
  }
}

// ---- Requests over the `http` channel ------------------------------------------------------

/**
 * One binary message is one frame: a type byte, a 32-bit stream number, then the payload.
 * The browser opens streams with REQUEST; the server answers each with RESPONSE.
 */
export const FRAME = {
  /** Payload: RequestHead as JSON. Opens the stream. */
  REQUEST: 1,
  /** Payload: ResponseHead as JSON. */
  RESPONSE: 2,
  /** Bytes of the body. */
  DATA: 3,
  /** The sender's body is complete; it still reads. */
  END: 4,
  /** The stream is over in both directions, cleanly or not. */
  RESET: 5,
  /** The receiver used this many more bytes (32-bit payload); the sender may send that many again. */
  ACK: 6,
  /**
   * The SHA-256 (32 bytes) of every DATA byte the sender sent on this stream, sent just before END.
   * The receiver compares it with what it received. A peer that predates it drops the frame as
   * unknown, so it needs no negotiation.
   */
  DIGEST: 7,
} as const;
export type FrameType = (typeof FRAME)[keyof typeof FRAME];

export const FRAME_HEADER = 5;
/** The largest payload in one frame: a frame is one channel message. */
export const MAX_FRAME_PAYLOAD = MAX_MESSAGE - FRAME_HEADER;
/**
 * What a stream may send before the other end reports it used it. A 200 MB download then holds a
 * window's worth in memory, not the file, and a slow reader slows the sender down.
 */
export const STREAM_WINDOW = 256 * 1024;
/**
 * The window between peers that both offer `TRANSFER_FEATURE`: four times the legacy one, since a
 * window of 256 KiB per round trip caps a file's speed far below the link's on a distant server.
 * A server accepts and sends this much; a browser sends it only to a server that offers the feature.
 */
export const STREAM_WINDOW_LARGE = 1024 * 1024;
/** What the server offers once it checks bodies with `FRAME.DIGEST` and takes the larger window. */
export const TRANSFER_FEATURE = 'transfer';
/** The one-byte payload of a RESET sent because a body did not match its digest. */
export const RESET_INTEGRITY = 1;
/** Used bytes are reported once this many add up, or at once when the reader caught up. */
export const ACK_STEP = 32 * 1024;
/** Requests one connection may have open at once. */
export const MAX_STREAMS = 256;
/**
 * A sender pauses once this much waits in the channel's own send buffer and goes on when it has
 * drained to the low mark, so a fast stream cannot fill the process's memory.
 */
export const BUFFER_HIGH = 1024 * 1024;
export const BUFFER_LOW = 256 * 1024;

export interface Frame {
  type: FrameType;
  stream: number;
  payload: Uint8Array;
}

const TYPES = new Set<number>(Object.values(FRAME));

export function encodeFrame(type: FrameType, stream: number, payload?: Uint8Array): Uint8Array {
  const n = payload?.byteLength ?? 0;
  if (n > MAX_FRAME_PAYLOAD) throw new RangeError('frame payload too large');
  const out = new Uint8Array(FRAME_HEADER + n);
  const view = new DataView(out.buffer);
  view.setUint8(0, type);
  view.setUint32(1, stream >>> 0);
  if (payload) out.set(payload, FRAME_HEADER);
  return out;
}

/** A frame, or null when the message is not one (too short, unknown type, oversized). */
export function decodeFrame(data: Uint8Array): Frame | null {
  if (data.byteLength < FRAME_HEADER || data.byteLength > FRAME_HEADER + MAX_FRAME_PAYLOAD) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const type = view.getUint8(0);
  if (!TYPES.has(type)) return null;
  return { type: type as FrameType, stream: view.getUint32(1), payload: data.subarray(FRAME_HEADER) };
}

export function encodeAck(n: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, n >>> 0);
  return out;
}

export function decodeAck(payload: Uint8Array): number | null {
  if (payload.byteLength !== 4) return null;
  return new DataView(payload.buffer, payload.byteOffset, 4).getUint32(0);
}

/**
 * Methods a tunnelled request may use. CONNECT, TRACE and the like serve nothing here; upgrades
 * (WebSocket) go over `rt`, never as a request.
 */
export const TUNNEL_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const;

/**
 * Request headers the server drops before the request reaches the app. Who the request is from is
 * the tunnel's proof, never a cookie, a key or a proxy header the page could set; `host` and the
 * hop-by-hop headers are the server's to write.
 */
export const DROPPED_REQUEST_HEADERS = [
  'cookie',
  'authorization',
  'host',
  'origin',
  'referer',
  'connection',
  'upgrade',
  'keep-alive',
  'proxy-connection',
  'transfer-encoding',
  'te',
  'trailer',
  'content-length',
  'expect',
  'forwarded',
] as const;
/** Header name prefixes dropped the same way: the app's own and those a reverse proxy writes. */
export const DROPPED_REQUEST_PREFIXES = ['x-leafbot-', 'x-yumakbot-', 'x-forwarded-', 'x-real-ip'] as const;

/** Response headers the server drops: no cookie is set through the tunnel, and framing is its own. */
export const DROPPED_RESPONSE_HEADERS = [
  'set-cookie',
  'connection',
  'keep-alive',
  'transfer-encoding',
  'strict-transport-security',
] as const;

export function droppedRequestHeader(name: string): boolean {
  const n = name.toLowerCase();
  return (
    (DROPPED_REQUEST_HEADERS as readonly string[]).includes(n) ||
    DROPPED_REQUEST_PREFIXES.some((p) => n.startsWith(p))
  );
}

/** Header names as HTTP allows them (a token); values without control characters. */
const HeaderName = z.string().regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,256}$/);
const HeaderValue = z
  .string()
  .max(8192)
  .regex(/^[\t\x20-\x7e\x80-￿]*$/);

export const RequestHead = z.object({
  method: z.enum(TUNNEL_METHODS),
  /** Path and query, always starting with one slash; never a full URL. */
  path: z
    .string()
    .max(8192)
    .regex(/^\/(?!\/)[\x21-\x7e]*$/),
  headers: z.record(HeaderName, HeaderValue).default({}),
  /** The body's length when the page knows it; otherwise it arrives until END. */
  length: z.number().int().nonnegative().optional(),
});
export type RequestHead = z.infer<typeof RequestHead>;

export const ResponseHead = z.object({
  status: z.number().int().min(100).max(599),
  headers: z.record(HeaderName, z.union([HeaderValue, z.array(HeaderValue)])),
});
export type ResponseHead = z.infer<typeof ResponseHead>;

// ---- Proving who is on the other end (`ctl`) ------------------------------------------------

/**
 * Why the server refuses or closes a connection: the `ticket` is wrong or for another server, the
 * `proof` does not match it, the person no longer has `access`, no fresh ticket came in time
 * (`expired`), or the account service took access away (`revoked`).
 */
export const TunnelDenial = z.enum(['ticket', 'proof', 'access', 'expired', 'revoked', 'busy']);
export type TunnelDenial = z.infer<typeof TunnelDenial>;

const B64Url = (min: number, max: number) =>
  z
    .string()
    .min(min)
    .max(max)
    .regex(/^[A-Za-z0-9_-]+$/);

/** Sent by the server: sign this nonce with the next ticket. A new one follows every accepted proof. */
const Challenge = z.object({ t: z.literal('challenge'), nonce: B64Url(22, 64) });
/**
 * Sent by the browser, first and then before `TICKET_REFRESH_S` runs out: a ticket for this server
 * and person, the device's Ed25519 public key (raw, base64url) whose thumbprint is the ticket's
 * `cnf.jkt`, that key's signature over `proofMessage(...)`, and a nonce of its own for the server
 * to sign.
 */
const Auth = z.object({
  t: z.literal('auth'),
  ticket: z.string().min(16).max(4096),
  key: B64Url(43, 43),
  sig: B64Url(86, 86),
  cnonce: B64Url(22, 64),
  /**
   * The page's Accept-Language. Socket.IO connections open inside the server, without the page's
   * headers, so this is how their messages come in the person's language.
   */
  lang: HeaderValue.max(256).optional(),
});
/**
 * The tunnel's own version: what this file describes. A browser refuses a server below
 * `TUNNEL_MIN_VERSION`, since it cannot talk to it at all, and asks for the server to be updated.
 * Everything a server may or may not offer above that is a feature, not a version.
 */
export const TUNNEL_VERSION = 1;
export const TUNNEL_MIN_VERSION = 1;

/**
 * Parts of the app a server can do without. One web build serves every server, so a server names
 * what it offers and the web app hides or turns off the parts it lacks, instead of every server
 * needing the web build of its own version. A name is never reused for something else.
 */
export const SERVER_FEATURES = [
  'computer',
  'phone',
  'rooms',
  'routines',
  'dashboards',
  'mcp-apps',
  TRANSFER_FEATURE,
] as const;
export type ServerFeature = (typeof SERVER_FEATURES)[number];

/**
 * Offered by a server whose WebRTC library can restart ICE on a connection that is up. A client tries
 * a restart only with a server that says so; to any other, a connection that lost its path is closed
 * and opened anew, as it always was.
 */
export const ICE_RESTART_FEATURE = 'ice-restart';

/**
 * Offered by a server with a public HTTPS address. A frame cannot go through the tunnel, so the
 * desktop app's page on another computer loads a bot's page or a saved app from that address, with
 * a one-time key it asks for through the tunnel. To any other server the app says the page opens at
 * the server's own address, as it always did.
 */
export const PUBLIC_FRAMES_FEATURE = 'public-frames';

/**
 * Offered with `PUBLIC_FRAMES_FEATURE` by a server that also lets the website's page frame what it
 * serves from its public address. The website asks for a frame key only from such a server: one
 * that offers frames to the desktop app alone would refuse the website's frame, and the page would
 * stay blank where the app should say where the page opens.
 */
export const WEBSITE_FRAMES_FEATURE = 'website-frames';

const FeatureName = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/);

/**
 * The proof was accepted; the next one is due within `refreshIn` seconds. `sig` is the server's
 * own proof: its Ed25519 signature over `hostProofMessage(...)`, checked by the browser against the
 * key the ticket names (`hkey`). Until it checks out, the browser sends nothing else, and reads `v`
 * and `features` only then. A server that sends no `v` predates versions and counts as 0.
 */
const Ok = z.object({
  t: z.literal('ok'),
  refreshIn: z.number().int().positive(),
  sig: B64Url(86, 86),
  v: z.number().int().nonnegative().optional(),
  features: z.array(FeatureName).max(64).optional(),
});
/**
 * On the local way in (`LOCAL_TUNNEL_PATH`) the pass already proved who it is: the server says
 * so once `ctl` opens, with what it offers, and asks for no proof or fresh ticket afterwards.
 */
const Local = z.object({
  t: z.literal('local'),
  v: z.number().int().nonnegative(),
  features: z.array(FeatureName).max(64),
});
/** The proof was refused, or the connection is being closed; the channel closes after it. */
const Denied = z.object({ t: z.literal('denied'), code: TunnelDenial });

export const CtlToServer = Auth;
export type CtlToServer = z.infer<typeof CtlToServer>;
export const CtlToClient = z.discriminatedUnion('t', [Challenge, Ok, Local, Denied]);
export type CtlToClient = z.infer<typeof CtlToClient>;

/**
 * DTLS fingerprints as both ends compare them: the hash name in lower case, a space, the hex bytes
 * in upper case joined by colons (`sha-256 AB:CD:...`). SDP and the WebRTC libraries differ in
 * case and spacing.
 */
export function normalizeFingerprint(fp: string): string {
  const m = /^\s*([A-Za-z0-9-]+)\s+([0-9A-Fa-f:]+)\s*$/.exec(fp);
  if (!m) throw new Error('bad fingerprint');
  return `${m[1]!.toLowerCase()} ${m[2]!.toUpperCase()}`;
}

const PROOF_CONTEXT = 'leafbot-tunnel-proof-v1';

/**
 * What the device's key signs: the ticket, the browser's and the server's DTLS fingerprints and
 * the server's nonce. Someone who relays the channel (signalling, TURN) has different
 * fingerprints on at least one side, so a proof copied onto their own connection fails; the nonce
 * keeps an old proof from being replayed on the same pair.
 */
export function proofMessage(p: {
  ticket: string;
  clientFingerprint: string;
  serverFingerprint: string;
  nonce: string;
}): Uint8Array {
  return new TextEncoder().encode(
    [
      PROOF_CONTEXT,
      p.ticket,
      normalizeFingerprint(p.clientFingerprint),
      normalizeFingerprint(p.serverFingerprint),
      p.nonce,
    ].join('\n'),
  );
}

const HOST_PROOF_CONTEXT = 'leafbot-tunnel-host-v1';

/**
 * What the server's key signs: both DTLS fingerprints and the browser's nonce. A relay that made
 * its own DTLS connection to the browser has a different server fingerprint and no server key, so
 * the browser finds out before it sends anything.
 */
export function hostProofMessage(p: {
  clientFingerprint: string;
  serverFingerprint: string;
  cnonce: string;
}): Uint8Array {
  return new TextEncoder().encode(
    [
      HOST_PROOF_CONTEXT,
      normalizeFingerprint(p.clientFingerprint),
      normalizeFingerprint(p.serverFingerprint),
      p.cnonce,
    ].join('\n'),
  );
}

/**
 * The JSON whose SHA-256 (base64url) is the ticket's `cnf.jkt` for an Ed25519 key (RFC 7638:
 * required members only, in lexical order, no spaces).
 */
export function ed25519ThumbprintInput(x: string): string {
  return `{"crv":"Ed25519","kty":"OKP","x":"${x}"}`;
}

/**
 * A connect code's link with the server's own id and key added (`&server=…&hkey=…`), for a QR code
 * shown by that server or on a page already connected to it. The phone that scans it learns the key
 * from the screen in front of it instead of from the account service. A reader that does not know the
 * two fields ignores them.
 */
export function withServerPin(link: string, serverId: string, hkey: string): string {
  const [base, hash] = link.split('#', 2) as [string, string | undefined];
  const added = `server=${encodeURIComponent(serverId)}&hkey=${encodeURIComponent(hkey)}`;
  return `${base}${base.includes('?') ? '&' : '?'}${added}${hash === undefined ? '' : `#${hash}`}`;
}

/** The server id and key a link carries (see `withServerPin`), or null when it has none or they are malformed. */
export function serverPinOfLink(link: string): { serverId: string; hkey: string } | null {
  const query = /\?([^#]*)/.exec(link)?.[1];
  if (!query) return null;
  let serverId: string | null = null;
  let hkey: string | null = null;
  for (const pair of query.split('&')) {
    const [k, v = ''] = pair.split('=');
    try {
      if (k === 'server') serverId = decodeURIComponent(v);
      else if (k === 'hkey') hkey = decodeURIComponent(v);
    } catch {
      return null;
    }
  }
  // An Ed25519 public key is 32 bytes: 43 base64url characters.
  if (!serverId || !/^[A-Za-z0-9_-]{1,100}$/.test(serverId) || !hkey || !/^[A-Za-z0-9_-]{43}$/.test(hkey))
    return null;
  return { serverId, hkey };
}
