import { TICKET_TTL_S } from '@leafbot/shared/account';

/** How old a ticket asked for ahead may be when the proof takes it; past that a fresh one is asked for. */
const EARLY_MAX_MS = (TICKET_TTL_S * 1000) / 2;

/**
 * The tickets one tunnel opens with. Each is used once: the first says hello at the relay, the
 * next proves this browser to the server once WebRTC is up. That second one is asked for as soon as
 * the first is in, so the account service answers while WebRTC sets up instead of after it. A
 * ticket lasts a minute, so one that waited too long is left for a fresh one; so is one whose
 * asking failed, as the proof would ask again anyway. The proofs after the first ask as they go.
 */
export function openingTickets(ask: () => Promise<string>, now: () => number = Date.now) {
  let early: { ticket: Promise<string>; at: number } | null = null;
  return {
    forRelay: async (): Promise<string> => {
      const t = await ask();
      const ticket = ask();
      // A failure here shows only if the proof takes this ticket.
      ticket.catch(() => {});
      early = { ticket, at: now() };
      return t;
    },
    forProof: (): Promise<string> => {
      const e = early;
      early = null;
      if (!e || now() - e.at > EARLY_MAX_MS) return ask();
      return e.ticket.catch(() => ask());
    },
  };
}
