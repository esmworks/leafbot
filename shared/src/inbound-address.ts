/**
 * Where another service calls the server (a routine's webhook, inbound mail, Teams): the address the
 * person set for it, else the relay's entry the server was told for its account, else (`fallback`) a
 * place only this computer reaches. The relay's entry never replaces the person's own address.
 * `fallback` is for the desktop app's own server, which answers on loopback; it is never offered to
 * a service on the internet, so a caller that cannot use it leaves it out.
 */
export function inboundBase(
  info: { publicUrl?: string | null | undefined; ingressUrl?: string | null | undefined } | undefined,
  fallback: string | null = null,
): string | null {
  return info?.publicUrl || info?.ingressUrl || fallback;
}
