import { type Bot, type Locale } from '@leafbot/shared';
import type { Ctx } from '../context';
import type { Engine } from '../engine/types';
import { translator } from '../i18n';
import { HttpError } from '../util';
import {
  draftPrompt,
  parseDraft,
  MAX_NOTES,
  MAX_SOURCES,
  MAX_SOURCE_CHARS,
  type BotAbilities,
  type SkillDraft,
} from './teach-sources';
import type { Services } from './index';

/** A draft that has not come by then is left; reading a long procedure takes a while. */
const WAIT_MS = 180_000;

export { MAX_NOTES, MAX_SOURCES, MAX_SOURCE_CHARS };

/**
 * Drafts a skill from a written procedure, a recording's narration and the person's notes, with
 * one call to the bot's own model, and checks it against what the bot can use: its own tools and
 * its connections. The person reviews the draft before it is kept as a skill.
 */
export class TeachDraftService {
  constructor(
    private ctx: Ctx,
    private services: Services,
    private engineFor: (bot: Bot) => Engine,
  ) {}

  /** What the bot can do, by name only. */
  async abilities(bot: Bot, userId: string): Promise<BotAbilities> {
    const t = translator('en');
    const builtin = [
      t('teach.ability.files'),
      ...(bot.internet ? [t('teach.ability.web')] : []),
      ...(bot.memory ? [t('teach.ability.memory')] : []),
      ...(bot.personComputer ? [t('teach.ability.computer')] : []),
    ];
    return { builtin, connections: await this.services.connections.abilitiesOf(bot.id, userId) };
  }

  async draft(
    bot: Bot,
    userId: string,
    input: { sources: { name: string; text: string }[]; notes: string },
    language: Locale,
  ): Promise<SkillDraft> {
    const engine = this.engineFor(bot);
    if (!engine.complete) throw new HttpError(409, 'error.teachDraftNoModel');
    if (await this.services.usage.reached(bot)) throw new HttpError(409, 'error.teachDraftLimit');
    const t = translator(language);
    const { system, user } = draftPrompt(
      { ...input, abilities: await this.abilities(bot, userId), language },
      t as unknown as (key: string, params?: Record<string, string | number>) => string,
    );
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), WAIT_MS);
    try {
      const { text, costUsd } = await engine.complete({
        model:
          bot.model ||
          (bot.engine === 'claude' ? (await this.services.settings.all()).defaultModel : '') ||
          this.ctx.config.claudeModel,
        system,
        user,
        signal: controller.signal,
        locale: language,
      });
      await this.services.usage.background(bot.id, 'teachDraft', costUsd);
      const parsed = parseDraft(text);
      if (!parsed) throw new HttpError(502, 'error.teachDraftFailed');
      return parsed;
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw new HttpError(502, 'error.teachDraftFailed');
    } finally {
      clearTimeout(timer);
    }
  }
}
