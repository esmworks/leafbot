import {
  PlanWindow,
  planProviderOf,
  planWindowKey,
  type Bot,
  wallClock,
  zonedTime,
  type TodayReport,
  type UsageRange,
  type UsageReport,
} from '@leafbot/shared';
import { z } from 'zod';
import { and, asc, desc, eq, gte, inArray, isNotNull, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { Ctx } from '../context';
import { schema } from '../db';
import { BACKGROUND_CALLS } from '../db/schema';
import { newId } from '../util';
import { maxTurnsCap, type SettingsService } from './settings';

const pad = (n: number) => String(n).padStart(2, '0');
/** A calendar day in the given time zone, as YYYY-MM-DD. */
export function dayKey(date: Date, tz: string): string {
  const w = wallClock(date, tz);
  return `${w.year}-${pad(w.month)}-${pad(w.day)}`;
}

/** The last `days` calendar days in the time zone, oldest first, today last. */
export function lastDays(now: Date, days: number, tz: string): string[] {
  const keys: string[] = [];
  // Half-day steps never skip a day, even across a daylight saving change.
  for (let at = now.getTime(); keys.length < days; at -= 12 * 3_600_000) {
    const k = dayKey(new Date(at), tz);
    if (keys.at(-1) !== k) keys.push(k);
  }
  return keys.reverse();
}

/** The first moment of the calendar month `now` is in, in the time zone. */
export function monthStart(now: Date, tz: string): Date {
  const w = wallClock(now, tz);
  return zonedTime(`${w.year}-${pad(w.month)}-01`, '00:00', tz);
}

/** Midnight of the day `now` is in, in the time zone. */
export function dayStart(now: Date, tz: string): Date {
  return zonedTime(dayKey(now, tz), '00:00', tz);
}

/** A spending limit a turn would go past: whose (the server's, the bot's or the person's) and over what period. */
export interface SpendStop {
  scope: 'server' | 'bot' | 'person';
  period: 'day' | 'month';
  spentUsd: number;
  limitUsd: number;
}

/** A value for one CSV cell: quoted when it holds a comma, quote or line break. */
export function csvCell(v: string | number | null): string {
  const s = v === null ? '' : String(v);
  // A leading = + - @ would run as a formula in a spreadsheet.
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

const PLAN_KEY = 'usage.plan';
/** The most plan windows kept. */
export const PLAN_WINDOWS_MAX = 40;
const StoredPlan = z.object({ at: z.string(), windows: z.array(PlanWindow) });

/** What the bots cost and did over a period, read from the finished turns. */
export class UsageService {
  constructor(
    private ctx: Ctx,
    private settings: SettingsService,
    private clock: () => Date = () => new Date(),
  ) {}

  /**
   * Keeps what one background call on a bot's model cost (the memory review, a title, a meeting's
   * minutes). A cost that cannot be kept is only logged: the work it paid for is done either way.
   */
  async background(
    botId: string,
    kind: (typeof BACKGROUND_CALLS)[number],
    costUsd: number | null,
  ): Promise<void> {
    await this.ctx.db
      .insert(schema.backgroundCalls)
      .values({ id: newId(), botId, kind, costUsd, createdAt: this.clock() })
      .catch((err: unknown) => console.warn(`Could not keep a background call's cost: ${String(err)}`));
  }

  /** Today, from midnight in the owner's time zone: each bot's finished turns, and the routines run. */
  /** Today's work; with `botIds`, only those bots'. */
  async today(botIds?: string[]): Promise<TodayReport> {
    const { timezone } = await this.settings.all();
    const now = this.clock();
    const date = dayKey(now, timezone);
    const since = zonedTime(date, '00:00', timezone);
    const turns = await this.ctx.db
      .select({
        botId: schema.turns.botId,
        name: schema.bots.name,
        status: schema.turns.status,
        costUsd: schema.turns.costUsd,
      })
      .from(schema.turns)
      .innerJoin(schema.bots, eq(schema.bots.id, schema.turns.botId))
      .where(
        and(
          isNotNull(schema.turns.finishedAt),
          gte(schema.turns.finishedAt, since),
          botIds && (botIds.length ? inArray(schema.turns.botId, botIds) : sql`false`),
        ),
      );
    const bots = new Map<string, TodayReport['bots'][number]>();
    let costUsd = 0;
    for (const r of turns) {
      const b = bots.get(r.botId) ?? { botId: r.botId, name: r.name, turns: 0, failed: 0, costUsd: 0 };
      b.turns++;
      if (r.status === 'error') b.failed++;
      b.costUsd += r.costUsd ?? 0;
      costUsd += r.costUsd ?? 0;
      bots.set(r.botId, b);
    }
    const runs = await this.ctx.db
      .select({
        routineId: schema.routineRuns.routineId,
        name: schema.routines.name,
        botId: schema.routines.botId,
        status: schema.routineRuns.status,
        threadId: schema.routineRuns.threadId,
        startedAt: schema.routineRuns.startedAt,
      })
      .from(schema.routineRuns)
      .innerJoin(schema.routines, eq(schema.routines.id, schema.routineRuns.routineId))
      .where(
        and(
          gte(schema.routineRuns.startedAt, since),
          botIds && (botIds.length ? inArray(schema.routines.botId, botIds) : sql`false`),
        ),
      )
      .orderBy(desc(schema.routineRuns.startedAt));
    return {
      date,
      costUsd,
      bots: [...bots.values()].sort((a, b) => b.turns - a.turns),
      runs: runs.map((r) => ({
        ...r,
        // A run held at an approval step reads as waiting, as in the routine's own list.
        status: r.status === 'paused' ? ('waiting' as const) : r.status,
        startedAt: r.startedAt.toISOString(),
      })),
    };
  }

  /**
   * What the bots did for one person over the last seven calendar days (today included), counted
   * from stored records and only those of this person, whatever their role.
   */
  async week(userId: string): Promise<NonNullable<TodayReport['week']>> {
    const { timezone } = await this.settings.all();
    const since = zonedTime(lastDays(this.clock(), 7, timezone)[0]!, '00:00', timezone);
    const { db } = this.ctx;
    const n = (e: SQL) => sql<number>`count(*) filter (where ${e})::int`;
    const [turns] = await db
      .select({
        answered: n(sql`${schema.turns.source} = 'user' and ${schema.turns.status} = 'done'`),
        costUsd: sql<number>`coalesce(sum(${schema.turns.costUsd}), 0)::float8`,
      })
      .from(schema.turns)
      .where(
        and(
          eq(schema.turns.userId, userId),
          gte(schema.turns.createdAt, since),
          isNotNull(schema.turns.finishedAt),
          gte(schema.turns.finishedAt, since),
        ),
      );
    const [runs] = await db
      .select({
        done: n(sql`${schema.routineRuns.status} = 'done'`),
        failed: n(sql`${schema.routineRuns.status} = 'error'`),
      })
      .from(schema.routineRuns)
      .innerJoin(schema.routines, eq(schema.routines.id, schema.routineRuns.routineId))
      .where(and(eq(schema.routines.createdByUserId, userId), gte(schema.routineRuns.startedAt, since)));
    // A mail draft's card is a message in the person's own conversation; one the bot wrote again
    // is folded (`replaced`) and counts once, as the draft it now is. A mail counts as sent in the
    // week it went, however long its draft waited before.
    const draft = sql`${schema.messages.props}->'mailDraft'`;
    const sentAt = sql`(${draft}->>'sentAt')::timestamptz`;
    const [mail] = await db
      .select({
        sent: n(sql`${draft}->>'sentAt' is not null and ${sentAt} >= ${since.toISOString()}::timestamptz`),
        waiting: n(
          sql`${draft}->>'sentAt' is null and ${draft}->>'replaced' is distinct from 'true' and ${schema.messages.createdAt} >= ${since.toISOString()}::timestamptz`,
        ),
      })
      .from(schema.messages)
      .innerJoin(schema.threads, eq(schema.threads.id, schema.messages.threadId))
      .where(
        and(
          eq(schema.threads.userId, userId),
          // Drafts from the month before the week are enough for what was sent in it, and keep
          // the look off the whole history.
          gte(schema.messages.createdAt, new Date(since.getTime() - 30 * 86_400_000)),
          sql`${draft} is not null`,
        ),
      );
    const [cards] = await db
      .select({ answered: n(sql`true`) })
      .from(schema.approvals)
      .where(and(eq(schema.approvals.decidedByUserId, userId), gte(schema.approvals.decidedAt, since)));
    const [meetings] = await db
      .select({ saved: n(sql`true`) })
      .from(schema.meetings)
      .innerJoin(schema.threads, eq(schema.threads.id, schema.meetings.roomId))
      .where(
        and(
          eq(schema.threads.userId, userId),
          eq(schema.meetings.status, 'saved'),
          gte(schema.meetings.updatedAt, since),
        ),
      );
    return {
      turns: turns?.answered ?? 0,
      routinesDone: runs?.done ?? 0,
      routinesFailed: runs?.failed ?? 0,
      mailsSent: mail?.sent ?? 0,
      mailDrafts: mail?.waiting ?? 0,
      cardsAnswered: cards?.answered ?? 0,
      minutesSaved: meetings?.saved ?? 0,
      costUsd: turns?.costUsd ?? 0,
    };
  }

  /** Plan windows being kept, one after another, so two turns ending together both count. */
  private planWrites: Promise<void> = Promise.resolve();

  /**
   * Keeps the plan's usage windows a Claude turn saw, each by its kind: a turn that heard of one
   * window leaves the others as they were.
   */
  notePlan(windows: PlanWindow[]): Promise<void> {
    const write = this.planWrites.then(() => this.writePlan(windows));
    this.planWrites = write.catch(() => {});
    return write;
  }

  private async writePlan(windows: PlanWindow[]) {
    const now = this.clock().toISOString();
    const before = await this.plan(false);
    const byKind = new Map((before?.windows ?? []).map((w) => [planWindowKey(w), w]));
    for (const w of windows) byKind.set(planWindowKey(w), PlanWindow.parse({ ...w, seenAt: now }));
    // Room for the windows of several Claude accounts and the ChatGPT plan. Past that, the windows
    // heard of longest ago give way (an account removed, a kind no longer reported), never the
    // ones just heard of.
    const seen = (w: PlanWindow) => (w.seenAt ? Date.parse(w.seenAt) : 0);
    const kept = [...byKind.values()].sort((a, b) => seen(b) - seen(a)).slice(0, PLAN_WINDOWS_MAX);
    const value = { at: now, windows: kept };
    await this.ctx.db
      .insert(schema.kv)
      .values({ key: PLAN_KEY, value })
      .onConflictDoUpdate({ target: schema.kv.key, set: { value } });
    // The chat's plan meter shows what is left as it changes.
    this.ctx.bus.refresh({ scope: 'plan' });
  }

  /**
   * Reads the ChatGPT plan's windows; null where it cannot be read (the server is not on the
   * person's own computer). Set where the services are joined.
   */
  chatgptRead: (() => Promise<PlanWindow[]>) | null = null;
  private chatgptAskedAt = 0;
  private chatgptReading = false;
  private static readonly CHATGPT_EVERY_MS = 5 * 60_000;

  /**
   * Keeps the ChatGPT plan's usage windows beside Claude's, read at most every few minutes (also
   * when the answer was empty, so a tool that is missing or signed out is not started again and
   * again) and one read at a time. Never throws: a turn does not wait for it.
   */
  async refreshChatgpt(force = false): Promise<void> {
    if (!this.chatgptRead || this.chatgptReading) return;
    const now = this.clock().getTime();
    if (!force && now - this.chatgptAskedAt < UsageService.CHATGPT_EVERY_MS) return;
    this.chatgptAskedAt = now;
    this.chatgptReading = true;
    try {
      const windows = await this.chatgptRead();
      if (windows.length) await this.notePlan(windows);
    } catch (err) {
      console.warn(`Could not read the ChatGPT plan's usage: ${String(err)}`);
    } finally {
      this.chatgptReading = false;
    }
  }

  /**
   * Where the Claude accounts are known, set where the services are joined: the default account,
   * the account a bot runs on, and whether an account signs in with an API key. Without it every
   * Claude window reads as one plan.
   */
  claudeAccounts: {
    defaultId(): Promise<string | null>;
    forBot(botId: string): Promise<string | null>;
    isApiKey(accountId: string): Promise<boolean>;
  } | null = null;

  /**
   * Reads a Claude account's plan windows from a CLI started without a prompt (null: the machine's
   * own login); null where it cannot be read. Set where the services are joined.
   */
  claudeRead: ((accountId: string | null) => Promise<PlanWindow[]>) | null = null;
  private claudeAskedAt = new Map<string, number>();
  private claudeReading = false;
  private static readonly CLAUDE_EVERY_MS = 5 * 60_000;

  /**
   * Reads the plan windows of the Claude account a bot runs on (or the default account) when what
   * is kept is older than a few minutes, so the meter is right before any turn runs. One CLI at a
   * time, each account at most every few minutes, none for an API key (it has no plan windows).
   * Never throws: whoever looks at the meter does not wait for it.
   */
  async refreshClaude(botId?: string): Promise<void> {
    if (!this.claudeRead || this.claudeReading) return;
    // Taken before the first wait, so a second look meanwhile neither starts a CLI nor frees the place.
    this.claudeReading = true;
    try {
      const account = botId
        ? ((await this.claudeAccounts?.forBot(botId)) ?? null)
        : ((await this.claudeAccounts?.defaultId()) ?? null);
      if (account && (await this.claudeAccounts?.isApiKey(account))) return;
      const now = this.clock().getTime();
      const key = account ?? '';
      if (now - (this.claudeAskedAt.get(key) ?? 0) < UsageService.CLAUDE_EVERY_MS) return;
      // A turn that just heard of the windows already told what a read would.
      const kept = (await this.plan(false))?.windows ?? [];
      const heard = kept
        .filter((w) => planProviderOf(w) === 'claude' && (w.account ?? null) === account && w.seenAt)
        .map((w) => Date.parse(w.seenAt!));
      if (heard.length && now - Math.max(...heard) < UsageService.CLAUDE_EVERY_MS) return;
      this.claudeAskedAt.set(key, now);
      const windows = await this.claudeRead(account);
      if (windows.length) await this.notePlan(account ? windows.map((w) => ({ ...w, account })) : windows);
    } catch (err) {
      console.warn(`Could not read the Claude plan's usage: ${String(err)}`);
    } finally {
      this.claudeReading = false;
    }
  }

  /**
   * A Claude window kept before there were accounts, or a plan read without one, belongs to the
   * default account; where two say the same of one window the newer stays.
   */
  private async tagged(windows: PlanWindow[]): Promise<PlanWindow[]> {
    const fallback = (await this.claudeAccounts?.defaultId()) ?? null;
    if (!fallback) return windows;
    const byKey = new Map<string, PlanWindow>();
    for (const w of windows) {
      const mine = planProviderOf(w) === 'claude' && !w.account ? { ...w, account: fallback } : w;
      const key = planWindowKey(mine);
      const kept = byKey.get(key);
      if (!kept || (mine.seenAt ?? '') >= (kept.seenAt ?? '')) byKey.set(key, mine);
    }
    return [...byKey.values()];
  }

  /**
   * The plan's usage windows last seen. With `current`, a window whose reset has passed is left
   * out: what it said is no longer true. With `botId`, the Claude windows are those of the account
   * the bot runs on, not the other accounts'.
   */
  async plan(current = true, botId?: string): Promise<UsageReport['plan']> {
    const [row] = await this.ctx.db.select().from(schema.kv).where(eq(schema.kv.key, PLAN_KEY)).limit(1);
    const parsed = StoredPlan.safeParse(row?.value);
    if (!parsed.success) return undefined;
    const now = this.clock().getTime();
    let windows = await this.tagged(
      current
        ? parsed.data.windows.filter((w) => !w.resetsAt || Date.parse(w.resetsAt) > now)
        : parsed.data.windows,
    );
    if (botId && this.claudeAccounts) {
      const own = (await this.claudeAccounts.forBot(botId)) ?? undefined;
      windows = windows.filter((w) => planProviderOf(w) !== 'claude' || w.account === own);
    }
    return windows.length || !current ? { at: parsed.data.at, windows } : undefined;
  }

  /** Spending since the start of this calendar month, and the limit set for it (0: none). */
  async month(): Promise<{ costUsd: number; limitUsd: number }> {
    const { timezone, monthlyLimitUsd } = await this.settings.all();
    return { costUsd: await this.spentSince(monthStart(this.clock(), timezone)), limitUsd: monthlyLimitUsd };
  }

  /** Spending since midnight in the server's time zone, and the daily limit (0: none). */
  async day(): Promise<{ costUsd: number; limitUsd: number }> {
    const { timezone, dailyLimitUsd } = await this.settings.all();
    return { costUsd: await this.spentSince(dayStart(this.clock(), timezone)), limitUsd: dailyLimitUsd };
  }

  /** What one bot spent today and this month. */
  async botSpent(botId: string): Promise<{ dayUsd: number; monthUsd: number }> {
    const { timezone } = await this.settings.all();
    const now = this.clock();
    return {
      dayUsd: await this.spentSince(dayStart(now, timezone), botId),
      monthUsd: await this.spentSince(monthStart(now, timezone), botId),
    };
  }

  /**
   * The first spending limit a turn of the bot would go past: the server's, then the bot's own,
   * each the day's before the month's. Null when every limit still has room.
   */
  async reached(bot: Pick<Bot, 'id' | 'dailyLimitUsd' | 'monthlyLimitUsd'>): Promise<SpendStop | null> {
    const { timezone, dailyLimitUsd, monthlyLimitUsd } = await this.settings.all();
    const now = this.clock();
    const checks: [SpendStop['scope'], SpendStop['period'], number, Date, string?][] = [
      ['server', 'day', dailyLimitUsd, dayStart(now, timezone)],
      ['server', 'month', monthlyLimitUsd, monthStart(now, timezone)],
      ['bot', 'day', bot.dailyLimitUsd ?? 0, dayStart(now, timezone), bot.id],
      ['bot', 'month', bot.monthlyLimitUsd ?? 0, monthStart(now, timezone), bot.id],
    ];
    for (const [scope, period, limitUsd, since, botId] of checks) {
      if (!(limitUsd > 0)) continue;
      const spentUsd = await this.spentSince(since, botId);
      if (spentUsd >= limitUsd) return { scope, period, spentUsd, limitUsd };
    }
    return null;
  }

  /**
   * What the turns that worked for each person cost since the month began, by person. Turns that
   * worked for nobody, and the background calls that are not a person's, count for no one.
   */
  async peopleSpent(only?: string): Promise<Map<string, number>> {
    const { timezone } = await this.settings.all();
    const rows = await this.ctx.db
      .select({ userId: schema.turns.userId, total: sql<number | null>`sum(${schema.turns.costUsd})` })
      .from(schema.turns)
      .where(
        and(
          only ? eq(schema.turns.userId, only) : isNotNull(schema.turns.userId),
          isNotNull(schema.turns.finishedAt),
          gte(schema.turns.finishedAt, monthStart(this.clock(), timezone)),
        ),
      )
      .groupBy(schema.turns.userId);
    return new Map(rows.map((r) => [r.userId!, Number(r.total ?? 0)]));
  }

  /**
   * The person's monthly limit when their month is used up, null while there is room: no limit set,
   * and the owner, never stop a turn. The turn's cost counts toward the person who started it, or
   * whose routine or request it was.
   */
  async reachedByPerson(userId: string): Promise<SpendStop | null> {
    const [who] = await this.ctx.db
      .select({ role: schema.users.role, limit: schema.users.monthlyLimitUsd })
      .from(schema.users)
      .where(eq(schema.users.id, userId))
      .limit(1);
    const limitUsd = who?.limit ?? 0;
    if (!who || who.role === 'owner' || !(limitUsd > 0)) return null;
    // One person's sum, not everyone's: this runs before each of their turns.
    const spentUsd = (await this.peopleSpent(userId)).get(userId) ?? 0;
    return spentUsd >= limitUsd ? { scope: 'person', period: 'month', spentUsd, limitUsd } : null;
  }

  /**
   * What the bots spent since `since`; with `botId`, only that bot's. The finished turns, and the
   * calls the server makes on a bot's account in the background (the routine pre-check, the promise
   * safety net, the routine, work and skill suggestions, the memory tidy-up and review, titles and
   * meeting minutes): each is spent from the same account, so each counts toward the limits.
   */
  private async spentSince(since: Date, botId?: string): Promise<number> {
    const rows = await this.ctx.db
      .select({ costUsd: schema.turns.costUsd })
      .from(schema.turns)
      .where(
        and(
          isNotNull(schema.turns.finishedAt),
          gte(schema.turns.finishedAt, since),
          botId ? eq(schema.turns.botId, botId) : undefined,
        ),
      );
    const turns = rows.reduce((sum, r) => sum + (r.costUsd ?? 0), 0);
    return turns + (await this.backgroundSince(since, botId));
  }

  /** What the background calls on the bots' accounts cost since `since`; with `botId`, only that bot's. */
  private async backgroundSince(since: Date, botId?: string): Promise<number> {
    const sumOf = async (
      table:
        | typeof schema.promiseChecks
        | typeof schema.routineSuggestionChecks
        | typeof schema.workOfferChecks
        | typeof schema.skillSuggestionChecks
        | typeof schema.memoryTidyChecks
        | typeof schema.backgroundCalls,
    ) => {
      const [row] = await this.ctx.db
        .select({ total: sql<number | null>`sum(${table.costUsd})` })
        .from(table)
        .where(and(gte(table.createdAt, since), botId ? eq(table.botId, botId) : undefined));
      return Number(row?.total ?? 0);
    };
    const [gate] = await this.ctx.db
      .select({ total: sql<number | null>`sum(${schema.routineRuns.gateCostUsd})` })
      .from(schema.routineRuns)
      .innerJoin(schema.routines, eq(schema.routines.id, schema.routineRuns.routineId))
      .where(
        and(
          isNotNull(schema.routineRuns.gateCostUsd),
          gte(schema.routineRuns.startedAt, since),
          botId ? eq(schema.routines.botId, botId) : undefined,
        ),
      );
    const parts = await Promise.all([
      sumOf(schema.promiseChecks),
      sumOf(schema.routineSuggestionChecks),
      sumOf(schema.workOfferChecks),
      sumOf(schema.skillSuggestionChecks),
      sumOf(schema.memoryTidyChecks),
      sumOf(schema.backgroundCalls),
    ]);
    return parts.reduce((a, b) => a + b, Number(gate?.total ?? 0));
  }

  /** Every finished turn of the last `days` days as CSV, one row each, oldest first. */
  async csv(days: UsageRange): Promise<string> {
    const since = new Date(this.clock().getTime() - days * 86_400_000);
    const rows = await this.ctx.db
      .select({
        finishedAt: schema.turns.finishedAt,
        bot: schema.bots.name,
        source: schema.turns.source,
        status: schema.turns.status,
        engine: schema.turns.engine,
        model: schema.turns.model,
        costUsd: schema.turns.costUsd,
      })
      .from(schema.turns)
      .innerJoin(schema.bots, eq(schema.bots.id, schema.turns.botId))
      .where(and(isNotNull(schema.turns.finishedAt), gte(schema.turns.finishedAt, since)))
      .orderBy(asc(schema.turns.finishedAt));
    const lines = [['finished_at', 'bot', 'source', 'status', 'engine', 'model', 'cost_usd'].join(',')];
    for (const r of rows) {
      lines.push(
        [r.finishedAt!.toISOString(), r.bot, r.source, r.status, r.engine, r.model, r.costUsd]
          .map((v) => csvCell(v ?? null))
          .join(','),
      );
    }
    // The byte order mark tells a spreadsheet the file is UTF-8; without it Excel reads names with
    // letters such as İ or ğ in an older encoding and garbles them.
    return `\uFEFF${lines.join('\n')}\n`;
  }

  /** With `botId`, only that bot's turns. */
  async report(days: UsageRange, botId?: string): Promise<UsageReport> {
    const timezone = (await this.settings.all()).timezone;
    const now = this.clock();
    const rehearsed = alias(schema.routines, 'rehearsed');
    const keys = lastDays(now, days, timezone);
    // A day and a half more than asked: the first local day starts somewhere in there.
    const since = new Date(now.getTime() - (days + 1.5) * 86_400_000);
    const rows = await this.ctx.db
      .select({
        botId: schema.turns.botId,
        costUsd: schema.turns.costUsd,
        finishedAt: schema.turns.finishedAt,
        engine: schema.turns.engine,
        model: schema.turns.model,
        routineId: schema.routineRuns.routineId,
        routineName: schema.routines.name,
        rehearsedId: schema.routineRehearsals.routineId,
        rehearsedName: rehearsed.name,
      })
      .from(schema.turns)
      .leftJoin(schema.routineRuns, eq(schema.routineRuns.id, schema.turns.routineRunId))
      .leftJoin(schema.routines, eq(schema.routines.id, schema.routineRuns.routineId))
      // A rehearsal's turn counts in the totals like any other, and is named for its routine.
      .leftJoin(schema.routineRehearsals, eq(schema.routineRehearsals.id, schema.turns.rehearsalId))
      .leftJoin(rehearsed, eq(rehearsed.id, schema.routineRehearsals.routineId))
      .where(
        and(
          isNotNull(schema.turns.finishedAt),
          gte(schema.turns.finishedAt, since),
          botId ? eq(schema.turns.botId, botId) : undefined,
        ),
      );
    const bots = await this.ctx.db
      .select({ id: schema.bots.id, name: schema.bots.name, archivedAt: schema.bots.archivedAt })
      .from(schema.bots);
    const byId = new Map(bots.map((b) => [b.id, b]));

    const empty = () => ({ costUsd: 0, turns: 0, unpriced: 0 });
    const total = empty();
    const perBot = new Map<string, ReturnType<typeof empty>>();
    const perModel = new Map<
      string,
      ReturnType<typeof empty> & Pick<(typeof rows)[number], 'engine' | 'model'>
    >();
    const perRoutine = new Map<string, ReturnType<typeof empty> & { name: string; botId: string }>();
    const perRehearsal = new Map<string, ReturnType<typeof empty> & { name: string; botId: string }>();
    const perDay = new Map(keys.map((k) => [k, { costUsd: 0, turns: 0 }]));
    for (const r of rows) {
      const day = perDay.get(dayKey(r.finishedAt!, timezone));
      if (!day) continue;
      const bot = perBot.get(r.botId) ?? empty();
      perBot.set(r.botId, bot);
      const modelKey = `${r.engine ?? ''}\u0000${r.model ?? ''}`;
      const model = perModel.get(modelKey) ?? { ...empty(), engine: r.engine, model: r.model };
      perModel.set(modelKey, model);
      // A routine deleted since keeps no name; its runs still count in the totals above.
      const routine =
        r.routineId && r.routineName
          ? (perRoutine.get(r.routineId) ?? { ...empty(), name: r.routineName, botId: r.botId })
          : null;
      if (routine) perRoutine.set(r.routineId!, routine);
      const rehearsal =
        r.rehearsedId && r.rehearsedName
          ? (perRehearsal.get(r.rehearsedId) ?? { ...empty(), name: r.rehearsedName, botId: r.botId })
          : null;
      if (rehearsal) perRehearsal.set(r.rehearsedId!, rehearsal);
      for (const sum of [
        total,
        bot,
        model,
        ...(routine ? [routine] : []),
        ...(rehearsal ? [rehearsal] : []),
      ]) {
        sum.turns++;
        if (r.costUsd === null) sum.unpriced++;
        else sum.costUsd += r.costUsd;
      }
      day.turns++;
      day.costUsd += r.costUsd ?? 0;
    }
    return {
      days,
      timezone,
      month: await this.month(),
      day: await this.day(),
      plan: await this.plan(),
      parallel: {
        // A number saved above this server's cap runs as the cap, and shows as it.
        max: Math.min((await this.settings.get('maxTurns')) ?? 0, maxTurnsCap(this.ctx.config.memoryGate)),
        serverDefault: this.ctx.config.maxConcurrentTurns,
        cap: maxTurnsCap(this.ctx.config.memoryGate),
      },
      total,
      bots: [...perBot.entries()]
        .map(([botId, sum]) => ({
          botId,
          name: byId.get(botId)?.name ?? '',
          archived: !!byId.get(botId)?.archivedAt,
          ...sum,
        }))
        .sort((a, b) => b.costUsd - a.costUsd || b.turns - a.turns),
      models: [...perModel.values()].sort((a, b) => b.costUsd - a.costUsd || b.turns - a.turns),
      routines: [...perRoutine.entries()]
        .map(([routineId, sum]) => ({ routineId, ...sum }))
        .sort((a, b) => b.costUsd - a.costUsd || b.turns - a.turns),
      ...(perRehearsal.size && {
        rehearsals: [...perRehearsal.entries()]
          .map(([routineId, sum]) => ({ routineId, ...sum }))
          .sort((a, b) => b.costUsd - a.costUsd || b.turns - a.turns),
      }),
      daily: keys.map((date) => ({ date, ...perDay.get(date)! })),
      gate: await this.gate(since, new Set(keys), timezone, botId),
      promises: await this.promiseNet(since, new Set(keys), timezone, botId),
      suggestions: await this.suggestionNet(since, new Set(keys), timezone, botId),
      offers: await this.offerNet(since, new Set(keys), timezone, botId),
      tidy: await this.tidyNet(since, new Set(keys), timezone, botId),
      skillSuggestions: await this.skillNet(since, new Set(keys), timezone, botId),
      background: await this.backgroundNet(since, new Set(keys), timezone, botId),
    };
  }

  /**
   * The routine pre-check over the period: the runs it looked at and what that cost, the runs it
   * would have skipped while only watching with what their turns cost, and the runs it skipped.
   * Undefined when it looked at none.
   */
  private async gate(
    since: Date,
    days: Set<string>,
    timezone: string,
    botId?: string,
  ): Promise<UsageReport['gate']> {
    const rows = await this.ctx.db
      .select({
        startedAt: schema.routineRuns.startedAt,
        decision: schema.routineRuns.gateDecision,
        costUsd: schema.routineRuns.gateCostUsd,
        status: schema.routineRuns.status,
        turnCostUsd: sql<
          number | null
        >`(select sum(${schema.turns.costUsd}) from ${schema.turns} where ${schema.turns.routineRunId} = ${schema.routineRuns.id})`,
      })
      .from(schema.routineRuns)
      .innerJoin(schema.routines, eq(schema.routines.id, schema.routineRuns.routineId))
      .where(
        and(
          isNotNull(schema.routineRuns.gateDecision),
          gte(schema.routineRuns.startedAt, since),
          botId ? eq(schema.routines.botId, botId) : undefined,
        ),
      );
    const sum = { checks: 0, costUsd: 0, skippable: 0, skippableCostUsd: 0, skipped: 0 };
    for (const r of rows) {
      if (!days.has(dayKey(r.startedAt, timezone))) continue;
      sum.checks++;
      sum.costUsd += r.costUsd ?? 0;
      if (r.decision !== 'skip') continue;
      if (r.status === 'skipped') sum.skipped++;
      else {
        sum.skippable++;
        sum.skippableCostUsd += Number(r.turnCostUsd ?? 0);
      }
    }
    return sum.checks ? sum : undefined;
  }

  /** The promise safety net over the period: its looks at replies, what they cost and the promises found. */
  private async promiseNet(
    since: Date,
    days: Set<string>,
    timezone: string,
    botId?: string,
  ): Promise<UsageReport['promises']> {
    const rows = await this.ctx.db
      .select({
        at: schema.promiseChecks.createdAt,
        costUsd: schema.promiseChecks.costUsd,
        found: schema.promiseChecks.found,
      })
      .from(schema.promiseChecks)
      .where(
        and(
          gte(schema.promiseChecks.createdAt, since),
          botId ? eq(schema.promiseChecks.botId, botId) : undefined,
        ),
      );
    const sum = { checks: 0, costUsd: 0, found: 0 };
    for (const r of rows) {
      if (!days.has(dayKey(r.at, timezone))) continue;
      sum.checks++;
      sum.costUsd += r.costUsd ?? 0;
      if (r.found) sum.found++;
    }
    return sum.checks ? sum : undefined;
  }

  /** The routine suggestions over the period: its calls to the small model, what they cost and the suggestions made. */
  private async suggestionNet(
    since: Date,
    days: Set<string>,
    timezone: string,
    botId?: string,
  ): Promise<UsageReport['suggestions']> {
    const rows = await this.ctx.db
      .select({
        at: schema.routineSuggestionChecks.createdAt,
        costUsd: schema.routineSuggestionChecks.costUsd,
        found: schema.routineSuggestionChecks.found,
      })
      .from(schema.routineSuggestionChecks)
      .where(
        and(
          gte(schema.routineSuggestionChecks.createdAt, since),
          botId ? eq(schema.routineSuggestionChecks.botId, botId) : undefined,
        ),
      );
    const sum = { checks: 0, costUsd: 0, found: 0 };
    for (const r of rows) {
      if (!days.has(dayKey(r.at, timezone))) continue;
      sum.checks++;
      sum.costUsd += r.costUsd ?? 0;
      if (r.found) sum.found++;
    }
    return sum.checks ? sum : undefined;
  }

  /** The work offers over the period: their looks at conversations, what they cost and the offers made. */
  private async offerNet(
    since: Date,
    days: Set<string>,
    timezone: string,
    botId?: string,
  ): Promise<UsageReport['offers']> {
    const rows = await this.ctx.db
      .select({
        at: schema.workOfferChecks.createdAt,
        costUsd: schema.workOfferChecks.costUsd,
        found: schema.workOfferChecks.found,
      })
      .from(schema.workOfferChecks)
      .where(
        and(
          gte(schema.workOfferChecks.createdAt, since),
          botId ? eq(schema.workOfferChecks.botId, botId) : undefined,
        ),
      );
    const sum = { checks: 0, costUsd: 0, found: 0 };
    for (const r of rows) {
      if (!days.has(dayKey(r.at, timezone))) continue;
      sum.checks++;
      sum.costUsd += r.costUsd ?? 0;
      if (r.found) sum.found++;
    }
    return sum.checks ? sum : undefined;
  }

  /** The memory tidy-up over the period: the sets and pages it read, what that cost and the notes it changed. */
  private async tidyNet(
    since: Date,
    days: Set<string>,
    timezone: string,
    botId?: string,
  ): Promise<UsageReport['tidy']> {
    const rows = await this.ctx.db
      .select({
        at: schema.memoryTidyChecks.createdAt,
        kind: schema.memoryTidyChecks.kind,
        costUsd: schema.memoryTidyChecks.costUsd,
        changed: schema.memoryTidyChecks.changed,
      })
      .from(schema.memoryTidyChecks)
      .where(
        and(
          gte(schema.memoryTidyChecks.createdAt, since),
          botId ? eq(schema.memoryTidyChecks.botId, botId) : undefined,
        ),
      );
    const sum = { sets: 0, sources: 0, costUsd: 0, changed: 0 };
    for (const r of rows) {
      if (!days.has(dayKey(r.at, timezone))) continue;
      if (r.kind === 'set') sum.sets++;
      else sum.sources++;
      sum.costUsd += r.costUsd ?? 0;
      sum.changed += r.changed;
    }
    return sum.sets || sum.sources ? sum : undefined;
  }

  /** The skill suggestions over the period: their calls to the small model, what they cost and the skills written. */
  private async skillNet(
    since: Date,
    days: Set<string>,
    timezone: string,
    botId?: string,
  ): Promise<UsageReport['skillSuggestions']> {
    const rows = await this.ctx.db
      .select({
        at: schema.skillSuggestionChecks.createdAt,
        costUsd: schema.skillSuggestionChecks.costUsd,
        found: schema.skillSuggestionChecks.found,
      })
      .from(schema.skillSuggestionChecks)
      .where(
        and(
          gte(schema.skillSuggestionChecks.createdAt, since),
          botId ? eq(schema.skillSuggestionChecks.botId, botId) : undefined,
        ),
      );
    const sum = { checks: 0, costUsd: 0, found: 0 };
    for (const r of rows) {
      if (!days.has(dayKey(r.at, timezone))) continue;
      sum.checks++;
      sum.costUsd += r.costUsd ?? 0;
      if (r.found) sum.found++;
    }
    return sum.checks ? sum : undefined;
  }

  /** The other background calls over the period, by kind: how many and what they cost. */
  private async backgroundNet(
    since: Date,
    days: Set<string>,
    timezone: string,
    botId?: string,
  ): Promise<UsageReport['background']> {
    const rows = await this.ctx.db
      .select({
        at: schema.backgroundCalls.createdAt,
        kind: schema.backgroundCalls.kind,
        costUsd: schema.backgroundCalls.costUsd,
      })
      .from(schema.backgroundCalls)
      .where(
        and(
          gte(schema.backgroundCalls.createdAt, since),
          botId ? eq(schema.backgroundCalls.botId, botId) : undefined,
        ),
      );
    const byKind = new Map<
      string,
      { kind: (typeof BACKGROUND_CALLS)[number]; calls: number; costUsd: number }
    >();
    for (const r of rows) {
      if (!days.has(dayKey(r.at, timezone))) continue;
      const sum = byKind.get(r.kind) ?? { kind: r.kind, calls: 0, costUsd: 0 };
      sum.calls++;
      sum.costUsd += r.costUsd ?? 0;
      byKind.set(r.kind, sum);
    }
    const out = BACKGROUND_CALLS.flatMap((k) => byKind.get(k) ?? []);
    return out.length ? out : undefined;
  }
}
