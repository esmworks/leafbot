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
  'chief',
  'designer',
  'inbox',
  'assistant',
  'digest',
  'requests',
  'watch',
  'security',
  'qa',
  'prs',
  'home',
  'bookkeeper',
  'hiring',
  'callcoach',
  'spend',
  'social',
  'seo',
  'apps',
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
  'work-routing',
  'team-checkup',
  'bot-design',
  'skill-writing',
  'inbox-triage',
  'meeting-prep',
  'status-digest',
  'request-triage',
  'competitor-watch',
  'security-review',
  'release-test',
  'pr-followup',
  'care-log',
  'invoice-check',
  'candidate-review',
  'interview-kit',
  'call-review',
  'spend-audit',
  'post-ideas',
  'site-audit',
  'life-admin',
  'getting-to-know',
  'app-building',
] as const;
export type StarterSkill = (typeof STARTER_SKILLS)[number];

/** Routines the starters bring; the server's catalog has `kit.routine.<key>.name` and `.prompt`. */
export const STARTER_ROUTINES = [
  'morningBrief',
  'weeklyReview',
  'weeklyNumbers',
  'weeklyContent',
  'monthlyBills',
  'weeklyTeamCheck',
  'inboxMorning',
  'weekPlan',
  'fridayDigest',
  'weeklyMarket',
  'prMorning',
  'weeklyHome',
  'monthlyClose',
  'monthlySpend',
  'weekAhead',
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
  general: {
    skills: [
      'getting-to-know',
      'daily-brief',
      'follow-up-list',
      'life-admin',
      'meeting-prep',
      'careful-web-task',
      'reply-draft',
    ],
    routines: [
      { key: 'morningBrief', schedule: { type: 'weekdays', time: '08:30' } },
      { key: 'weekAhead', schedule: { type: 'weekly', days: [0], time: '19:00' } },
    ],
    apps: ['google-calendar', 'gmail'],
  },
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
  chief: {
    skills: ['work-routing', 'team-checkup'],
    routines: [{ key: 'weeklyTeamCheck', schedule: { type: 'weekly', days: [5], time: '16:00' } }],
    apps: [],
  },
  designer: { skills: ['bot-design', 'skill-writing'], routines: [], apps: [] },
  inbox: {
    skills: ['inbox-triage', 'reply-draft'],
    routines: [{ key: 'inboxMorning', schedule: { type: 'weekdays', time: '08:00' } }],
    apps: ['gmail'],
  },
  assistant: {
    skills: ['meeting-prep', 'daily-brief'],
    routines: [{ key: 'weekPlan', schedule: { type: 'weekly', days: [1], time: '08:00' } }],
    apps: ['google-calendar', 'gmail', 'calendly'],
  },
  digest: {
    skills: ['status-digest'],
    routines: [{ key: 'fridayDigest', schedule: { type: 'weekly', days: [5], time: '15:00' } }],
    apps: ['todoist', 'asana', 'linear', 'clickup'],
  },
  requests: { skills: ['request-triage'], routines: [], apps: [] },
  watch: {
    skills: ['competitor-watch', 'sourced-brief'],
    routines: [{ key: 'weeklyMarket', schedule: { type: 'weekly', days: [1], time: '09:30' } }],
    apps: ['semrush', 'similarweb'],
  },
  security: { skills: ['security-review'], routines: [], apps: ['github', 'gitlab', 'semgrep'] },
  qa: { skills: ['release-test'], routines: [], apps: ['sentry', 'jam'] },
  prs: {
    skills: ['pr-followup', 'change-review'],
    routines: [{ key: 'prMorning', schedule: { type: 'weekdays', time: '09:00' } }],
    apps: ['github', 'gitlab', 'circleci'],
  },
  home: {
    skills: ['care-log'],
    routines: [{ key: 'weeklyHome', schedule: { type: 'weekly', days: [0], time: '10:00' } }],
    apps: [],
  },
  bookkeeper: {
    skills: ['invoice-check'],
    routines: [{ key: 'monthlyClose', schedule: { type: 'monthly', day: 1, time: '10:00' } }],
    apps: ['xero', 'stripe', 'paypal'],
  },
  hiring: {
    skills: ['candidate-review', 'interview-kit'],
    routines: [],
    apps: ['greenhouse', 'workable', 'google-calendar'],
  },
  callcoach: { skills: ['call-review'], routines: [], apps: ['gong', 'fathom', 'fireflies'] },
  spend: {
    skills: ['spend-audit'],
    routines: [{ key: 'monthlySpend', schedule: { type: 'monthly', day: 1, time: '09:30' } }],
    apps: ['ramp', 'mercury'],
  },
  social: { skills: ['post-ideas', 'voice-edit'], routines: [], apps: ['buffer', 'canva', 'x'] },
  seo: {
    skills: ['site-audit', 'content-brief'],
    routines: [],
    apps: ['semrush', 'webflow', 'wordpress-com'],
  },
  apps: { skills: ['app-building', 'spreadsheet-work'], routines: [], apps: [] },
};

