import type { RetentionPreview } from '@leafbot/shared';
import { and, eq, inArray, isNull, lt, ne, sql } from 'drizzle-orm';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Ctx } from '../context';
import { schema } from '../db';
import type { Services } from '.';

const DAY_MS = 86_400_000;
const LAST_RUN_KEY = 'retention:last-run';

/**
 * Deletes conversations nobody has written in for the admin's chosen number of days, once a day,
 * with their messages and their own files (attachments, what the bot made there, staged uploads).
 * Pinned conversations stay, and so does one with work still under way. Notes, bots, routines and
 * the audit log are not touched: the audit log holds no message text, and a run writes one line
 * of its own into it saying how many conversations went.
 */
export class RetentionService {
  constructor(
    private readonly ctx: Ctx,
    private readonly services: Services,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  /** The conversations a period would delete now. */
  private async stale(days: number): Promise<{ id: string; botId: string }[]> {
    const cutoff = new Date(this.clock().getTime() - days * DAY_MS);
    const t = schema.threads;
    return this.ctx.db
      .select({ id: t.id, botId: t.botId })
      .from(t)
      .where(
        and(
          lt(t.updatedAt, cutoff),
          isNull(t.pinnedAt),
          ne(t.kind, 'rehearsal'),
          sql`not exists (select 1 from ${schema.turns} where ${schema.turns.threadId} = ${t.id} and ${schema.turns.status} in ('queued', 'running'))`,
        ),
      );
  }

  /** What a period would delete, for the admin to see before turning it on. */
  async preview(days: number): Promise<RetentionPreview> {
    if (days <= 0) return { threads: 0, messages: 0 };
    const threads = await this.stale(days);
    if (!threads.length) return { threads: 0, messages: 0 };
    const [row] = await this.ctx.db
      .select({ n: sql<number>`count(*)::int` })
      .from(schema.messages)
      .where(
        inArray(
          schema.messages.threadId,
          threads.map((th) => th.id),
        ),
      );
    return { threads: threads.length, messages: row?.n ?? 0 };
  }

  /** Deletes a conversation with its turns, its folder and its staged uploads. */
  async deleteThread(id: string, botId: string): Promise<void> {
    await this.services.turns.interrupt(id);
    // Work it gave other bots would answer into a conversation that is gone.
    await this.services.jobs.stopFrom(id);
    await this.services.threads.remove(id);
    const data = this.ctx.config.dataDir;
    await rm(join(data, 'workspaces', 'bots', botId, 'threads', id), { recursive: true, force: true }).catch(
      () => {},
    );
    await rm(join(data, 'uploads', id), { recursive: true, force: true }).catch(() => {});
    await rm(join(data, 'upload-ids', id), { recursive: true, force: true }).catch(() => {});
  }

  /** Deletes what the setting says is too old; returns how many conversations went. */
  async run(): Promise<number> {
    const { retentionDays } = await this.services.settings.all();
    if (!retentionDays) return 0;
    let gone = 0;
    for (const th of await this.stale(retentionDays)) {
      // Only what went counts: one that could not be deleted is tried again on the next run.
      const ok = await this.deleteThread(th.id, th.botId).then(
        () => true,
        (err: unknown) => {
          console.warn(`Retention could not delete a conversation: ${String(err)}`);
          return false;
        },
      );
      if (ok) gone++;
    }
    if (gone)
      await this.services.audit.record(null, 'thread.deleted', 'retention', {
        fields: ['retention', `${gone}`],
      });
    return gone;
  }

  /** Once a day at most; called from the server's hourly sweep. */
  async runDue(): Promise<void> {
    const now = this.clock().getTime();
    const [row] = await this.ctx.db.select().from(schema.kv).where(eq(schema.kv.key, LAST_RUN_KEY));
    if (row && now - Number(row.value) < DAY_MS - 60_000) return;
    // Only a day on which the setting is on counts: turning it on starts its first run at the next sweep.
    if (!(await this.services.settings.all()).retentionDays) return;
    await this.run();
    await this.ctx.db
      .insert(schema.kv)
      .values({ key: LAST_RUN_KEY, value: now })
      .onConflictDoUpdate({ target: schema.kv.key, set: { value: now } });
  }
}
