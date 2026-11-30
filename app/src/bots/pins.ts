import { createPinStore, type PinStorage } from '@leafbot/client/tunnel';

const PINS = 'leafbot.web.pins';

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
