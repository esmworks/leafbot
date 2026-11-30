import { describe, expect, it } from 'vitest';
import { available, launchedAppStep, windowOpens, type Feature } from './account-optional';

describe('windowOpens', () => {
  it('lists the account servers when signed in', () => {
    expect(windowOpens({ signedIn: true, local: true })).toBe('servers');
    expect(windowOpens({ signedIn: true, local: false })).toBe('servers');
  });

  it("opens this computer's server with no account", () => {
    expect(windowOpens({ signedIn: false, local: true })).toBe('this-computer');
  });

  it('asks for the sign-in only where there is no server on this computer to open', () => {
    expect(windowOpens({ signedIn: false, local: false })).toBe('sign-in');
  });
});

describe('available', () => {
  const own: Feature[] = ['this-computer', 'launched-apps', 'quick-window', 'strip'];
  const account: Feature[] = [
    'account-servers',
    'remote-access',
    'invites',
    'offer-computer',
    'kept-screens',
  ];

  it("keeps everything about this computer's server working signed out", () => {
    for (const f of own) expect(available(f, { signedIn: false, local: true })).toBe(true);
  });

  it('holds what reaches other servers or people until signed in', () => {
    for (const f of account) {
      expect(available(f, { signedIn: false, local: true })).toBe(false);
      expect(available(f, { signedIn: true, local: true })).toBe(true);
    }
  });

  it('has nothing of this computer to open where no server runs, signed out', () => {
    for (const f of own) expect(available(f, { signedIn: false, local: false })).toBe(false);
  });

  it("still shows the account's servers in the strip where this computer runs none", () => {
    expect(available('strip', { signedIn: true, local: false })).toBe(true);
    expect(available('quick-window', { signedIn: true, local: false })).toBe(false);
  });
});

describe('launchedAppStep', () => {
  it('opens the app once the server is up', () => {
    expect(launchedAppStep({ local: true, up: true })).toBe('open');
  });

  it('waits for a server that is on its way up', () => {
    expect(launchedAppStep({ local: true, up: false })).toBe('wait');
  });

  it('shows the window where no server runs', () => {
    expect(launchedAppStep({ local: false, up: false })).toBe('window');
  });
});
