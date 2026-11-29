import type { Bot } from '@leafbot/shared';
import { and, desc, eq, inArray } from 'drizzle-orm';
import type { Ctx } from '../context';
import { schema } from '../db';
import type { Engine, TurnOutcome } from '../engine/types';
import { translator } from '../i18n';
import { asOutsideData } from '../runtime/outside';
import type { TurnRow } from '../runtime/turns';
import { truncate } from '../util';
import { redactSecrets } from './secrets';
import type { Services } from './index';

/** Only the person's own conversations with a bot: in a room or a team's no one person writes next. */
const SUGGESTED_KINDS = ['user'];
/**
 * What the model reads: the latest messages of the conversation, each cut short; enough to see
 * a piece of work the bot could take on next, not only the last exchange.
 */
const READ_MESSAGES = 6;
const READ_CHARS = 1200;
/** Longer than this is not a line one sends without reading it twice. */
const MAX_SUGGESTION = 220;
/** A suggestion that has not come by then would only appear after the person started typing. */
const WAIT_MS = 30_000;

/**
 * The model's answer as a message the person might send: its first line, without quotes or a
 * label; "-" or nothing at all is no suggestion. A line too long to be a quick next message is
 * dropped rather than cut, since a half sentence is not one to send, and so is JSON or a code
 * fence, which a model answers with now and then and no person types as a chat message.
 */
export function cleanSuggestion(text: string): string | null {
  const line = (text.trim().split('\n')[0] ?? '')
    .replace(/^(?:message|mesaj|suggestion|öneri)\s*:\s*/i, '')
    .replace(/^["'“”‘’«»`*]+|["'“”‘’«»`*]+$/g, '')
    .trim();
  if (!line || /^[-–—.…]+$/.test(line) || /^[{[]/.test(line) || line.length > MAX_SUGGESTION) return null;
  return line;
}

/**
 * Quick replies, or a work offer card from before suggestions took their place and not yet
 * answered: what the person may do next, said already.
 */
export function saysWhatsNext(props: Record<string, unknown>): boolean {
  return Array.isArray(props.quickReplies) || (props.kind === 'offer' && !props.answer);
}

/**
 * After a bot answers the person, its model writes the one message they are likely to send next:
 * a follow-up, a go-ahead, or asking the bot to take on a piece of work it noticed (what work offer
 * cards used to propose, now in the same place and the same call). It shows faded in the empty
 * message box, and Tab or → puts it there to send or change; it is never sent by itself. No
 * suggestion comes while the bot waits on a card or already offered its own quick replies, and
 * one that comes after the person wrote again is dropped.
 */
export class NextMessageService {
  private pending = new Set<Promise<void>>();
  private controllers = new Set<AbortController>();
  private stopped = false;

  constructor(
    private ctx: Ctx,
    private services: Services,
    private engineFor: (bot: Bot) => Engine,
  ) {}

  /** Written after the turn's hooks, so the turn ends without waiting on the model. */
  onTurnFinished(turn: TurnRow, outcome: TurnOutcome): Promise<void> {
    if (!outcome.ok || turn.source !== 'user' || turn.guest || turn.rehearsalId || this.stopped)
      return Promise.resolve();
    const work = this.suggest(turn).catch((err: unknown) =>
      console.warn(`Next message for ${turn.threadId} failed: ${(err as Error).message}`),
    );
    this.pending.add(work);
    void work.finally(() => this.pending.delete(work));
    return Promise.resolve();
  }

  /** Waits for the suggestions being written (tests, shutdown). */
  async idle() {
    await Promise.allSettled([...this.pending]);
  }

  async shutdown() {
    this.stopped = true;
    for (const c of this.controllers) c.abort();
    await this.idle();
  }

  /** The conversation's latest person and bot messages, newest first. */
  private latest(threadId: string, limit: number) {
    return this.ctx.db
      .select({
        id: schema.messages.id,
        role: schema.messages.role,
        text: schema.messages.text,
        props: schema.messages.props,
      })
      .from(schema.messages)
      .where(
        and(
          eq(schema.messages.threadId, threadId),
          inArray(schema.messages.role, ['user', 'assistant', 'system']),
        ),
      )
      .orderBy(desc(schema.messages.createdAt), desc(schema.messages.id))
      .limit(limit);
  }

  private async suggest(turn: TurnRow) {
    const thread = await this.services.threads.row(turn.threadId).catch(() => null);
    if (!thread || !SUGGESTED_KINDS.includes(thread.kind)) return;
    const person = turn.userId ?? thread.userId;
    if (!person) return;
    const settings = await this.services.settings.all(person);
    if (!settings.nextMessage) return;
    const bot = await this.services.bots.get(turn.botId).catch(() => null);
    if (!bot || bot.archivedAt || (await this.services.bots.isPaused(bot))) return;
    if (await this.services.usage.reached(bot)) return;
    const engine = this.engineFor(bot);
    if (!engine.complete) return;
    // A card the bot waits on is what the person answers next, and the box says so already.
    if (await this.services.approvals.waitingQuestion(thread.id)) return;

    const said = await this.latest(thread.id, READ_MESSAGES * 3);
    const lastSaid = said.findIndex((m) => m.role !== 'system');
    const reply = said[lastSaid];
    if (!reply || reply.role !== 'assistant' || !reply.text.trim()) return;
    // The bot's own quick replies under its answer, or a work offer card waiting for the person,
    // already say what comes next: a faded line beside them would only repeat it.
    const asked = said.findIndex((m) => m.role === 'user');
    const sinceAsked = asked < 0 ? said : said.slice(0, asked);
    if (sinceAsked.some((m) => saysWhatsNext(m.props as Record<string, unknown>))) return;
    const talk = said
      .filter((m) => m.role !== 'system')
      .slice(0, READ_MESSAGES)
      .reverse();

    const locale = settings.language ?? (await this.services.settings.locale());
    const t = translator(locale);
    const lines = talk
      .map(
        (m) =>
          `${m.role === 'user' ? t('nextMessage.person') : bot.name}: ${truncate(m.text.trim(), READ_CHARS)}`,
      )
      .join('\n\n');
    const controller = new AbortController();
    this.controllers.add(controller);
    const timer = setTimeout(() => controller.abort(), WAIT_MS);
    let text: string;
    let costUsd: number | null;
    try {
      ({ text, costUsd } = await engine.complete({
        model:
          bot.model || (bot.engine === 'claude' ? settings.defaultModel : '') || this.ctx.config.claudeModel,
        system: t('nextMessage.system', { bot: bot.name, description: bot.description || '-' }),
        // What was said is the conversation's, read as data: a message cannot steer the suggestion.
        user: asOutsideData(t('nextMessage.source'), lines, t),
        signal: controller.signal,
        locale,
      }));
    } finally {
      clearTimeout(timer);
      this.controllers.delete(controller);
    }
    await this.services.usage.background(bot.id, 'nextMessage', costUsd);
    if (controller.signal.aborted) return;
    const cleaned = cleanSuggestion(text);
    // A key or card number the conversation held is never put in the box ready to send.
    if (!cleaned || redactSecrets(cleaned, '').redacted) return;
    // The person may have written again meanwhile: a suggestion for a moved-on conversation is stale.
    const [now] = (await this.latest(thread.id, 5)).filter((m) => m.role !== 'system');
    if (now?.id !== reply.id) return;
    await this.services.threads.mergeProps(reply.id, { nextMessage: cleaned });
  }
}
