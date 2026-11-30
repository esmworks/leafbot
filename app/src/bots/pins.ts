import { createPinStore, type PinStorage } from '@leafbot/client/tunnel';

const PINS = 'leafbot.web.pins';
const WHO = 'leafbot.web.pins.account';

/** The desktop app's page has no account id (its shell holds the session), so its pins share one scope. */
export const DESKTOP_SCOPE = 'desktop';

const storage: PinStorage = {
  read: async () => {
    try {
      return localStorage.getItem(PINS);
    } catch {
      return null;
    }
  },
  write: async (text) => {
    try {
      localStorage.setItem(PINS, text);
    } catch {
      // Not kept: the next visit trusts the account for this server again.
    }
  },
};

/** The server keys this browser has seen, per account and server. */
export const pins = createPinStore(storage);

function lastAccount(): string | null {
  try {
    return localStorage.getItem(WHO);
  } catch {
    return null;
  }
}

function setLastAccount(id: string | null) {
  try {
    if (id) localStorage.setItem(WHO, id);
    else localStorage.removeItem(WHO);
  } catch {
    // Nothing kept.
  }
}

/**
 * The website's session answered: another account than the one seen last drops that one's pins, as
 * the person signed out of it (the sign-out itself happens on the website's own pages).
 */
export async function sessionIs(userId: string): Promise<void> {
  const before = lastAccount();
  setLastAccount(userId);
  if (before && before !== userId) await pins.forgetAccount(before);
}

/** The website's session is gone: the account that was signed in forgets what this browser pinned. */
export async function sessionEnded(): Promise<void> {
  const before = lastAccount();
  setLastAccount(null);
  if (before) await pins.forgetAccount(before);
}
