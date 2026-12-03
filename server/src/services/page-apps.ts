import { randomBytes } from 'node:crypto';
import type { PageApp } from '@leafbot/shared';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import type { Ctx } from '../context';
import { schema } from '../db';

type Row = typeof schema.pageApps.$inferSelect;

const toApp = (r: Row): PageApp => ({
  id: r.id,
  botId: r.botId,
  path: r.path,
  name: r.name,
  icon: r.icon,
  threadId: r.threadId,
  createdAt: r.createdAt.toISOString(),
});

/**
 * An app's id. It goes into `leafbot://app/<id>` links and launcher files, so it keeps to letters,
 * digits, `-` and `_`.
 */
export const pageAppId = () => randomBytes(12).toString('base64url');

/**
 * Pages people saved as apps. Each person keeps their own: saving a page again gives the same app,
 * and nobody sees, renames or removes another person's. Whether the person may still open the
 * page is checked against the bot's folder each time it opens, not here.
 */
export class PageAppService {
  constructor(private ctx: Ctx) {}

  /** A person's apps, newest first. */
  async list(userId: string): Promise<PageApp[]> {
    const rows = await this.ctx.db
      .select()
      .from(schema.pageApps)
      .where(eq(schema.pageApps.userId, userId))
      .orderBy(desc(schema.pageApps.createdAt));
    return rows.map(toApp);
  }

  /** One of a person's apps; null for another person's, or one that is not there. */
  async get(userId: string, id: string): Promise<PageApp | null> {
    const [row] = await this.ctx.db
      .select()
      .from(schema.pageApps)
      .where(and(eq(schema.pageApps.id, id), eq(schema.pageApps.userId, userId)))
      .limit(1);
    return row ? toApp(row) : null;
  }

  /** The app a person made of a page, if they saved it. */
  async find(userId: string, botId: string, path: string): Promise<PageApp | null> {
    const [row] = await this.ctx.db
      .select()
      .from(schema.pageApps)
      .where(
        and(
          eq(schema.pageApps.userId, userId),
          eq(schema.pageApps.botId, botId),
          eq(schema.pageApps.path, path),
        ),
      )
      .limit(1);
    return row ? toApp(row) : null;
  }

  async save(
    userId: string,
    page: { botId: string; path: string; name: string; icon?: string | null; threadId?: string | null },
  ): Promise<PageApp> {
    const existing = await this.find(userId, page.botId, page.path);
    if (existing) return existing;
    const [row] = await this.ctx.db
      .insert(schema.pageApps)
      .values({
        id: pageAppId(),
        userId,
        botId: page.botId,
        path: page.path,
        name: page.name,
        icon: page.icon ?? null,
        threadId: page.threadId ?? null,
      })
      .onConflictDoNothing()
      .returning();
    // Saved twice at once: the first one stands.
    if (!row) return (await this.find(userId, page.botId, page.path))!;
    this.changed(userId);
    return toApp(row);
  }

  async rename(userId: string, id: string, name: string): Promise<PageApp | null> {
    const [row] = await this.ctx.db
      .update(schema.pageApps)
      .set({ name })
      .where(and(eq(schema.pageApps.id, id), eq(schema.pageApps.userId, userId)))
      .returning();
    if (row) this.changed(userId);
    return row ? toApp(row) : null;
  }

  /** Gives an app the icon its bot drew, checked already (`appIcon`). */
  async setIcon(userId: string, id: string, icon: string): Promise<PageApp | null> {
    const [row] = await this.ctx.db
      .update(schema.pageApps)
      .set({ icon })
      .where(and(eq(schema.pageApps.id, id), eq(schema.pageApps.userId, userId)))
      .returning();
    if (row) this.changed(userId);
    return row ? toApp(row) : null;
  }

  async remove(userId: string, id: string): Promise<boolean> {
    const rows = await this.ctx.db
      .delete(schema.pageApps)
      .where(and(eq(schema.pageApps.id, id), eq(schema.pageApps.userId, userId)))
      .returning({ id: schema.pageApps.id });
    if (rows.length) this.changed(userId);
    return rows.length > 0;
  }

  /**
   * The pages of a bot that keep data for a person (`useStored`, `state.set`), latest change
   * first, for the bot to read what the person did in them.
   */
  async storedPages(
    userId: string,
    botId: string,
  ): Promise<{ path: string; keys: number; bytes: number; updatedAt: Date }[]> {
    const updated = sql<Date>`max(${schema.pageState.updatedAt})`;
    const rows = await this.ctx.db
      .select({
        path: schema.pageState.path,
        keys: sql<number>`count(*)`,
        bytes: sql<number>`coalesce(sum(${schema.pageState.size}), 0)`,
        updatedAt: updated,
      })
      .from(schema.pageState)
      .where(and(eq(schema.pageState.userId, userId), eq(schema.pageState.botId, botId)))
      .groupBy(schema.pageState.path)
      .orderBy(desc(updated));
    return rows.map((r) => ({
      path: r.path,
      keys: Number(r.keys),
      bytes: Number(r.bytes),
      updatedAt: new Date(r.updatedAt),
    }));
  }

  /** What one page keeps for a person, key by key. */
  async stored(
    userId: string,
    botId: string,
    path: string,
  ): Promise<{ key: string; value: unknown; size: number; updatedAt: Date }[]> {
    return this.ctx.db
      .select({
        key: schema.pageState.key,
        value: schema.pageState.value,
        size: schema.pageState.size,
        updatedAt: schema.pageState.updatedAt,
      })
      .from(schema.pageState)
      .where(
        and(
          eq(schema.pageState.userId, userId),
          eq(schema.pageState.botId, botId),
          eq(schema.pageState.path, path),
        ),
      )
      .orderBy(asc(schema.pageState.key));
  }

  /**
   * Tells the person's open windows: a bot may save a page among their apps while they look at
   * the list, and they may save, rename or remove one on another device.
   */
  private changed(userId: string) {
    this.ctx.bus.refresh({ scope: 'pageApps', userId });
  }
}
