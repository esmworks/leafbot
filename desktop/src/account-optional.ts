/**
 * What the desktop app offers with and without a Leaf Bot account. The account is optional: this
 * computer's own server runs, opens on loopback and works offline with no account. The account is
 * for reaching the bots from elsewhere and for what involves other servers or other people.
 */

export interface AccountState {
  /** The app holds a session at the account service. */
  signedIn: boolean;
  /** This computer runs a server of its own (`DesktopConfig.local`). */
  local: boolean;
}

/** What the window opens to. */
export type WindowOpens = 'servers' | 'this-computer' | 'sign-in';

/**
 * Signed in, the page lists the account's servers with this computer's first; signed out it opens
 * this computer's server alone. A computer that runs no server of its own has nothing to open
 * without an account, so the window asks for the sign-in, as it always did there.
 */
export function windowOpens({ signedIn, local }: AccountState): WindowOpens {
  if (signedIn) return 'servers';
  return local ? 'this-computer' : 'sign-in';
}

/**
 * Parts of the app that need an account, because they reach other servers, other people or the
 * web through it. Everything else (saved apps, the quick window, the strip over this computer's
 * own bots) belongs to this computer's server and works without one.
 */
export type Feature =
  | 'this-computer'
  | 'launched-apps'
  | 'quick-window'
  | 'strip'
  | 'account-servers'
  | 'remote-access'
  | 'invites'
  | 'offer-computer'
  | 'kept-screens';

const NEEDS_ACCOUNT: ReadonlySet<Feature> = new Set<Feature>([
  'account-servers',
  'remote-access',
  'invites',
  'offer-computer',
  'kept-screens',
]);

/** Whether `feature` can be used in this state. */
export function available(feature: Feature, { signedIn, local }: AccountState): boolean {
  if (NEEDS_ACCOUNT.has(feature)) return signedIn;
  // The rest is about this computer's own server: there is nothing to show where it does not run,
  // except that the strip also lists the account's servers.
  return local || (feature === 'strip' && signedIn);
}

/** What a saved app's launcher does: open it, wait for the server to come up, or show the window. */
export type LaunchedAppStep = 'open' | 'wait' | 'window';

/**
 * Saved apps are installed from this computer's own server's page, so they open there with or
 * without an account; until that server is up they wait. Where it does not run, the window
 * (which then asks for the sign-in) is the only thing there is to show.
 */
export function launchedAppStep({ local, up }: { local: boolean; up: boolean }): LaunchedAppStep {
  if (up) return 'open';
  return local ? 'wait' : 'window';
}
