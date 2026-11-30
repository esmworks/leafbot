/**
 * Release highlights the app shows each person once, in its "What's new" window, newest first. An
 * entry goes in with the change it tells of, only for a change worth interrupting someone for; its
 * words are in the app's catalogs under `whatsNew.item.<item>.title` and `.body`. A person who
 * starts using the app after an entry never sees it: their first run marks the newest as seen.
 */
export const ANNOUNCEMENTS = [
  {
    id: '2026-12-backup-accounts',
    items: ['backupAccounts', 'planMeter', 'devServers', 'ask'],
  },
] as const satisfies readonly { id: string; items: readonly string[] }[];

export type Announcement = (typeof ANNOUNCEMENTS)[number];
export type AnnouncementItem = Announcement['items'][number];

/** The entry a person who has seen everything has seen last. */
export const LATEST_ANNOUNCEMENT: string = ANNOUNCEMENTS[0].id;

/** The newest entry a person has not seen yet, or null. */
export function unseenAnnouncement(seen: string | null | undefined): Announcement | null {
  const latest = ANNOUNCEMENTS[0];
  return latest.id === seen ? null : latest;
}
