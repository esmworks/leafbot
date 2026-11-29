import type { BotSummary } from '@leafbot/shared';
import { eq, isNotNull, isNull, lt, or } from 'drizzle-orm';
import type { Ctx } from '../context';
import { schema } from '../db';

/** A bot read up to one of its replies, or set back to unread (`at` null). */
export interface ReadMark {
  botId: string;
  at: Date | null;
}

/**
 * How far each person has read each bot, kept on the server so every device and every page that
 * reaches this server shows the same unread bots.
 */
export class ReadService {
  constructor(private readonly ctx: Ctx) {}

  /**
   * The summaries with the person's own mark on each. Someone with no marks yet has the bots as
   * they stand now taken as read, as a device's first list always was: the dots start from what
   * arrives next rather than from the whole history.
   */
  async attach(userId: string, summaries: BotSummary[]): Promise<BotSummary[]> {
    let rows = await this.ctx.db
      .select({ botId: schema.botReads.botId, readAt: schema.botReads.readAt })
      .from(schema.botReads)
      .where(eq(schema.botReads.userId, userId));
    if (!rows.length && summaries.length) {
      await this.ctx.db
        .insert(schema.botReads)
        .values(
          summaries.map((s) => ({
            userId,
            botId: s.botId,
            readAt: s.repliedAt ? new Date(s.repliedAt) : null,
          })),
        )
        .onConflictDoNothing();
      rows = await this.ctx.db
        .select({ botId: schema.botReads.botId, readAt: schema.botReads.readAt })
        .from(schema.botReads)
        .where(eq(schema.botReads.userId, userId));
    }
    const marks = new Map(rows.map((r) => [r.botId, r.readAt?.toISOString() ?? null]));
    return summaries.map((s) => ({ ...s, readAt: marks.get(s.botId) ?? null }));
  }

  /**
   * Records marks for the person. A read mark only moves forward, so a device that saw an older
   * reply does not undo a later read elsewhere; setting a bot back to unread always holds. Returns
   * the bots whose mark changed.
   */
  async mark(userId: string, marks: readonly ReadMark[]): Promise<string[]> {
    const changed: string[] = [];
    for (const m of marks) {
      const now = new Date();
      const rows =
        m.at === null
          ? await this.ctx.db
              .insert(schema.botReads)
              .values({ userId, botId: m.botId, readAt: null, updatedAt: now })
              .onConflictDoUpdate({
                target: [schema.botReads.userId, schema.botReads.botId],
                set: { readAt: null, updatedAt: now },
                where: isNotNull(schema.botReads.readAt),
              })
              .returning({ botId: schema.botReads.botId })
          : await this.ctx.db
              .insert(schema.botReads)
              .values({ userId, botId: m.botId, readAt: m.at, updatedAt: now })
              .onConflictDoUpdate({
                target: [schema.botReads.userId, schema.botReads.botId],
                set: { readAt: m.at, updatedAt: now },
                where: or(isNull(schema.botReads.readAt), lt(schema.botReads.readAt, m.at)),
              })
              .returning({ botId: schema.botReads.botId });
      if (rows.length) changed.push(m.botId);
    }
    return changed;
  }
}