/**
 * Ready-made bots made as managers: their job is the person's other bots (handing out work,
 * reading their conversations, setting bots up), which only a manager may do.
 */
export const MANAGER_STARTERS: readonly StarterId[] = ['chief', 'designer'];

/** Whether a starter brings anything beyond its words. */
export function starterBrings(id: StarterId): boolean {
  const kit = STARTER_KITS[id];
  return kit.skills.length + kit.routines.length + kit.apps.length > 0;
}

/** The skill catalog's groups, in the order they are shown, each with its skills. */
export const STARTER_SKILL_GROUPS = {
  team: ['work-routing', 'team-checkup', 'bot-design', 'skill-writing'],
  research: ['sourced-brief', 'fact-check', 'competitor-watch', 'site-audit'],
  writing: ['voice-edit', 'reply-draft', 'content-brief', 'post-ideas'],
  data: ['spreadsheet-work', 'document-summary', 'data-check', 'app-building'],
  planning: [
    'daily-brief',
    'follow-up-list',
    'meeting-notes',
    'meeting-prep',
    'inbox-triage',
    'status-digest',
    'request-triage',
    'trip-plan',
  ],
  code: ['change-review', 'bug-hunt', 'security-review', 'release-test', 'pr-followup'],
  learning: ['study-plan', 'practice-quiz'],
  customers: ['support-reply', 'account-brief', 'call-review'],
  company: ['invoice-check', 'spend-audit', 'candidate-review', 'interview-kit'],
  everyday: ['getting-to-know', 'life-admin', 'careful-web-task', 'bill-review', 'care-log'],
} as const satisfies Record<string, readonly StarterSkill[]>;
export type StarterSkillGroup = keyof typeof STARTER_SKILL_GROUPS;

/** The ready-made bots' groups, in the order they are shown, each with its bots. */
export const STARTER_GROUPS = {
  team: ['chief', 'designer'],
  everyday: ['general', 'planning', 'web', 'money', 'travel', 'home'],
  work: [
    'apps',
    'research',
    'writing',
    'documents',
    'meetings',
    'checker',
    'inbox',
    'assistant',
    'digest',
    'requests',
  ],
  business: ['analyst', 'support', 'marketing', 'social', 'seo', 'sales', 'callcoach', 'watch'],
  company: ['bookkeeper', 'hiring', 'spend'],
  build: ['code', 'security', 'qa', 'prs', 'learning'],
} as const satisfies Record<string, readonly StarterId[]>;
export type StarterGroup = keyof typeof STARTER_GROUPS;

/** The ready-made bots shown first, large. */
export const FEATURED_STARTERS: readonly StarterId[] = ['chief', 'designer', 'research'];

/** A catalog skill as the server writes it, in its language. */
export interface CatalogSkill {
  name: StarterSkill;
  title: string;
  description: string;
  body: string;
}

/**
 * A skill's name as a person reads it: the catalog's title for a catalog skill, else its name with
 * spaces for dashes, starting with a capital in `locale`.
 */
export function skillTitle(
  name: string,
  catalog: readonly CatalogSkill[] | undefined,
  locale?: string,
): string {
  const known = catalog?.find((k) => k.name === name)?.title;
  if (known) return known;
  const spaced = name.replace(/[-_]+/g, ' ').trim();
  return spaced.charAt(0).toLocaleUpperCase(locale) + spaced.slice(1);
}

/** What the ready-made bots and their skills are made of, as the server writes them. */
export interface StarterCatalog {
  skills: CatalogSkill[];
  routines: { key: StarterRoutineKey; name: string; prompt: string }[];
}
