import { isIPv4, isIPv6 } from 'node:net';

/**
 * "Only this network": the server takes a connection only over addresses that do not leave the
 * local network, so what it carries cannot pass through a TURN server of the relay's operator or any
 * other network in between. These say which ICE candidates may be used then.
 */

/** Whether an IPv4 address is loopback, private (RFC 1918) or link-local. */
function localV4(ip: string): boolean {
  const [a, b] = ip.split('.').map(Number) as [number, number];
  return (
    a === 127 ||
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254)
  );
}

/**
 * Whether an address stays on the local network: loopback, private or link-local for IPv4;
 * loopback, unique local (`fc00::/7`) or link-local (`fe80::/10`) for IPv6; and mDNS names
 * (`xxxx.local`), which is how browsers hide their local addresses and which only resolve there.
 */
export function isLocalAddress(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  if (/^[A-Za-z0-9-]+\.local\.?$/i.test(h)) return true;
  if (isIPv4(h)) return localV4(h);
  if (!isIPv6(h)) return false;
  const lower = h.toLowerCase();
  if (lower === '::1') return true;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
  if (mapped) return localV4(mapped[1]!);
  const first = parseInt(lower.split(':')[0] || '0', 16);
  return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80;
}

/**
 * Whether an ICE candidate (`candidate:1 1 UDP 2122 192.168.1.5 5000 typ host`, with or without the
 * SDP's `a=`) is a host candidate on a local address. Server-reflexive, peer-reflexive and relayed
 * candidates are not: each names an address outside, or a path through another party.
 */
export function localCandidate(candidate: string): boolean {
  const f = candidate.trim().replace(/^a=/, '').split(/\s+/);
  // foundation component protocol priority address port "typ" type …
  if (f.length < 8 || f[6] !== 'typ' || f[7] !== 'host') return false;
  return isLocalAddress(f[4]!);
}

/** An SDP without the candidate lines that are not local; the rest as it came. */
export function localOnlySdp(sdp: string): string {
  return sdp
    .split(/\r?\n/)
    .filter((line) => !line.startsWith('a=candidate:') || localCandidate(line))
    .join('\r\n');
}
