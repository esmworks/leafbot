import { createPinStore, type PinStorage } from '@leafbot/client/tunnel';

const PINS = 'serverPins';

/**
 * The panel signs in with a token and never learns the account's id, so its pins share one scope; they
 * go when the token does (sign-out, a token the service no longer takes, a new code).
 */
export const PIN_SCOPE = 'extension';

const storage: PinStorage = {
  read: async () => {
    const v = await chrome.storage.local.get([PINS]);
    return typeof v[PINS] === 'string' ? (v[PINS] as string) : null;
  },
  write: (text) => chrome.storage.local.set({ [PINS]: text }),
};

/** The server keys this Chrome has seen. */
export const pins = createPinStore(storage);
