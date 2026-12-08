import { localPeer, openPinned, Tunnel, TunnelError, type TunnelEndCode } from '@leafbot/client/tunnel';
import { connectPeer } from '@leafbot/client/webrtc';
import { useLocale } from '@/i18n';
import { desktop } from '@/lib/desktop';
import { rememberLoopback } from '@/lib/transport';
import { account, type ServerEntry } from './account';
import { loadDevice } from './device';
import { pins } from './pins';
import { openingTickets } from './tickets';

/** This computer's own server in the list, in the desktop app; no account server has this id. */
export const THIS_COMPUTER = 'this-computer';

/** This computer's own server where the desktop app runs one, with its id at the account if linked. */
export async function thisComputer(
  name: string,
): Promise<{ entry: ServerEntry; hostId: string | null } | null> {
  const c = await desktop?.local?.here().catch(() => null);
  if (!c) return null;
  return { entry: { id: THIS_COMPUTER, name, role: 'owner', publicKey: '', seenAt: 0 }, hostId: c.hostId };
}

/**
 * Opens this computer's own server on the desktop app's local way in: on loopback with a pass the
 * app asks for with the access key it keeps, with no ticket, relay or account. Asked again on each
 * open, as a pass opens one connection and the server's port can change when it restarts.
 */
async function openThisComputer(onEnd: (code: TunnelEndCode) => void): Promise<Tunnel> {
  const c = await desktop?.local?.connection().catch(() => null);
  if (!c) throw new TunnelError('closed');
  const tunnel = await Tunnel.openLocal({
    peer: localPeer({ origin: c.origin, pass: c.pass, language: useLocale.getState().locale }),
    onEnd,
  });
  // The page's frames load from there (see `ServerFrame`), as a frame cannot use the tunnel.
  rememberLoopback(tunnel, c.origin);
  return tunnel;
}

/**
 * Whether a server in the account's list is the new Leaf Bot server, which this page cannot open: it
 * speaks another tunnel and answers this page's channels with `bye unsupported`. Its id at the account
 * is a UUIDv7; this server's is a UUIDv4 (`newId`), so the list says which is which before any
 * connection is tried.
 */
export function isNewServer(id: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id);
}

/** The relay browsers and servers find each other through; another one only for development. */
export const RELAY_URL: string =
  (import.meta.env.VITE_LEAFBOT_RELAY_URL as string | undefined) || 'wss://signal.leafbot.app/v1/signal';

/**
 * Opens a tunnel to one of the person's servers: tickets from the account service for this
 * browser's device key, the WebRTC setup through the relay, then the proof both ways. The server
 * must hold the key the account service lists for it; a ticket naming another key is refused. A key
 * other than the one this browser saw for the server first is refused too (`PinChangedError`) until
 * the person trusts it.
 */
export async function openServer(server: ServerEntry, onEnd: (code: TunnelEndCode) => void): Promise<Tunnel> {
  if (server.id === THIS_COMPUTER) return openThisComputer(onEnd);
  if (!account.pinScope()) await account.session();
  return openPinned({ store: pins }, account.pinScope()!, server, () => openChecked(server, onEnd));
}

async function openChecked(server: ServerEntry, onEnd: (code: TunnelEndCode) => void): Promise<Tunnel> {
  const device = await loadDevice();
  const ticket = async () => {
    const t = await account.ticket(server.id, device.jkt);
    if (t.publicKey !== server.publicKey) throw new TunnelError('host-proof');
    return t.ticket;
  };
  const tickets = openingTickets(ticket);
  // A restart of ICE on the open connection asks for its own ticket: `forRelay` asks one ahead for the
  // proof that a restart has no use for.
  const peer = await connectPeer({ relayUrl: RELAY_URL, ticket: tickets.forRelay, restartTicket: ticket });
  return Tunnel.open({
    peer,
    device,
    ticket: tickets.forProof,
    hostKey: server.publicKey,
    language: useLocale.getState().locale,
    onEnd,
  });
}
