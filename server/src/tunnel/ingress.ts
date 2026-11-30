import {
  INGRESS_BODY_MAX_BYTES,
  INGRESS_EMAIL_BODY_MAX_BYTES,
  INGRESS_REQUEST_HEADERS,
  INGRESS_RESPONSE_HEADERS,
  ingressRoute,
} from '@leafbot/shared/signal';
import type { FastifyInstance } from 'fastify';
import type { IngressAnswer, IngressCall } from './signal';

/**
 * Where a call that came through the relay says it comes from. Not this computer's own address: a
 * request injected into the app is otherwise seen from loopback, which the access key and the desktop
 * app's own way in trust. A documentation address (RFC 5737) is never loopback, never a private one.
 */
export const INGRESS_SOURCE = '192.0.2.1';

const answer = (status: number, body: unknown): IngressAnswer => ({
  status,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

/**
 * Answers a call the relay passed on by running it through the server's own app, as a request from
 * outside: no cookie, no key, no loopback address, and nothing the route would not take from anyone.
 * Only the routes `ingressRoute` names are answered; for any other path the app is not touched, so
 * what the relay checked is checked again here, whatever sent it.
 */
export function ingressHandler(app: Pick<FastifyInstance, 'inject'>) {
  return async (call: IngressCall): Promise<IngressAnswer> => {
    const route = ingressRoute(call.path);
    if (!route || call.method !== 'POST' || route.target !== call.path) {
      return answer(404, { error: 'not-found' });
    }
    const body = Buffer.from(call.body, 'base64');
    const max = route.kind === 'email' ? INGRESS_EMAIL_BODY_MAX_BYTES : INGRESS_BODY_MAX_BYTES;
    if (body.length > max) return answer(413, { error: 'too-large' });

    const headers: Record<string, string> = {};
    for (const name of INGRESS_REQUEST_HEADERS[route.kind]) {
      const found = Object.entries(call.headers).find(([k]) => k.toLowerCase() === name)?.[1];
      if (found !== undefined) headers[name] = found;
    }
    // Written here, last, so nothing a caller sent can stand in for them: the forwarding header makes
    // the request count as one that came from elsewhere, and the host is one the server answers to.
    headers['host'] = 'localhost';
    headers['x-forwarded-for'] = INGRESS_SOURCE;

    const res = await app.inject({
      method: 'POST',
      url: route.target,
      headers,
      payload: body,
      remoteAddress: INGRESS_SOURCE,
    });
    const out: Record<string, string> = {};
    for (const name of INGRESS_RESPONSE_HEADERS) {
      const v = res.headers[name];
      if (typeof v === 'string') out[name] = v;
    }
    return { status: res.statusCode, headers: out, body: res.body };
  };
}
