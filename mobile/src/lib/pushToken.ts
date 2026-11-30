/**
 * The token this phone's platform gave it for notifications (APNs on an iPhone, FCM on Android), as
 * last seen while the app ran. Kept apart from the push screens so signing out can ask the account
 * service to forget it without depending on them.
 */
let current: string | null = null;

export const nativePushToken = {
  get: () => current,
  set: (token: string | null) => {
    current = token;
  },
};
