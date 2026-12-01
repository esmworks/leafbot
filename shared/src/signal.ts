import { z } from 'zod';
import { Id, TicketKind } from './account';

/**
 * The messages a browser and a Leaf Bot server exchange with the signalling relay. The relay only
 * passes the WebRTC handshake (SDP and ICE) between the two; app data never goes through it. Kept
 * here so the relay, the server and the browser read the same shapes.
 */

export const SIGNAL_PATH = '/v1/signal';

/** Larger messages close the socket (1009): an SDP with many candidates stays far below this. */
export const SIGNAL_MAX_MESSAGE_BYTES = 64 * 1024;

/**
 * Calls from services on the internet (a routine's webhook, mail, Teams) that the relay passes to a
 * server over its signalling socket, so the server needs no public address. The relay's public
 * address is `<relay>/v1/in/<hostId>/<path>`; only POST, and only the paths `ingressRoute` names.
 */
export const INGRESS_PATH_PREFIX = '/v1/in';
/** The body a relay accepts for a webhook or a Teams delivery; larger ones are refused with 413. */
export const INGRESS_BODY_MAX_BYTES = 1024 * 1024;
/** Mail may carry attachments, so a message may be larger; mail beyond this needs a public address. */
export const INGRESS_EMAIL_BODY_MAX_BYTES = 5 * 1024 * 1024;
/** How long a caller waits for the server's answer before the relay answers 504. */
export const INGRESS_TIMEOUT_MS = 30_000;
/** The answer's body, as text: the routes answer with a few words of JSON. */
export const INGRESS_RESPONSE_BODY_MAX_BYTES = 16 * 1024;
export const INGRESS_MAX_HEADERS = 16;

export type IngressKind = 'routine' | 'email' | 'teams';

/** The headers each kind of call may carry to the server; the relay drops every other one. */
export const INGRESS_REQUEST_HEADERS: Record<IngressKind, readonly string[]> = {
  routine: [
    'content-type',
    'idempotency-key',
    'webhook-id',
    'x-webhook-id',
    'x-github-delivery',
    'x-github-event',
    'x-hub-signature-256',
    'x-gitlab-token',
    'x-gitlab-event',
    'x-event-key',
    'x-shopify-hmac-sha256',
    'x-shopify-topic',
    'typeform-signature',
    'calendly-webhook-signature',
    'stripe-signature',
    'linear-signature',
    'sentry-hook-signature',
    'sentry-hook-resource',
    'x-pagerduty-signature',
  ],
  // The mail secret and the Bot Framework's token both come as a bearer token.
  email: ['content-type', 'authorization'],
  teams: ['content-type', 'authorization'],
};
/** What the server may answer with besides the status and body. */
export const INGRESS_RESPONSE_HEADERS: readonly string[] = ['content-type', 'retry-after'];

const INGRESS_ROUTINE = /^\/api\/hooks\/routines\/[A-Za-z0-9_-]{1,64}\/[A-Za-z0-9_-]{1,100}$/;
const INGRESS_EMAIL = '/api/email/inbound';
const INGRESS_TEAMS = '/api/hooks/teams';
const INGRESS_EMAIL_QUERY = /^\?[A-Za-z0-9%+._@~=&-]{1,600}$/;

/**
 * Which call a server path (with its query) is, or null when it may not come through the relay. The
 * relay and the server both ask: nothing else is forwarded, and nothing else is answered. `target` is
 * what to forward: the query goes only with mail (the address it is for), never with the rest.
 */
export function ingressRoute(pathAndQuery: string): { kind: IngressKind; target: string } | null {
  const at = pathAndQuery.indexOf('?');
  const path = at < 0 ? pathAndQuery : pathAndQuery.slice(0, at);
  const query = at < 0 ? '' : pathAndQuery.slice(at);
  if (path.length > 256) return null;
  if (INGRESS_ROUTINE.test(path)) return { kind: 'routine', target: path };
  if (path === INGRESS_TEAMS) return { kind: 'teams', target: path };
  if (path === INGRESS_EMAIL) {
    if (query && !INGRESS_EMAIL_QUERY.test(query)) return null;
    return { kind: 'email', target: path + query };
  }
  return null;
}

