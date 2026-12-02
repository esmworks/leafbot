import {
  BRAND_COLOR,
  catalogEntry,
  PROFILE_HELP,
  STARTER_IDS,
  STARTER_KITS,
  type ObjectAvatar,
  type ProfileHelp,
  type StarterId,
} from '@leafbot/shared';
import type { T } from '@/i18n';

/** Roles offered for "What do you do?"; the chosen labels become the occupation text. */
export const ROLES = [
  'owner',
  'freelance',
  'office',
  'engineering',
  'design',
  'sales',
  'manager',
  'teacher',
  'student',
] as const;
export type Role = (typeof ROLES)[number];

export type { StarterId };

const LOOK: Record<StarterId, { object: ObjectAvatar; color: string }> = {
  general: { object: 'circle', color: BRAND_COLOR },
  research: { object: 'diamond', color: '#0891b2' },
  writing: { object: 'leaf', color: '#4f6bed' },
  documents: { object: 'square', color: '#0d9488' },
  web: { object: 'cloud', color: '#7c5cff' },
  planning: { object: 'pill', color: '#f97316' },
  code: { object: 'hexagon', color: '#64748b' },
  learning: { object: 'star', color: '#d4a017' },
  analyst: { object: 'triangle', color: '#2563eb' },
  checker: { object: 'drop', color: '#059669' },
  meetings: { object: 'chat', color: '#db2777' },
  support: { object: 'heart', color: '#e11d48' },
  marketing: { object: 'lightbulb', color: '#ca8a04' },
  sales: { object: 'controller', color: '#9333ea' },
  money: { object: 'sprout', color: '#16a34a' },
  travel: { object: 'mug', color: '#ea580c' },
};

/** Every starter: the general bot first, then one per kind of work, then the bots for one kind of job. */
export const STARTERS: readonly StarterId[] = STARTER_IDS;

/** The starters a new bot may begin from: those not already among the person's bots by name. */
export function availableStarters(t: T, names: readonly string[]): StarterId[] {
  const taken = new Set(names.map((n) => n.trim().toLocaleLowerCase()));
  return STARTERS.filter((id) => !taken.has(starterBot(id, t).name.trim().toLocaleLowerCase()));
}

/** The general bot first, then one bot per chosen kind of work, in the order they are offered. */
export function suggestedStarters(helpWith: readonly ProfileHelp[]): StarterId[] {
  return ['general', ...PROFILE_HELP.filter((h) => helpWith.includes(h))];
}

export interface StarterBot {
  /** Which starter it is, so the server adds what it brings when the bot is made from it. */
  starter: StarterId;
  name: string;
  description: string;
  instructions: string;
  avatar: string;
  color: string;
}

/** The bot to create for a starter, written in the current language. */
export function starterBot(id: StarterId, t: T): StarterBot {
  return {
    starter: id,
    name: t(`starter.${id}.name`),
    description: t(`starter.${id}.description`),
    instructions: t(`starter.${id}.instructions`),
    avatar: `object:${LOOK[id].object}`,
    color: LOOK[id].color,
  };
}

/**
 * What a starter brings besides its words, as short parts to show: its skills and its routines
 * (made switched off), and, apart, the names of the apps it works best with.
 */
export function starterKitParts(id: StarterId, t: T): { parts: string[]; apps: string[] } {
  const kit = STARTER_KITS[id];
  const parts: string[] = [];
  if (kit.skills.length) parts.push(t('discover.kitSkills', { count: kit.skills.length }));
  if (kit.routines.length) parts.push(t('discover.kitRoutines', { count: kit.routines.length }));
  const apps = kit.apps.flatMap((a) => catalogEntry(a)?.name ?? []);
  return { parts, apps };
}
