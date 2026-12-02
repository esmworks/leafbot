import { z } from 'zod';
import type { NoticeEvent } from './events.js';
import { LOCALES } from './i18n';
import { Id, type BotSummary } from './schemas.js';

/** Which notices reach a device: every reply and request, only requests, or none. */
export const PushLevel = z.enum(['all', 'needsYou', 'off']);
export type PushLevel = z.infer<typeof PushLevel>;

/** Muted bots and until when (ms since the epoch); null keeps a bot muted until unmuted. */
export const PushMutes = z.record(Id, z.number().int().nullable());
export type PushMutes = z.infer<typeof PushMutes>;

/**
 * A phone app asking for notifications while it is closed. The token comes from the phone's
 * push service; the level and mutes are the choices made in the app on that phone. An Android
 * phone gives the SHA-256 (hex) of its FCM token instead: its real token goes only to the account
 * service, and this server keeps the phone's choices under that identifier.
 */
export const PushDeviceSet = z.object({
  token: z
    .string()
    .trim()
    .regex(/^[0-9a-fA-F]{32,200}$/),
  platform: z.enum(['ios', 'android']),
  locale: z.enum(LOCALES),
  level: PushLevel,
  mutes: PushMutes.default({}),
  /**
   * The bots with replies not yet read on this phone, which the number on the app's icon counts.
   * The server adds the bot of each notice it sends, so the number grows while the app is closed.
   * Left out by an app that keeps no such number, and while the phone has not read its list yet.
   */
  unread: z.array(Id).max(1000).optional(),
  /**
   * A 32-byte key (base64url) this phone made for this server, so a notice sent through the account
   * service carries the bot's name and words sealed for this phone alone. Given only by an app that
   * can open such a notice while closed; without it the phone gets the service's own words.
   */
  sealKey: z
    .string()
    .regex(/^[A-Za-z0-9_-]{43}$/)
    .optional(),
});
export type PushDeviceSet = z.infer<typeof PushDeviceSet>;

/**
 * A Live Activity the iPhone app started on the lock screen for a conversation's work: Apple's
 * token for that one activity, and the language its words are written in.
 */
export const LiveActivitySet = z.object({
  token: z
    .string()
    .trim()
    .regex(/^[0-9a-fA-F]{32,400}$/),
  locale: z.enum(LOCALES),
  /** When the phone started it (ms since the epoch), so a token Apple replaces keeps the count. */
  since: z.number().int().positive().optional(),
});
export type LiveActivitySet = z.infer<typeof LiveActivitySet>;

/**
 * The name the phone's Live Activity layout is registered under, which every update must carry,
 * and the phases of the work it shows.
 */
export const LIVE_ACTIVITY_NAME = 'BotWork';
export type LiveActivityPhase = 'working' | 'waiting' | 'done' | 'failed' | 'stopped';

/** What a Live Activity shows; the words come already in the person's language. */
export interface LiveActivityProps {
  bot: string;
  state: string;
  phase: LiveActivityPhase;
  /** When the work began (ms since the epoch): the lock screen counts the time from it itself. */
  since: number;
}

/** The Apple key that lets this server send notifications to the iPhone app. */
export const ApnsSet = z.object({
  teamId: z
    .string()
    .trim()
    .regex(/^[A-Z0-9]{10}$/),
  keyId: z
    .string()
    .trim()
    .regex(/^[A-Z0-9]{10}$/),
  bundleId: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/)
    .max(155),
  /** The contents of the .p8 file Apple gives once. */
  key: z.string().min(100).max(4000),
});
export type ApnsSet = z.infer<typeof ApnsSet>;

/** Whether the server can send to iPhones; the key itself never leaves the server. */
export interface ApnsStatus {
  configured: boolean;
  teamId: string | null;
  keyId: string | null;
  bundleId: string | null;
  /** The account service sends notifications for this server, so it needs no key of its own. */
  account?: boolean;
}

/**
 * Turns a bot's notifications off on all the person's devices: until then, or until turned on
 * (null). With `keepCards` only its replies are turned off: its cards and failures still notify.
 */
export const MuteSet = z.object({
  until: z.string().datetime({ offset: true }).nullable(),
  keepCards: z.boolean().optional(),
});
export type MuteSet = z.infer<typeof MuteSet>;

/**
 * The person's mutes as the bot list carries them, in the form the devices keep; null when the
 * server keeps none (an older one), and each device goes on with its own.
 */
export function summaryMutes(summaries: readonly Pick<BotSummary, 'botId' | 'mute'>[]): PushMutes | null {
  if (!summaries.some((s) => s.mute !== undefined)) return null;
  return Object.fromEntries(
    summaries.flatMap((s) => (s.mute ? [[s.botId, s.mute.until ? Date.parse(s.mute.until) : null]] : [])),
  );
}

/**
 * The bots the person hears of only when they wait on them, as the bot list carries them, in the
 * form the devices keep mutes; null when the server keeps no such choice (an older one).
 */
export function summaryQuiet(summaries: readonly Pick<BotSummary, 'botId' | 'quiet'>[]): PushMutes | null {
  if (!summaries.some((s) => s.quiet !== undefined)) return null;
  return Object.fromEntries(
    summaries.flatMap((s) => (s.quiet ? [[s.botId, s.quiet.until ? Date.parse(s.quiet.until) : null]] : [])),
  );
}

/** Whether the bot is in these mutes now; one whose time has passed no longer counts. */
export function mutedNow(mutes: PushMutes, botId: string, now = Date.now()): boolean {
  if (!(botId in mutes)) return false;
  const until = mutes[botId];
  return until === null || until === undefined || until > now;
}

/**
 * Whether a notice is worth a notification on a device with these choices. A card of a muted bot
 * that reports to a manager (`via`) comes under the manager's name, unless the manager is muted too.
 * `quiet` holds the bots whose replies alone are muted.
 */
export function pushWanted(
  e: Pick<NoticeEvent, 'kind' | 'botId' | 'via'>,
  level: PushLevel,
  mutes: PushMutes,
  now = Date.now(),
  quiet: PushMutes = {},
): boolean {
  if (level === 'off') return false;
  if (level === 'needsYou' && e.kind === 'reply') return false;
  if (e.kind === 'reply' && mutedNow(quiet, e.botId, now)) return false;
  if (mutedNow(mutes, e.botId, now)) return e.kind === 'needsYou' && !!e.via && !mutedNow(mutes, e.via, now);
  return true;
}
