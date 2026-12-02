import { Avatar, createTranslator, LOCALES, MANAGER_STARTERS, STARTER_IDS } from '@leafbot/shared';
import { describe, expect, it } from 'vitest';
import { en } from '@/i18n/en';
import { tr } from '@/i18n/tr';
import { starterBot, suggestedStarters } from './profile';

describe('starter bots', () => {
  it('offers the general bot first, then the chosen kinds of work in a fixed order', () => {
    expect(suggestedStarters([])).toEqual(['general']);
    expect(suggestedStarters(['code', 'research'])).toEqual(['general', 'research', 'code']);
  });

  it('has a name, description and instructions in every language', () => {
    for (const locale of LOCALES) {
      const t = createTranslator({ tr, en }, locale);
      for (const id of STARTER_IDS) {
        const bot = starterBot(id, t);
        for (const text of [bot.name, bot.description, bot.instructions]) {
          expect(text).not.toMatch(/^starter\./);
          expect(text.length).toBeGreaterThan(1);
        }
        expect(Avatar.parse(bot.avatar)).toBe(bot.avatar);
        expect(bot.avatar).toMatch(/^object:/);
        expect(bot.color).toMatch(/^#[0-9a-f]{6}$/);
        expect(bot.starter).toBe(id);
      }
    }
  });

  it('names each ready-made bot apart, old names included, so an added one is found again', () => {
    for (const locale of ['tr', 'en'] as const) {
      const t = createTranslator({ tr, en }, locale);
      const names = STARTER_IDS.map((id) => starterBot(id, t).name.toLocaleLowerCase());
      expect(new Set(names).size, locale).toBe(names.length);
      for (const id of STARTER_IDS) {
        const key = `starter.${id}.formerName`;
        const former = t(key as Parameters<typeof t>[0]);
        const own = starterBot(id, t).name;
        if (former !== key && former !== own)
          expect(names, `${locale} ${id}`).not.toContain(former.toLocaleLowerCase());
      }
    }
  });

  it('makes only the bots whose job is the other bots managers', () => {
    const t = createTranslator({ tr, en }, 'en');
    for (const id of STARTER_IDS) expect(starterBot(id, t).isManager).toBe(MANAGER_STARTERS.includes(id));
  });
});
