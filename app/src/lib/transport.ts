import type { Tunnel, TunnelFetchInit } from '@leafbot/client/tunnel';
import { inboundBase } from '@leafbot/shared';
import { create } from 'zustand';

/**
 * How this page reaches its server. Served by the server itself, the page asks its own origin with
 * its cookie. Served from the website (`/bots`), it reaches the server only through a tunnel, and
 * every request, Socket.IO connection and file goes through that instead; nothing about the server
 * is ever fetched from the website's origin, which belongs to the account service.
 */
interface TransportState {
  tunnel: Tunnel | null;
}

export const useTransport = create<TransportState>(() => ({ tunnel: null }));

export function setTunnel(tunnel: Tunnel | null) {
  useTransport.setState({ tunnel });
}

export function currentTunnel(): Tunnel | null {
  return useTransport.getState().tunnel;
}

/** This computer's server's loopback address, for each tunnel opened on the desktop app's local way in. */
const loopbacks = new WeakMap<Tunnel, string>();

export function rememberLoopback(tunnel: Tunnel, origin: string) {
  loopbacks.set(tunnel, origin);
}

/**
 * Where a frame of this page loads from when the page reaches this computer's own server: its
 * loopback address. Null on every other way in (the server's own page, the web app's tunnel).
 */
export function loopbackOf(tunnel: Tunnel | null): string | null {
  return tunnel?.local ? (loopbacks.get(tunnel) ?? null) : null;
}

/** Whether the page reaches its server through the tunnel (the web app on the website). */
export function viaTunnel(): boolean {
  return currentTunnel() !== null;
}

/**
 * Whether the page reaches its server through the person's account: through the tunnel, unless it
 * is this computer's own server on the desktop app's local way in, where the page is the owner with
 * the access key and the server's own ways (linking it to an account, a phone code) apply.
 */
export function viaAccount(): boolean {
  const tunnel = currentTunnel();
  return !!tunnel && !tunnel.local;
}

/** A request to a path on this page's server, by whichever way the page reaches it. */
export function serverFetch(path: string, init: TunnelFetchInit = {}): Promise<Response> {
  const tunnel = currentTunnel();
  if (tunnel) return tunnel.fetch(path, init);
  const { onUpload: _onUpload, ...plain } = init;
  return fetch(path, { credentials: 'same-origin', ...plain });
}

/**
 * Whether the server offers a part of the app. A server reached directly serves the page that
 * matches it, so it offers everything; one reached through the tunnel says what it offers.
 */
export function useServerFeature(name: string): boolean {
  return useTransport((s) => !s.tunnel || s.tunnel.has(name));
}

export function serverFeature(name: string): boolean {
  const tunnel = currentTunnel();
  return !tunnel || tunnel.has(name);
}

/**
 * Where people outside reach the server (shared pages): its public address, else the page's own
 * origin when the server serves the page. On the web app the origin is the website's, so without a
 * public address there is none.
 */
export function publicOrigin(publicUrl: string | null | undefined): string | null {
  return publicUrl ?? (viaTunnel() ? null : window.location.origin);
}

/**
 * Where another service calls the server (a routine's webhook, mail, Teams): its public address,
 * else the relay's entry its account gives it, else where the server answers on this computer. The
 * desktop app's page has its own scheme, so on this computer's own server that is the loopback address
 * it was opened on; the web app's tunnel has none.
 */
export function hookOrigin(publicUrl: string | null | undefined, ingressUrl?: string | null): string | null {
  return inboundBase({ publicUrl, ingressUrl }, loopbackOf(currentTunnel()) ?? publicOrigin(null));
}

let onMissing: ((feature: string) => void) | null = null;

/** What to tell the person when they reach for a part their server does not offer. */
export function setMissingFeatureHandler(handler: ((feature: string) => void) | null) {
  onMissing = handler;
}

/**
 * For actions that open a part of the app: whether the server offers it. When it does not, the
 * person is told so and the part stays closed, rather than opening onto requests that fail.
 */
export function offers(feature: string): boolean {
  if (serverFeature(feature)) return true;
  onMissing?.(feature);
  return false;
}