/** Why the relay closed a socket. The close reason carries a short machine word as well. */
export const SignalClose = {
  /** Not JSON, not a known message, or something other than `hello` first. */
  badMessage: 4400,
  /** The ticket or resume token failed a check (signature, issuer, kind, time, shape). */
  ticketInvalid: 4401,
  /** The ticket or resume token was used before. */
  ticketReplayed: 4402,
  /** Access changed: the server's epoch moved past the ticket, or an auth event ended it. */
  revoked: 4403,
  /** A client's server did not come online within the wait. */
  hostOffline: 4404,
  /** No `hello` in time, or no fresh ticket before the last one's window ended. */
  timeout: 4408,
  /** A newer socket took this one's place (a server's second socket, or a resumed client). */
  replaced: 4409,
  rateLimited: 4429,
  /** The relay is full, or the account service's keys could not be fetched; try again later. */
  busy: 4503,
} as const;

/** Made by the relay for each client socket; the server tells its browsers apart by it. */
export const ConnectionId = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/);

/** Made by the relay for each call it passes to a server; the server's answer names it. */
export const IngressRequestId = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/);

const Sdp = z.string().min(1).max(60_000);

/** The fields of a browser `RTCIceCandidateInit`; `null` means the other side has no more. */
export const IceCandidate = z
  .object({
    candidate: z.string().max(2048),
    sdpMid: z.string().max(64).nullish(),
    sdpMLineIndex: z.number().int().min(0).max(1023).nullish(),
    usernameFragment: z.string().max(256).nullish(),
  })
  .nullable();

/**
 * Passed between a client and its server. A client leaves `connectionId` out (the relay writes its
 * own); a server names the client it answers.
 */
export const PeerMessage = z.discriminatedUnion('type', [
  z.object({ type: z.literal('offer'), connectionId: ConnectionId.optional(), sdp: Sdp }),
  z.object({ type: z.literal('answer'), connectionId: ConnectionId.optional(), sdp: Sdp }),
  z.object({
    type: z.literal('ice-candidate'),
    connectionId: ConnectionId.optional(),
    candidate: IceCandidate,
  }),
  /** Asks the other side to restart ICE; the offer that follows carries the new credentials. */
  z.object({ type: z.literal('ice-restart'), connectionId: ConnectionId.optional() }),
  z.object({
    type: z.literal('bye'),
    connectionId: ConnectionId.optional(),
    reason: z
      .string()
      .regex(/^[a-z-]{1,32}$/)
      .optional(),
  }),
]);
export type PeerMessage = z.infer<typeof PeerMessage>;

/** What a browser or a server sends to the relay. */
export const SignalInbound = z.discriminatedUnion('type', [
  /**
   * The first message. `ticket` is a fresh ticket from the account service; `resume` is the token
   * the relay handed out on an earlier socket, so a quick reconnect needs no new ticket. Exactly one.
   */
  z.object({
    type: z.literal('hello'),
    role: TicketKind,
    ticket: z.string().min(1).max(4096).optional(),
    resume: z.string().min(1).max(8192).optional(),
    /**
     * A server only: it answers `ingress-request` (calls from the internet passed on by the
     * relay). The relay sends none to a server that does not say so.
     */
    ingress: z.boolean().optional(),
  }),
  /** A fresh ticket on a live socket; without one the socket closes when its window ends. */
  z.object({ type: z.literal('refresh'), ticket: z.string().min(1).max(4096) }),
  /** A server's answer to an `ingress-request`: the status, a few headers and a small text body. */
  z.object({
    type: z.literal('ingress-response'),
    requestId: IngressRequestId,
    status: z.number().int().min(200).max(599),
    headers: z
      .record(z.string().max(100), z.string().max(1024))
      .refine((h) => Object.keys(h).length <= INGRESS_MAX_HEADERS, 'too many headers'),
    body: z.string().max(INGRESS_RESPONSE_BODY_MAX_BYTES),
  }),
  ...PeerMessage.options,
]);
export type SignalInbound = z.infer<typeof SignalInbound>;

