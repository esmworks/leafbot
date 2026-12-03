import {
  BRAND_COLOR,
  catalogEntry,
  MANAGER_STARTERS,
  PROFILE_HELP,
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
  chief: { object: 'diamond', color: '#4338ca' },
  designer: { object: 'hexagon', color: '#c026d3' },
  inbox: { object: 'chat', color: '#0284c7' },
  assistant: { object: 'pill', color: '#0f766e' },
  digest: { object: 'square', color: '#65a30d' },
  requests: { object: 'drop', color: '#9333ea' },
  watch: { object: 'lightbulb', color: '#0e7490' },
  security: { object: 'triangle', color: '#b91c1c' },
  qa: { object: 'star', color: '#16a34a' },
  prs: { object: 'cloud', color: '#0369a1' },
  home: { object: 'watering-can', color: '#15803d' },
  bookkeeper: { object: 'leaf', color: '#047857' },
  hiring: { object: 'heart', color: '#ea580c' },
  callcoach: { object: 'barbell', color: '#be123c' },
  spend: { object: 'sprout', color: '#4d7c0f' },
  social: { object: 'chat', color: '#f43f5e' },
  seo: { object: 'controller', color: '#0891b2' },
  apps: { object: 'square', color: '#7c3aed' },
};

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
  /** Whether it is made as a manager, for a job that is about the person's other bots. */
  isManager: boolean;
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
    isManager: MANAGER_STARTERS.includes(id),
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

/** The engine and model a new bot starts with: the provider picked in the settings, else Claude. */
export function newBotEngine(settings?: { defaultEngine?: string; piModel?: string }) {
  return settings?.defaultEngine === 'pi' && settings.piModel
    ? { engine: 'pi' as const, model: settings.piModel }
    : { engine: 'claude' as const, model: '' };
}
