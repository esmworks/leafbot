import { toB64url } from '@leafbot/client/tunnel';
import { getRandomBytes } from 'expo-crypto';
import { Directory, File, Paths } from 'expo-file-system';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

/**
 * Keys this phone makes, one per server, so a notice that comes through the account service while
 * the app is closed can carry the bot's name and words: the server seals them with the phone's key
 * for that server, the account service and Apple pass them on unread, and the app's notification
 * extension opens them before the notice shows. A key goes to its server only over the tunnel,
 * which the account service cannot read.
 *
 * The keys are kept in the keychain and copied into the app group, where the extension reads them;
 * the extension tries each, since a notice does not say which server sent it.
 */

/** The app group the app and its extensions share (app.json, the widgets plugin's `groupIdentifier`). */
const GROUP = 'group.com.esmworks.leafbot';
/** The extension that opens sealed notices (plugins/notice-opener). */
const EXTENSION = 'LeafBotNotices.appex';
/** What the extension reads: `{ "version": 1, "keys": ["<base64url>", ...] }`. */
const KEYS_FILE = 'notice-keys.json';
const STORE_KEY = 'leafbot.push.noticeKeys';
const STORE: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};

/**
 * Whether this build of the app can open a sealed notice. Checked on the app's own files, not its
 * version: new JavaScript reaches older builds of the same version, and a key given by one with no
 * extension would make the server seal notices nothing opens.
 */
export function noticeOpenerInstalled(): boolean {
  if (Platform.OS !== 'ios') return false;
  try {
    return new Directory(Paths.bundle, 'PlugIns', EXTENSION).exists && !!Paths.appleSharedContainers[GROUP];
  } catch {
    return false;
  }
}

async function readKeys(): Promise<Record<string, string>> {
  try {
    const v = JSON.parse((await SecureStore.getItemAsync(STORE_KEY, STORE)) ?? '{}') as unknown;
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
    return Object.fromEntries(Object.entries(v).filter(([, k]) => typeof k === 'string' && k.length === 43));
  } catch {
    return {};
  }
}

/** Copies the keys where the extension reads them. */
async function share(keys: Record<string, string>): Promise<void> {
  const group = Paths.appleSharedContainers[GROUP];
  if (!group) return;
  const file = new File(group, KEYS_FILE);
  file.create({ overwrite: true, intermediates: true });
  await file.write(JSON.stringify({ version: 1, keys: [...new Set(Object.values(keys))] }));
}

/**
 * The key this phone gives the server at `origin`, made the first time; null when this build cannot
 * open sealed notices, or the key cannot be kept.
 */
export async function noticeKeyFor(origin: string): Promise<string | null> {
  if (!noticeOpenerInstalled()) return null;
  try {
    const keys = await readKeys();
    let key = keys[origin];
    if (!key) {
      key = toB64url(getRandomBytes(32));
      keys[origin] = key;
      await SecureStore.setItemAsync(STORE_KEY, JSON.stringify(keys), STORE);
    }
    // Written each time, so a copy lost with the app group's files comes back.
    await share(keys);
    return key;
  } catch (err) {
    console.warn('notice key', err);
    return null;
  }
}
