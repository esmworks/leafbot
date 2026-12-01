import type { PushLevel } from '@leafbot/shared';
import Constants, { ExecutionEnvironment } from 'expo-constants';
import { useFocusEffect } from 'expo-router';
import * as Notifications from 'expo-notifications';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import * as ExpoCrypto from 'expo-crypto';
import { AppState, Platform } from 'react-native';
import { locale } from '@/i18n';
import { badgeBots } from '@/components/sidebar/mutes';
import { apiFor } from './api';
import { useMutes } from './mutes';
import { noticeKeyFor } from './noticeKeys';
import { useUnread } from './seen';
import { useServer } from './server';
import { nav } from './nav';
import { nativePushToken } from './pushToken';
import { useStored } from './stored';

/**
 * Notifications on the phone while the app is closed. The app asks the phone's push service (Apple's
 * on an iPhone, Google's FCM on Android) for this phone's device token. It hands the token to the
 * Leaf Bot account, which sends the notices servers ask for, and tells the server the phone's
 * choices (level, muted bots, language) so it knows which notices are wanted. The account never
 * sees what a bot wrote: on an iPhone with the notification extension the server seals the bot's
 * name and words with a key this phone gave it (noticeKeys.ts) and the extension opens them while
 * the app is closed; elsewhere the words are generic ("New activity on <server>"). A server that
 * has its owner's own Apple key still
 * sends to an iPhone itself, with the token it was told. Android needs the Firebase
 * `google-services.json` of the account's project as `expo.android.googleServicesFile` when the
 * app is built, and Expo Go cannot receive another app's notifications.
 *
 * The server is not told an Android phone's token: it gets the SHA-256 of it, which only names the
 * phone for its choices.
 */

/** The same key the web app keeps its level under, so the two read alike. */
export const LEVEL_KEY = 'leafbot.notify';
/** What the server knows this phone by: the Apple token, or for Android a hash of Google's. */
const TOKEN_KEY = 'leafbot.push.token';
/** The token as the phone's push service gave it, which only the account is told. */
const NATIVE_KEY = 'leafbot.push.native';

const EMPTY: Readonly<Record<string, never>> = {};

export const pushSupported =
  (Platform.OS === 'ios' || Platform.OS === 'android') &&
  Constants.executionEnvironment !== ExecutionEnvironment.StoreClient;

export type PushPermission = Notifications.PermissionStatus | 'unsupported';

/** The conversation on screen, if any. */
let viewing: string | null = null;

// While the app is open a notice still shows, unless it is about the conversation on screen,
// which updates live.
if (pushSupported) {
  Notifications.setNotificationHandler({
    handleNotification: async (n) => {
      const { kind, threadId } = payloadOf(n.request);
      const show = kind === 'test' || threadId !== viewing;
      // The number on the icon is set from the bot list while the app is open.
      return { shouldShowBanner: show, shouldShowList: show, shouldPlaySound: show, shouldSetBadge: false };
    },
  });
}

/** Marks the conversation on screen while its screen is in front, so its notices stay quiet. */
export function useViewingThread(threadId: string | undefined) {
  useFocusEffect(
    useCallback(() => {
      if (!threadId) return;
      viewing = threadId;
      return () => {
        if (viewing === threadId) viewing = null;
      };
    }, [threadId]),
  );
}

/** The server puts its fields next to `aps`, which the phone hands over as the trigger's payload. */
function payloadOf(request: Notifications.NotificationRequest): Record<string, unknown> {
  const { trigger, content } = request;
  const pushed = trigger && 'type' in trigger && trigger.type === 'push' ? trigger : undefined;
  // On Android the fields come in the message's data, on an iPhone next to `aps`.
  const fromAndroid = (pushed?.remoteMessage as { data?: Record<string, unknown> } | undefined)?.data;
  return pushed?.payload ?? fromAndroid ?? content.data ?? {};
}

/** This phone's notification level, kept on the phone. */
export function usePushLevel(): [PushLevel, (level: PushLevel) => void, boolean] {
  return useStored<PushLevel>(LEVEL_KEY, 'all');
}

