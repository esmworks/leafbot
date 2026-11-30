import AsyncStorage from '@react-native-async-storage/async-storage';
import { createPinStore, type PinStorage } from '@leafbot/client/tunnel';
import * as ExpoCrypto from 'expo-crypto';

/** Where the server keys this phone has seen are kept; one sign-in at a time lives on the phone. */
export const PINS_KEY = 'leafbot.pins';

const storage: PinStorage = {
  read: () => AsyncStorage.getItem(PINS_KEY).catch(() => null),
  write: (text) => AsyncStorage.setItem(PINS_KEY, text),
};

/** The server keys this phone has seen, per account and server. */
export const pins = createPinStore(storage);

/** SHA-256 for the fingerprints, as Hermes has no WebCrypto. */
export const sha256 = async (data: Uint8Array<ArrayBuffer>) =>
  new Uint8Array(await ExpoCrypto.digest(ExpoCrypto.CryptoDigestAlgorithm.SHA256, data));
