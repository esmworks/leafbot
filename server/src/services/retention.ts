import type { RetentionPreview } from '@leafbot/shared';
import { and, asc, eq, isNull, lt, notInArray, sql } from 'drizzle-orm';
import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Ctx } from '../context';
import { schema } from '../db';
import type { Services } from '.';

const DAY_MS = 86_400_000;
const LAST_RUN_KEY = 'retention:last-run';
/** At most this many conversations go in one run; the next sweep goes on with the rest. */
const PER_RUN = 500;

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

  /**
   * Which conversations a period would delete now (`only`: whether that one still would). Kept:
   * pinned ones, rehearsals, a routine's or a ticket's working conversation (the routine or ticket
   * still points at it, and a routine's quiet runs do not count as new words), one with work
   * under way or a card waiting for an answer, and one bound to a Slack, Teams or Discord thread:
   * the thread there goes on, and with its conversation gone the bot would lose what was said and
   * answer there again only when mentioned.
   */
  private stale(days: number, only?: string) {
    const cutoff = new Date(this.clock().getTime() - days * DAY_MS);
    const t = schema.threads;
    return and(
      only ? eq(t.id, only) : undefined,
      lt(t.updatedAt, cutoff),
      isNull(t.pinnedAt),
      notInArray(t.kind, ['rehearsal', 'routine', 'ticket']),
      sql`not exists (select 1 from ${schema.turns} where ${schema.turns.threadId} = ${t.id} and ${schema.turns.status} in ('queued', 'running'))`,
      sql`not exists (select 1 from ${schema.approvals} where ${schema.approvals.threadId} = ${t.id} and ${schema.approvals.status} = 'pending')`,
      sql`not exists (select 1 from ${schema.slackThreads} where ${schema.slackThreads.threadId} = ${t.id})`,
      sql`not exists (select 1 from ${schema.teamsThreads} where ${schema.teamsThreads.threadId} = ${t.id})`,
      sql`not exists (select 1 from ${schema.discordThreads} where ${schema.discordThreads.threadId} = ${t.id})`,
    );
  }

  /** What a period would delete, for the admin to see before turning it on. */
  async preview(days: number): Promise<RetentionPreview> {
    if (days <= 0) return { threads: 0, messages: 0 };
    const [th] = await this.ctx.db
      .select({ n: sql<number>`count(*)::int` })
      .from(schema.threads)
      .where(this.stale(days));
    if (!th?.n) return { threads: 0, messages: 0 };
    const [row] = await this.ctx.db
      .select({ n: sql<number>`count(*)::int` })
      .from(schema.messages)
      .innerJoin(schema.threads, eq(schema.threads.id, schema.messages.threadId))
      .where(this.stale(days));
    return { threads: th.n, messages: row?.n ?? 0 };
  }

  /** Deletes a conversation with its turns, its folder and its staged uploads. */
  async deleteThread(id: string, botId: string): Promise<void> {
    await this.services.turns.interrupt(id);
    // Work it gave other bots would answer into a conversation that is gone.
    await this.services.jobs.stopFrom(id);
    await this.services.threads.remove(id);
    const data = this.ctx.config.dataDir;
    // Each bot that spoke keeps its own folder for the conversation (a room has several).
    const bots = join(data, 'workspaces', 'bots');
    const owners = new Set([botId, ...(await readdir(bots).catch(() => [] as string[]))]);
    for (const b of owners) {
      await rm(join(bots, b, 'threads', id), { recursive: true, force: true }).catch(() => {});
    }
    await rm(join(data, 'uploads', id), { recursive: true, force: true }).catch(() => {});
    await rm(join(data, 'upload-ids', id), { recursive: true, force: true }).catch(() => {});
  }

  /** Deletes what the setting says is too old; returns how many conversations went. */
  async run(): Promise<number> {
    const { retentionDays } = await this.services.settings.all();
    if (!retentionDays) return 0;
    let gone = 0;
    const list = await this.ctx.db
      .select({ id: schema.threads.id, botId: schema.threads.botId })
      .from(schema.threads)
      .where(this.stale(retentionDays))
      .orderBy(asc(schema.threads.updatedAt))
      .limit(PER_RUN);
    for (const th of list) {
      // Asked again just before: someone may have written there since the list was made.
      const [still] = await this.ctx.db
        .select({ id: schema.threads.id })
        .from(schema.threads)
        .where(this.stale(retentionDays, th.id));
      if (!still) continue;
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
    // A full batch leaves more behind: the next hourly sweep goes on, and only then is the day done.
    if ((await this.run()) >= PER_RUN) return;
    await this.ctx.db
      .insert(schema.kv)
      .values({ key: LAST_RUN_KEY, value: now })
      .onConflictDoUpdate({ target: schema.kv.key, set: { value: now } });
  }
}