/** Whether the phone lets the app notify, read again whenever the app comes back to the front. */
export function usePushPermission(): [PushPermission, () => Promise<PushPermission>] {
  const [status, setStatus] = useState<PushPermission>(
    pushSupported ? Notifications.PermissionStatus.UNDETERMINED : 'unsupported',
  );
  useEffect(() => {
    if (!pushSupported) return;
    const read = () =>
      Notifications.getPermissionsAsync()
        .then((p) => setStatus(p.status))
        .catch(() => undefined);
    void read();
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') void read();
    });
    return () => sub.remove();
  }, []);
  const ask = useCallback(async () => {
    if (!pushSupported) return 'unsupported' as const;
    const p = await Notifications.requestPermissionsAsync();
    setStatus(p.status);
    if (p.status === Notifications.PermissionStatus.GRANTED)
      void fetchToken().catch((err: unknown) => console.warn('push token', err));
    return p.status;
  }, []);
  return [status, ask];
}

/** This phone's device token once the phone has given one, for the test notification. */
export function usePushToken(): string | null {
  return useStored<string | null>(TOKEN_KEY, null)[0];
}

let tokenSetter: ((token: string) => void) | null = null;
let nativeSetter: ((token: string) => void) | null = null;

/** The name the server keeps this phone's choices under: Apple's token, or a hash of Google's. */
async function serverToken(native: string): Promise<string> {
  if (Platform.OS === 'ios') return native;
  return ExpoCrypto.digestStringAsync(ExpoCrypto.CryptoDigestAlgorithm.SHA256, native);
}

async function takeToken(native: string) {
  nativePushToken.set(native);
  nativeSetter?.(native);
  tokenSetter?.(await serverToken(native));
}

async function fetchToken() {
  const t = await Notifications.getDevicePushTokenAsync();
  if (typeof t.data === 'string') await takeToken(t.data);
}

/**
 * Follows the phone's push service while signed in to `origin`: asks once for permission, gets
 * the token again (Apple may change it), keeps the server's copy of the choices current, clears
 * delivered notifications when the app opens and notes a tapped one for the bot list to open.
 */
