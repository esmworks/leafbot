import type { ServerEntry } from './account';

/** What the page starts with: see `discover` in BotsApp.tsx. */
export type Start =
  | { at: 'unsupported' | 'accountDown' | 'signIn' }
  | { at: 'servers'; servers: ServerEntry[]; pick?: ServerEntry; signedIn: boolean };

/**
 * What the page starts with when the account says nobody is signed in. The account is optional in
 * the desktop app: with this computer's own server there, the page lists it alone and opens it. The
 * sign-in is offered beside it (see `signedIn`), not put in front of it. Without one (the desktop
 * runs none, or this is the website) there is nothing to open, so the page asks for the sign-in.
 */
export function startSignedOut(here: ServerEntry | null): Start {
  return here ? { at: 'servers', servers: [here], pick: here, signedIn: false } : { at: 'signIn' };
}
