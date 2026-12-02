import type { BotSummary } from '@leafbot/shared';
import { and, eq, gt, isNull, lte, or } from 'drizzle-orm';
import type { Ctx } from '../context';
import { schema } from '../db';

/**
 * Bots each person has muted, the same on all their devices: the computer stops showing their
 * notifications and the server stops sending them to the person's phones. A mute that keeps the
 * cards (`keepCards`) mutes only the bot's replies.
 */
export class MuteService {
  constructor(private readonly ctx: Ctx) {}

  /**
   * The summaries with the person's own mute on each, a mute that keeps the cards as `quiet`; a
   * mute whose time has passed is none.
   */
  async attach(userId: string, summaries: BotSummary[], now = new Date()): Promise<BotSummary[]> {
    const rows = await this.ctx.db
      .select({
        botId: schema.botMutes.botId,
        until: schema.botMutes.until,
        keepCards: schema.botMutes.keepCards,
      })
      .from(schema.botMutes)
      .where(
        and(
          eq(schema.botMutes.userId, userId),
          or(isNull(schema.botMutes.until), gt(schema.botMutes.until, now)),
        ),
      );
    const of = (keepCards: boolean) =>
      new Map(
        rows.filter((r) => r.keepCards === keepCards).map((r) => [r.botId, r.until?.toISOString() ?? null]),
      );
    const mutes = of(false);
    const quiet = of(true);
    return summaries.map((s) => ({
      ...s,
      mute: mutes.has(s.botId) ? { until: mutes.get(s.botId)! } : null,
      quiet: quiet.has(s.botId) ? { until: quiet.get(s.botId)! } : null,
    }));
  }

  /**
   * Mutes the bot for the person until then, or until turned on again (null); with `keepCards`
   * only its replies, in place of a whole mute it had, and the other way round.
   */
  async mute(userId: string, botId: string, until: Date | null, keepCards = false): Promise<void> {
    const now = new Date();
    // Mutes that ran out are dropped as the person sets a new one.
    await this.ctx.db
      .delete(schema.botMutes)
      .where(and(eq(schema.botMutes.userId, userId), lte(schema.botMutes.until, now)));
    await this.ctx.db
      .insert(schema.botMutes)
      .values({ userId, botId, until, keepCards, updatedAt: now })
      .onConflictDoUpdate({
        target: [schema.botMutes.userId, schema.botMutes.botId],
        set: { until, keepCards, updatedAt: now },
      });
  }

  async unmute(userId: string, botId: string): Promise<void> {
    await this.ctx.db
      .delete(schema.botMutes)
      .where(and(eq(schema.botMutes.userId, userId), eq(schema.botMutes.botId, botId)));
  }
}