/** The STUN and TURN servers to hand to `RTCPeerConnection`. */
export const IceServer = z.object({
  urls: z.array(z.string()),
  username: z.string().optional(),
  credential: z.string().optional(),
});
export type IceServer = z.infer<typeof IceServer>;

/** What the relay sends. Times are Unix seconds. */
export const SignalOutbound = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('welcome'),
    role: TicketKind,
    /** A client's own id; absent for a server. */
    connectionId: ConnectionId.optional(),
    /** For a client: whether its server is connected now. */
    hostOnline: z.boolean().optional(),
    resumeToken: z.string(),
    /** When the socket closes unless a fresh ticket arrives; a resume token works until then. */
    resumeExpiresAt: z.number().int(),
    iceServers: z.array(IceServer),
    iceServersExpireAt: z.number().int(),
    /**
     * To a server that said `ingress` in its `hello`: the address services on the internet can POST
     * to, ending where the path of the server's own address begins (`…/v1/in/<hostId>`).
     */
    ingressUrl: z.string().url().max(512).optional(),
  }),
  /** New TURN credentials, sent before the old ones run out. */
  z.object({ type: z.literal('ice-servers'), iceServers: z.array(IceServer), expiresAt: z.number().int() }),
  /** After a `refresh`: the window moved on, and this token resumes until its end. */
  z.object({ type: z.literal('resume-token'), resumeToken: z.string(), expiresAt: z.number().int() }),
  /** To a client: its server connected or went away. A live WebRTC connection is not affected. */
  z.object({ type: z.literal('host-online') }),
  z.object({ type: z.literal('host-offline') }),
  /**
   * To a server: a client's signalling socket opened or closed. A closed socket does not end the
   * client's WebRTC connection; only a `bye` does.
   */
  z.object({ type: z.literal('peer-joined'), connectionId: ConnectionId }),
  z.object({ type: z.literal('peer-left'), connectionId: ConnectionId }),
  /**
   * To a server: access to it changed (the account service's `AuthEvent`, passed on). Connections
   * of the person (`userId`) or sign-in session (`sessionId`) it names, or all of them when it
   * names neither, must end now, and tickets from before `epoch` are refused. `at` (Unix seconds,
   * the account service's clock) is there when the relay tells a server that connected after the
   * event: a connection whose ticket was signed at or after it is newer than the change and stays.
   * A server that does not know this message ignores it, and the relay never sends it to a browser.
   */
  z.object({
    type: z.literal('auth-event'),
    epoch: z.number().int().nonnegative(),
    userId: Id.optional(),
    sessionId: Id.optional(),
    at: z.number().int().nonnegative().optional(),
  }),
  /**
   * To a server that said `ingress`: a call from the internet, already checked by `ingressRoute`, with
   * only the headers of `INGRESS_REQUEST_HEADERS`. `body` is base64. The server answers with
   * `ingress-response`; one that does not within `INGRESS_TIMEOUT_MS` leaves the caller a 504.
   */
  z.object({
    type: z.literal('ingress-request'),
    requestId: IngressRequestId,
    method: z.literal('POST'),
    /** The server's own path, with the query for mail. */
    path: z.string().min(1).max(1024),
    headers: z
      .record(z.string().max(100), z.string().max(4096))
      .refine((h) => Object.keys(h).length <= INGRESS_MAX_HEADERS, 'too many headers'),
    body: z.string().max(Math.ceil((INGRESS_EMAIL_BODY_MAX_BYTES * 4) / 3) + 8),
  }),
  /** A message the relay could not pass on; the socket stays open. */
  z.object({ type: z.literal('error'), code: z.enum(['host-offline', 'unknown-connection', 'bad-message']) }),
  ...PeerMessage.options,
]);
export type SignalOutbound = z.infer<typeof SignalOutbound>;
