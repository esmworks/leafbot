import {
  catalogEntry,
  RoutineCreate,
  SkillCreate,
  skillWarnings,
  STARTER_GROUPS,
  STARTER_IDS,
  STARTER_KITS,
  STARTER_ROUTINES,
  STARTER_SKILL_GROUPS,
  STARTER_SKILLS,
} from '@leafbot/shared';
import { describe, expect, it } from 'vitest';
import { isServerKey, translator } from '../i18n';

/** What a ready-made bot brings must be whole in both languages, or the bot is made without it. */
describe('starter kits', () => {
  it('names only skills the server has words for, each a valid skill in Turkish and English', () => {
    for (const id of STARTER_IDS) {
      for (const name of STARTER_KITS[id].skills) expect(STARTER_SKILLS).toContain(name);
    }
    for (const name of STARTER_SKILLS) {
      expect(isServerKey(`kit.skill.${name}.description`)).toBe(true);
      expect(isServerKey(`kit.skill.${name}.body`)).toBe(true);
      expect(isServerKey(`kit.skill.${name}.title`)).toBe(true);
      for (const locale of ['tr', 'en'] as const) {
        const t = translator(locale);
        const skill = SkillCreate.parse({
          name,
          description: t(`kit.skill.${name}.description`),
          body: t(`kit.skill.${name}.body`),
        });
        expect(skill.body).toMatch(/^# /);
        // A shipped skill must not look like one to be wary of in the skill list.
        expect(skillWarnings(skill.body)).toEqual([]);
      }
    }
  });

  it('makes routines that are valid and switched off, in Turkish and English', () => {
    for (const key of STARTER_ROUTINES) {
      expect(isServerKey(`kit.routine.${key}.name`)).toBe(true);
      expect(isServerKey(`kit.routine.${key}.prompt`)).toBe(true);
    }
    for (const id of STARTER_IDS) {
      for (const r of STARTER_KITS[id].routines) {
        for (const locale of ['tr', 'en'] as const) {
          const t = translator(locale);
          const routine = RoutineCreate.parse({
            botId: 'bot',
            name: t(`kit.routine.${r.key}.name`),
            prompt: t(`kit.routine.${r.key}.prompt`),
            schedule: r.schedule,
            enabled: false,
          });
          expect(routine.enabled).toBe(false);
        }
      }
    }
  });

  it('puts every catalog skill in exactly one group, and every starter in one group', () => {
    const grouped = Object.values(STARTER_SKILL_GROUPS).flat();
    expect([...grouped].sort()).toEqual([...STARTER_SKILLS].sort());
    const bots = Object.values(STARTER_GROUPS).flat();
    expect([...bots].sort()).toEqual([...STARTER_IDS].sort());
  });

  it('offers only apps the catalog has, each once', () => {
    for (const id of STARTER_IDS) {
      const { apps } = STARTER_KITS[id];
      expect(new Set(apps).size).toBe(apps.length);
      for (const app of apps) expect(catalogEntry(app), `${id}: ${app}`).toBeDefined();
    }
  });
});
