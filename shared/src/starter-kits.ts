import { z } from 'zod';
import type { Schedule } from './schedule.js';
import { PROFILE_HELP } from './schemas.js';

/**
 * Ready-made bots and what each brings along. A starter's own words (name, description,
 * instructions) are in the app's catalogs; the skills and routines it brings are written by the
 * server, in the server's language, when the bot is made from it.
 *
 * What comes with a starter is only what works without anyone's sign-in: its skills, switched on
 * for that bot alone, and its routines, made switched off so nothing runs before the person has
 * looked at it. The apps it works best with are offered in its first conversation, each with a
 * Connect button, and never connected for the person: each one asks for their own account.
 */

/** The general bot, the kinds of work the profile asks about, then the bots for one kind of job. */
export const STARTER_IDS = [
  'general',
  ...PROFILE_HELP,
  'analyst',
  'checker',
  'meetings',
  'support',
  'marketing',
  'sales',
  'money',
  'travel',
] as const;
export type StarterId = (typeof STARTER_IDS)[number];
export const StarterIdSchema = z.enum(STARTER_IDS);

/**
 * Skills the starters bring, by name. A bot reads a skill by its name, so the name is the same in
 * every language; the server's catalog has `kit.skill.<name>.description` and `.body` for each.
 */
export const STARTER_SKILLS = [
  'sourced-brief',
  'voice-edit',
  'reply-draft',
  'spreadsheet-work',
  'document-summary',
  'careful-web-task',
  'daily-brief',
  'follow-up-list',
  'change-review',
  'bug-hunt',
  'study-plan',
  'practice-quiz',
  'data-check',
  'fact-check',
  'meeting-notes',
  'support-reply',
  'content-brief',
  'account-brief',
  'bill-review',
  'trip-plan',
] as const;
export type StarterSkill = (typeof STARTER_SKILLS)[number];

/** Routines the starters bring; the server's catalog has `kit.routine.<key>.name` and `.prompt`. */
export const STARTER_ROUTINES = [
  'morningBrief',
  'weeklyReview',
  'weeklyNumbers',
  'weeklyContent',
  'monthlyBills',
] as const;
export type StarterRoutineKey = (typeof STARTER_ROUTINES)[number];

/** A routine a starter brings, made switched off. */
export interface StarterRoutine {
  key: StarterRoutineKey;
  schedule: Schedule;
}

export interface StarterKit {
  skills: readonly StarterSkill[];
  routines: readonly StarterRoutine[];
  /** Catalog ids (`CONNECTION_CATALOG`) of the apps it works best with, most useful first. */
  apps: readonly string[];
}

export const STARTER_KITS: Record<StarterId, StarterKit> = {
  general: { skills: [], routines: [], apps: [] },
  research: { skills: ['sourced-brief'], routines: [], apps: ['notion', 'readwise'] },
  writing: { skills: ['voice-edit', 'reply-draft'], routines: [], apps: ['notion', 'google-docs'] },
  documents: {
    skills: ['spreadsheet-work', 'document-summary'],
    routines: [],
    apps: ['google-docs', 'dropbox', 'box'],
  },
  web: { skills: ['careful-web-task'], routines: [], apps: [] },
  planning: {
    skills: ['daily-brief', 'follow-up-list'],
    routines: [{ key: 'morningBrief', schedule: { type: 'weekdays', time: '08:30' } }],
    apps: ['todoist', 'notion', 'cal-com'],
  },
  code: { skills: ['change-review', 'bug-hunt'], routines: [], apps: ['linear', 'sentry', 'gitlab'] },
  learning: {
    skills: ['study-plan', 'practice-quiz'],
    routines: [{ key: 'weeklyReview', schedule: { type: 'weekly', days: [0], time: '18:00' } }],
    apps: [],
  },
  analyst: {
    skills: ['spreadsheet-work', 'data-check'],
    routines: [{ key: 'weeklyNumbers', schedule: { type: 'weekly', days: [1], time: '09:00' } }],
    apps: ['airtable', 'posthog', 'mixpanel'],
  },
  checker: { skills: ['fact-check'], routines: [], apps: [] },
  meetings: {
    skills: ['meeting-notes', 'follow-up-list'],
    routines: [],
    apps: ['fathom', 'fireflies', 'granola', 'otter-ai'],
  },
  support: { skills: ['support-reply', 'voice-edit'], routines: [], apps: ['intercom', 'help-scout'] },
  marketing: {
    skills: ['content-brief', 'voice-edit'],
    routines: [{ key: 'weeklyContent', schedule: { type: 'weekly', days: [1], time: '10:00' } }],
    apps: ['buffer', 'canva', 'semrush'],
  },
  sales: { skills: ['account-brief', 'reply-draft'], routines: [], apps: ['attio', 'apollo-io', 'hunter'] },
  money: {
    skills: ['bill-review'],
    routines: [{ key: 'monthlyBills', schedule: { type: 'monthly', day: 1, time: '09:00' } }],
    apps: [],
  },
  travel: { skills: ['trip-plan'], routines: [], apps: ['kiwi-com', 'mapbox'] },
};

/** Whether a starter brings anything beyond its words. */
export function starterBrings(id: StarterId): boolean {
  const kit = STARTER_KITS[id];
  return kit.skills.length + kit.routines.length + kit.apps.length > 0;
}

/** The skill catalog's groups, in the order they are shown, each with its skills. */
export const STARTER_SKILL_GROUPS = {
  research: ['sourced-brief', 'fact-check'],
  writing: ['voice-edit', 'reply-draft', 'content-brief'],
  data: ['spreadsheet-work', 'document-summary', 'data-check'],
  planning: ['daily-brief', 'follow-up-list', 'meeting-notes', 'trip-plan'],
  code: ['change-review', 'bug-hunt'],
  learning: ['study-plan', 'practice-quiz'],
  customers: ['support-reply', 'account-brief'],
  everyday: ['careful-web-task', 'bill-review'],
} as const satisfies Record<string, readonly StarterSkill[]>;
export type StarterSkillGroup = keyof typeof STARTER_SKILL_GROUPS;

/** The ready-made bots' groups, in the order they are shown, each with its bots. */
export const STARTER_GROUPS = {
  everyday: ['general', 'planning', 'web', 'money', 'travel'],
  work: ['research', 'writing', 'documents', 'meetings', 'checker'],
  business: ['analyst', 'support', 'marketing', 'sales'],
  build: ['code', 'learning'],
} as const satisfies Record<string, readonly StarterId[]>;
export type StarterGroup = keyof typeof STARTER_GROUPS;

/** The ready-made bots shown first, large. */
export const FEATURED_STARTERS: readonly StarterId[] = ['research', 'planning', 'documents'];

/** A catalog skill as the server writes it, in its language. */
export interface CatalogSkill {
  name: StarterSkill;
  title: string;
  description: string;
  body: string;
}

/** What the ready-made bots and their skills are made of, as the server writes them. */
export interface StarterCatalog {
  skills: CatalogSkill[];
  routines: { key: StarterRoutineKey; name: string; prompt: string }[];
}