export function usePush(origin: string | null, signedIn: boolean) {
  const [level, , levelLoaded] = usePushLevel();
  const { mutes: shownMutes, synced, loaded: mutesLoaded } = useMutes(origin);
  // With the server keeping the person's mutes, it holds back a muted bot's notices itself; a copy
  // here would keep a bot quiet on this phone after it was turned on again elsewhere.
  const mutes = synced ? EMPTY : shownMutes;
  const [token, setToken] = useStored<string | null>(TOKEN_KEY, null);
  const [native, setNative] = useStored<string | null>(NATIVE_KEY, null);
  const { registerPush } = useServer();
  const active = pushSupported && !!origin && signedIn;
  const unread = useUnread(origin);
  // A muted bot is left out of the count, on the icon and in the list the server counts on from.
  // The same bots in a new array are not a change.
  const unreadKey = unread && badgeBots(unread, shownMutes).join(',');

  useEffect(() => {
    if (!active || !levelLoaded) return;
    let gone = false;
    tokenSetter = (t) => {
      if (!gone) setToken(t);
    };
    nativeSetter = (t) => {
      if (!gone) setNative(t);
    };
    const sync = async () => {
      // Android shows no permission question, and no notice, until the app has a channel.
      if (Platform.OS === 'android') {
        await Notifications.setNotificationChannelAsync('default', {
          name: 'Leaf Bot',
          importance: Notifications.AndroidImportance.DEFAULT,
        });
      }
      let { status } = await Notifications.getPermissionsAsync();
      // Asked once, the first time the person is signed in and has not turned notifications off.
      if (status === Notifications.PermissionStatus.UNDETERMINED && level !== 'off') {
        ({ status } = await Notifications.requestPermissionsAsync());
      }
      if (status === Notifications.PermissionStatus.GRANTED) await fetchToken();
    };
    const onActive = () => {
      void Notifications.dismissAllNotificationsAsync().catch(() => undefined);
      void sync().catch((err: unknown) => console.warn('push token', err));
    };
    onActive();
    const state = AppState.addEventListener('change', (s) => {
      if (s === 'active') onActive();
    });
    const changed = Notifications.addPushTokenListener((t) => {
      if (typeof t.data === 'string') void takeToken(t.data).catch(() => undefined);
    });
    return () => {
      gone = true;
      tokenSetter = null;
      nativeSetter = null;
      state.remove();
      changed.remove();
    };
  }, [active, levelLoaded, level, setToken, setNative]);

  // The account is told the phone's token whenever it changes, and the language the notice's
  // generic words come in. Not while notifications are off here, when the phone wants none.
  useEffect(() => {
    if (!active || !native || level === 'off') return;
    registerPush({
      token: native,
      platform: Platform.OS === 'ios' ? 'ios' : 'android',
      lang: locale === 'tr' ? 'tr' : 'en',
    }).catch((err: unknown) => console.warn('push account register', err));
  }, [active, native, level, registerPush]);

  // The icon shows how many bots have replies not yet read, as the computer's does; the server
  // counts on from the same list while the app is closed.
  useEffect(() => {
    if (!pushSupported || unreadKey === undefined) return;
    const count = unreadKey ? unreadKey.split(',').length : 0;
    void Notifications.setBadgeCountAsync(count).catch(() => undefined);
  }, [unreadKey]);

  // The key the server seals notices for this phone with, when this build can open them, with the
  // server it is for: one read for another server is never sent to this one.
  const [noticeKey, setNoticeKey] = useState<{ origin: string; key: string | null } | null>(null);
  useEffect(() => {
    if (!active || !origin) return;
    let gone = false;
    void noticeKeyFor(origin).then((key) => {
      if (!gone) setNoticeKey({ origin, key });
    });
    return () => {
      gone = true;
    };
  }, [active, origin]);
  const sealKey = noticeKey?.origin === origin ? noticeKey.key : undefined;

  // A choice changed on this phone reaches the server at once, and so does a bot read here.
  useEffect(() => {
    if (!active || !token || !levelLoaded || !mutesLoaded || sealKey === undefined) return;
    const ids = unreadKey === undefined ? undefined : unreadKey ? unreadKey.split(',') : [];
    apiFor()
      .pushDevice({
        token,
        platform: Platform.OS === 'ios' ? 'ios' : 'android',
        locale,
        level,
        mutes,
        ...(ids ? { unread: ids } : {}),
        ...(sealKey ? { sealKey } : {}),
      })
      .catch((err: unknown) => console.warn('push register', err));
  }, [active, origin, token, level, mutes, levelLoaded, mutesLoaded, unreadKey, sealKey]);

  useEffect(() => {
    if (!pushSupported) return;
    const take = (r: Notifications.NotificationResponse | null) => {
      if (r) tapped(r);
    };
    // A notification that opened the app from closed arrives before any listener is set.
    take(Notifications.getLastNotificationResponse());
    Notifications.clearLastNotificationResponse();
    const sub = Notifications.addNotificationResponseReceivedListener(take);
    return () => sub.remove();
  }, []);
}

interface Target {
  botId: string;
  threadId: string;
}

let pending: Target | null = null;
const listeners = new Set<() => void>();

let lastTapped: string | null = null;

function tapped(r: Notifications.NotificationResponse) {
  // A tap that opened the app can come both as the last response and through the listener.
  const id = r.notification.request.identifier;
  if (id === lastTapped) return;
  lastTapped = id;
  const { botId, threadId } = payloadOf(r.notification.request);
  if (typeof botId !== 'string' || typeof threadId !== 'string') return;
  pending = { botId, threadId };
  listeners.forEach((fn) => fn());
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

/**
 * Opens the conversation of a tapped notification from the bot list, which every signed-in path
 * passes through: a room, or the bot's chat at that thread. Waits for the rooms to know which.
 */
export function useOpenTappedNotice(rooms: { id: string }[] | undefined, roomsSettled: boolean) {
  const target = useSyncExternalStore(subscribe, () => pending);
  useEffect(() => {
    if (!target || !roomsSettled) return;
    pending = null;
    listeners.forEach((fn) => fn());
    if (rooms?.some((r) => r.id === target.threadId)) nav.room(target.threadId);
    else nav.chat(target.botId, { threadId: target.threadId });
  }, [target, rooms, roomsSettled]);
}
