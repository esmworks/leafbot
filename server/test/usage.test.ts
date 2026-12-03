import { readFileSync } from 'node:fs';
import type { Message, PersonInfo, Room, Thread, TodayReport, UsageReport } from '@leafbot/shared';
import { asc, eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { schema } from '../src/db';
import { runCost } from '../src/engine/types';
import { lastDays } from '../src/services/usage';
import { AUTH, testServer, type TestServer } from './helpers';

describe('kullanım raporu', () => {
  let t: TestServer;
  beforeEach(async () => {
    t = await testServer();
    // 08:00 in Istanbul (UTC+3).
    t.now.value = new Date('2026-11-16T05:00:00.000Z');
  });
  afterEach(() => t.dispose());

  const turn = async (
    botId: string,
    finishedAt: string,
    costUsd: number | null,
    model: { engine: 'claude' | 'pi'; model: string } | null = null,
  ) => {
    const thread = (await t.api<Thread>('GET', `/api/bots/${botId}/main-thread`)).body;
    await t.db.db.insert(schema.turns).values({
      id: `tur-${Math.random().toString(36).slice(2)}`,
      threadId: thread.id,
      botId,
      source: 'user',
      status: costUsd === null ? 'error' : 'done',
      prompt: 'x',
      costUsd,
      finishedAt: new Date(finishedAt),
      ...model,
    });
  };

  it('botları ve günleri toplar; günü saat dilimine göre sayar; arşivlenen bot kalır', async () => {
    const a = await t.bot({ name: 'Katip' });
    const b = await t.bot({ name: 'Gezgin' });
    // 22:30 UTC on the 15th is already the 16th in Istanbul.
    await turn(a.id, '2026-11-15T22:30:00.000Z', 0.5);
    await turn(a.id, '2026-11-14T10:00:00.000Z', 0.25);
    await turn(a.id, '2026-11-14T11:00:00.000Z', null);
    await turn(b.id, '2026-11-15T09:00:00.000Z', 1);
    // Outside a 7-day report.
    await turn(b.id, '2026-11-01T09:00:00.000Z', 9);
    await t.db.db.update(schema.bots).set({ archivedAt: new Date() }).where(eq(schema.bots.id, b.id));

    const r = (await t.api<UsageReport>('GET', '/api/usage?days=7')).body;
    expect(r.timezone).toBe('Europe/Istanbul');
    expect(r.total).toEqual({ costUsd: 1.75, turns: 4, unpriced: 1 });
    expect(r.bots.map((x) => [x.name, x.costUsd, x.turns, x.unpriced, x.archived])).toEqual([
      ['Gezgin', 1, 1, 0, true],
      ['Katip', 0.75, 3, 1, false],
    ]);
    expect(r.daily).toHaveLength(7);
    expect(r.daily.at(-1)).toEqual({ date: '2026-11-16', costUsd: 0.5, turns: 1 });
    expect(r.daily.at(-2)).toEqual({ date: '2026-11-15', costUsd: 1, turns: 1 });
    expect(r.daily.at(-3)).toEqual({ date: '2026-11-14', costUsd: 0.25, turns: 2 });
    expect(r.daily[0]).toEqual({ date: '2026-11-10', costUsd: 0, turns: 0 });

    expect((await t.api<UsageReport>('GET', '/api/usage?days=30')).body.total.costUsd).toBe(10.75);
    expect((await t.api('GET', '/api/usage?days=12')).status).toBe(400);
  });

  it('modellere göre döker ve tek bir botun raporunu verir', async () => {
    const a = await t.bot({ name: 'Katip' });
    const b = await t.bot({ name: 'Gezgin' });
    const sonnet = { engine: 'claude', model: 'sonnet' } as const;
    await turn(a.id, '2026-11-15T09:00:00.000Z', 0.5, sonnet);
    await turn(a.id, '2026-11-15T10:00:00.000Z', 0.1, { engine: 'pi', model: 'openai/gpt-5' });
    await turn(b.id, '2026-11-15T11:00:00.000Z', 1, sonnet);
    await turn(b.id, '2026-11-15T12:00:00.000Z', 0.2);

    const all = (await t.api<UsageReport>('GET', '/api/usage?days=7')).body;
    expect(all.models.map((m) => [m.engine, m.model, m.costUsd, m.turns])).toEqual([
      ['claude', 'sonnet', 1.5, 2],
      [null, null, 0.2, 1],
      ['pi', 'openai/gpt-5', 0.1, 1],
    ]);

    const one = (await t.api<UsageReport>('GET', `/api/usage?days=7&bot=${a.id}`)).body;
    expect(one.total).toEqual({ costUsd: 0.6, turns: 2, unpriced: 0 });
    expect(one.bots.map((x) => x.name)).toEqual(['Katip']);
    expect(one.models.map((m) => m.model)).toEqual(['sonnet', 'openai/gpt-5']);
  });

  it('bu ayın harcamasını sınırla birlikte verir; sınıra ulaşınca yeni tur başlamaz', async () => {
    const a = await t.bot({ name: 'Katip' });
    // Istanbul's November starts at 2026-10-31T21:00Z; the turn before it is October's.
    await turn(a.id, '2026-10-31T20:00:00.000Z', 5);
    await turn(a.id, '2026-11-01T09:00:00.000Z', 1.5);
    let report = (await t.api<UsageReport>('GET', '/api/usage?days=7')).body;
    expect(report.month).toEqual({ costUsd: 1.5, limitUsd: 0 });
    await t.api('PATCH', '/api/settings', { monthlyLimitUsd: 1 });
    report = (await t.api<UsageReport>('GET', '/api/usage?days=7')).body;
    expect(report.month).toEqual({ costUsd: 1.5, limitUsd: 1 });
    const thread = (await t.api<Thread>('GET', `/api/bots/${a.id}/main-thread`)).body;
    await t.send(thread.id, 'merhaba');
    await t.services.turns.idle();
    const last = (await t.messages(thread.id)).at(-1)!;
    expect(last.role).toBe('error');
    expect(last.text).toContain('$1.50');
    await t.api('PATCH', '/api/settings', { monthlyLimitUsd: 0 });
    await t.send(thread.id, 'tekrar');
    await t.services.turns.idle();
    expect((await t.messages(thread.id)).at(-1)!.role).toBe('assistant');
  });

  it('günlük sınır yalnız bugünün harcamasını sayar; dolunca yeni tur yarını bekler', async () => {
    const a = await t.bot({ name: 'Katip' });
    // Istanbul's 16 November starts at 2026-11-15T21:00Z; the turn before it is yesterday's.
    await turn(a.id, '2026-11-15T20:00:00.000Z', 5);
    await turn(a.id, '2026-11-16T04:00:00.000Z', 0.75);
    await t.api('PATCH', '/api/settings', { dailyLimitUsd: 0.5 });
    const report = (await t.api<UsageReport>('GET', '/api/usage?days=7')).body;
    expect(report.day).toEqual({ costUsd: 0.75, limitUsd: 0.5 });
    const thread = (await t.api<Thread>('GET', `/api/bots/${a.id}/main-thread`)).body;
    await t.send(thread.id, 'merhaba');
    await t.services.turns.idle();
    const last = (await t.messages(thread.id)).at(-1)!;
    expect(last.role).toBe('error');
    expect(last.text).toContain('Bugünün harcama sınırına');
    expect(last.text).toContain('$0.75');
  });

  it('botun kendi sınırı yalnız onun harcamasını sayar; öbür botlar çalışmayı sürdürür', async () => {
    const a = await t.bot({ name: 'Katip' });
    const b = await t.bot({ name: 'Yazman' });
    await turn(a.id, '2026-11-02T09:00:00.000Z', 2);
    await turn(b.id, '2026-11-16T04:00:00.000Z', 3);
    const patched = await t.api<{ monthlyLimitUsd: number }>('PATCH', `/api/bots/${a.id}`, {
      monthlyLimitUsd: 2,
    });
    expect(patched.body.monthlyLimitUsd).toBe(2);
    expect((await t.api('GET', `/api/bots/${a.id}/spend`)).body).toEqual({ dayUsd: 0, monthUsd: 2 });

    const ta = (await t.api<Thread>('GET', `/api/bots/${a.id}/main-thread`)).body;
    await t.send(ta.id, 'merhaba');
    await t.services.turns.idle();
    const last = (await t.messages(ta.id)).at(-1)!;
    expect(last.role).toBe('error');
    expect(last.text).toContain('Katip bu ay kendi harcama sınırına');

    const tb = (await t.api<Thread>('GET', `/api/bots/${b.id}/main-thread`)).body;
    await t.send(tb.id, 'merhaba');
    await t.services.turns.idle();
    expect((await t.messages(tb.id)).at(-1)!.role).toBe('assistant');

    // A bot's daily limit counts only today.
    await t.api('PATCH', `/api/bots/${a.id}`, { monthlyLimitUsd: 0, dailyLimitUsd: 1 });
    await t.send(ta.id, 'tekrar');
    await t.services.turns.idle();
    expect((await t.messages(ta.id)).at(-1)!.role).toBe('assistant');
  });

  it('tur başına sınır uzayan turu durdurur, harcananı sayar ve devam etmeyi kişiye bırakır', async () => {
    const a = await t.bot({ name: 'Katip' });
    const patched = await t.api<{ turnLimitUsd: number }>('PATCH', `/api/bots/${a.id}`, {
      turnLimitUsd: 0.5,
    });
    expect(patched.body.turnLimitUsd).toBe(0.5);
    const ta = (await t.api<Thread>('GET', `/api/bots/${a.id}/main-thread`)).body;

    // A turn within the limit runs as before, and its run is told how much it may spend.
    await t.send(ta.id, 'kısa iş [maliyet:0.2]');
    await t.services.turns.idle();
    expect((await t.messages(ta.id)).at(-1)!.role).toBe('assistant');
    expect(t.engine.requests.at(-1)!.maxBudgetUsd).toBe(0.5);

    await t.send(ta.id, 'uzun iş [maliyet:0.8]');
    await t.services.turns.idle();
    const last = (await t.messages(ta.id)).at(-1)!;
    expect(last.role).toBe('error');
    expect(last.text).toContain('tek tur için harcama sınırına ($0.50)');
    expect(last.props.spendLimit).toBe(true);
    // What it spent up to the stop counts toward the day and month.
    const [stopped] = await t.db.db
      .select({ costUsd: schema.turns.costUsd, status: schema.turns.status })
      .from(schema.turns)
      .where(eq(schema.turns.threadId, ta.id))
      .orderBy(sql`${schema.turns.createdAt} desc`)
      .limit(1);
    expect(stopped).toEqual({ costUsd: 0.5, status: 'error' });

    // No limit of its own: the run is given none.
    await t.api('PATCH', `/api/bots/${a.id}`, { turnLimitUsd: 0 });
    await t.send(ta.id, 'yine uzun [maliyet:0.8]');
    await t.services.turns.idle();
    expect((await t.messages(ta.id)).at(-1)!.role).toBe('assistant');
    expect(t.engine.requests.at(-1)!.maxBudgetUsd).toBeUndefined();
  });

  it('arka planda botun hesabından yapılan çağrılar da toplama ve sınırlara sayılır; sınır dolunca onlar da durur', async () => {
    const a = await t.bot({ name: 'Katip' });
    const b = await t.bot({ name: 'Yazman' });
    const at = new Date('2026-11-10T09:00:00.000Z');
    const row = (botId: string, costUsd: number) => ({
      id: `c-${Math.random()}`,
      botId,
      costUsd,
      createdAt: at,
    });
    await t.db.db.insert(schema.memoryTidyChecks).values({ ...row(a.id, 0.4), kind: 'set', changed: 2 });
    await t.db.db.insert(schema.skillSuggestionChecks).values(row(a.id, 0.3));
    await t.db.db.insert(schema.promiseChecks).values(row(a.id, 0.2));
    await t.db.db.insert(schema.routineSuggestionChecks).values(row(b.id, 0.1));
    await t.db.db.insert(schema.workOfferChecks).values(row(b.id, 0.05));
    // Last month's call counts for none of this month's limits.
    await t.db.db
      .insert(schema.memoryTidyChecks)
      .values({ ...row(a.id, 9), kind: 'source', createdAt: new Date('2026-10-20T09:00:00.000Z') });
    await turn(b.id, '2026-11-12T09:00:00.000Z', 1);

    const report = (await t.api<UsageReport>('GET', '/api/usage?days=30')).body;
    expect(report.month!.costUsd).toBeCloseTo(2.05, 6);
    // The turns' own totals stay the turns'.
    expect(report.total.costUsd).toBe(1);
    const spend = (await t.api<{ dayUsd: number; monthUsd: number }>('GET', `/api/bots/${a.id}/spend`)).body;
    expect(spend.monthUsd).toBeCloseTo(0.9, 6);

    // The bot's limit is spent by its background calls alone: its turns wait.
    await t.api('PATCH', `/api/bots/${a.id}`, { monthlyLimitUsd: 0.8 });
    const ta = (await t.api<Thread>('GET', `/api/bots/${a.id}/main-thread`)).body;
    await t.send(ta.id, 'merhaba');
    await t.services.turns.idle();
    expect((await t.messages(ta.id)).at(-1)!.role).toBe('error');

    // And so do its background calls: its notes are not tidied while the limit is spent.
    for (let i = 1; i <= 5; i++)
      await t.services.memory.create({
        scope: 'bot',
        botId: a.id,
        content: `Not ${i}`,
        source: `bot:${a.id}`,
      });
    const before = t.engine.completions.length;
    await t.services.memoryTidy.runAll();
    expect(t.engine.completions).toHaveLength(before);
    await t.api('PATCH', `/api/bots/${a.id}`, { monthlyLimitUsd: 0 });
    await t.services.memoryTidy.runAll();
    expect(t.engine.completions).toHaveLength(before + 1);
  });

  it('not çıkarma, başlık ve tutanak çağrıları raporda türüne göre görünür ve sınıra sayılır', async () => {
    const a = await t.bot({ name: 'Katip' });
    const at = new Date('2026-11-14T09:00:00.000Z');
    const call = (kind: 'memoryReview' | 'title' | 'minutes', costUsd: number) => ({
      id: `b-${Math.random()}`,
      botId: a.id,
      kind,
      costUsd,
      createdAt: at,
    });
    await t.db.db
      .insert(schema.backgroundCalls)
      .values([
        call('title', 0.1),
        call('memoryReview', 0.2),
        call('memoryReview', 0.2),
        call('minutes', 0.5),
      ]);
    const report = (await t.api<UsageReport>('GET', '/api/usage?days=7')).body;
    expect(report.background).toEqual([
      { kind: 'memoryReview', calls: 2, costUsd: expect.closeTo(0.4, 6) },
      { kind: 'title', calls: 1, costUsd: expect.closeTo(0.1, 6) },
      { kind: 'minutes', calls: 1, costUsd: expect.closeTo(0.5, 6) },
    ]);
    expect(report.month!.costUsd).toBeCloseTo(1, 6);
    expect(report.total.costUsd).toBe(0);
    await t.api('PATCH', '/api/settings', { monthlyLimitUsd: 0.9 });
    const thread = (await t.api<Thread>('GET', `/api/bots/${a.id}/main-thread`)).body;
    await t.send(thread.id, 'merhaba');
    await t.services.turns.idle();
    expect((await t.messages(thread.id)).at(-1)!.role).toBe('error');
  });

  it('başarısız biten turun harcaması da aylık toplama ve sınıra sayılır', async () => {
    const a = await t.bot({ name: 'Katip' });
    const thread = (await t.api<Thread>('GET', `/api/bots/${a.id}/main-thread`)).body;
    await t.send(thread.id, '[maliyet:0.25] [hata]');
    await t.services.turns.idle();
    const [row] = await t.db.db.select().from(schema.turns).where(eq(schema.turns.threadId, thread.id));
    expect(row).toMatchObject({ status: 'error', costUsd: 0.25 });
    const report = (await t.api<UsageReport>('GET', '/api/usage?days=7')).body;
    expect(report.month?.costUsd).toBe(0.25);
  });

  const costs = async (threadId: string) =>
    (
      await t.db.db
        .select({ botId: schema.turns.botId, costUsd: schema.turns.costUsd })
        .from(schema.turns)
        .where(eq(schema.turns.threadId, threadId))
        .orderBy(asc(schema.turns.finishedAt), asc(schema.turns.createdAt))
    ).map((r) => r.costUsd);

  it('sürdürülen oturumda turun maliyeti, oturumun toplamına eklediğidir', async () => {
    const a = await t.bot({ name: 'Katip' });
    const thread = (await t.api<Thread>('GET', `/api/bots/${a.id}/main-thread`)).body;
    await t.send(thread.id, '[maliyet:0.25]');
    await t.services.turns.idle();
    await t.send(thread.id, '[maliyet:0.5]');
    await t.services.turns.idle();
    // The engine reported 0.75, the session's total; the turn spent 0.5 of it.
    expect(t.engine.requests.at(-1)).toMatchObject({ sessionId: `fake-${thread.id}`, sessionCostUsd: 0.25 });
    await t.send(thread.id, '[maliyet:0.125] [hata]');
    await t.services.turns.idle();
    expect(await costs(thread.id)).toEqual([0.25, 0.5, 0.125]);
    // A lost session hands over to a new one, whose count starts again.
    t.engine.forget(`fake-${thread.id}`);
    await t.send(thread.id, '[maliyet:0.25]');
    await t.services.turns.idle();
    expect(await costs(thread.id)).toEqual([0.25, 0.5, 0.125, 0.25]);
    // The turns and runs above were stamped by the real clock, so the report must count from it too.
    t.now.value = new Date();
    const report = (await t.api<UsageReport>('GET', '/api/usage?days=7')).body;
    expect(report.total.costUsd).toBe(1.125);
    expect(report.month?.costUsd).toBe(1.125);
  });

  it('harcamasız biten sürdürülmüş tur, saklanan toplam yuvarlanmış olsa da sıfıra mal olur', async () => {
    const a = await t.bot({ name: 'Katip' });
    const thread = (await t.api<Thread>('GET', `/api/bots/${a.id}/main-thread`)).body;
    await t.send(thread.id, '[maliyet:0.1]');
    await t.services.turns.idle();
    await t.send(thread.id, '[hata]');
    await t.services.turns.idle();
    expect(await costs(thread.id)).toEqual([expect.closeTo(0.1, 6), 0]);
  });

  it('bağlamı dolan oturumun yerine geçen yeni oturumda tur yalnız harcadığına mal olur', async () => {
    const a = await t.bot({ name: 'Katip' });
    const thread = (await t.api<Thread>('GET', `/api/bots/${a.id}/main-thread`)).body;
    await t.send(thread.id, '[maliyet:0.25]');
    await t.services.turns.idle();
    // The resumed run fails at no cost. The new session's prompt carries the earlier exchange, whose
    // 0.25 directive the fake spends; counted from the old session's total, it would be 0.5.
    await t.send(thread.id, '[bağlam-dolu]');
    await t.services.turns.idle();
    expect(await costs(thread.id)).toEqual([0.25, 0.25]);
  });

  it('odada her üyenin turu kendi oturumunun toplamına eklediğidir', async () => {
    const a = await t.bot({ name: 'Ada' });
    const b = await t.bot({ name: 'Bora' });
    const room = (await t.api<Room>('POST', '/api/rooms', { title: 'Plan', botIds: [a.id, b.id] })).body;
    for (const text of ['[maliyet:0.25]', '[maliyet:0.5]']) {
      const r = await t.api<Message>('POST', `/api/rooms/${room.id}/messages`, { clientId: text, text });
      expect(r.status).toBe(201);
      await t.services.turns.idle();
    }
    // Each member resumes its own session, from what that session had cost.
    const [ada, bora] = t.engine.requests.slice(-2);
    expect(ada!.sessionId).not.toBe(bora!.sessionId);
    expect([ada!.sessionCostUsd, bora!.sessionCostUsd]).toEqual([0.25, 0.25]);
    // Ada's second prompt opens with Bora's earlier line, so the fake spends 0.25 again there.
    expect(await costs(room.id)).toEqual([0.25, 0.25, 0.25, 0.5]);
  });

  it('runCost: toplam geriye düştüyse sayım yeniden başlamıştır', () => {
    expect(runCost(0.75, 0.25)).toBe(0.5);
    expect(runCost(0.5, null)).toBe(0.5);
    expect(runCost(0.1, 0.75)).toBe(0.1);
    // A stored copy of the total may read back a hair above it.
    expect(runCost(0.1, Math.fround(0.1))).toBe(0);
    expect(runCost(null, 0.75)).toBeNull();
  });

  it('migrasyon, oturum toplamı olarak saklanmış eski maliyetleri tur başına çevirir', async () => {
    const a = await t.bot({ name: 'Katip' });
    const thread = (await t.api<Thread>('GET', `/api/bots/${a.id}/main-thread`)).body;
    await t.db.db
      .update(schema.threads)
      .set({ engineSessionId: 's1' })
      .where(eq(schema.threads.id, thread.id));
    const old = async (at: string, costUsd: number | null, engine: 'claude' | 'pi' = 'claude') =>
      t.db.db.insert(schema.turns).values({
        id: `tur-${at}`,
        threadId: thread.id,
        botId: a.id,
        source: 'user',
        status: 'done',
        prompt: 'x',
        costUsd,
        engine,
        finishedAt: new Date(at),
      });
    await old('2026-11-15T09:00:00.000Z', 0.25);
    await old('2026-11-15T10:00:00.000Z', 0.75);
    await old('2026-11-15T10:30:00.000Z', null);
    await old('2026-11-15T10:45:00.000Z', 0.5, 'pi');
    await old('2026-11-15T11:00:00.000Z', 1);
    // A new session: its total starts below the one before.
    await old('2026-11-15T12:00:00.000Z', 0.125);
    await old('2026-11-15T13:00:00.000Z', 0.375);
    const statements = readFileSync(new URL('../drizzle/0034_session_cost.sql', import.meta.url), 'utf8')
      .split('--> statement-breakpoint')
      .filter((q) => !/ALTER TABLE/.test(q));
    for (const q of statements) await t.db.db.execute(sql.raw(q));
    expect(await costs(thread.id)).toEqual([0.25, 0.5, null, 0.5, 0.25, 0.125, 0.25]);
    const [row] = await t.db.db.select().from(schema.threads).where(eq(schema.threads.id, thread.id));
    expect(row!.engineSessionCostUsd).toBe(0.375);
  });

  it('rutinlere göre döker', async () => {
    const a = await t.bot({ name: 'Katip' });
    const r = (
      await t.api<{ id: string }>('POST', '/api/routines', {
        botId: a.id,
        name: 'Sabah özeti',
        prompt: 'özetle',
        schedule: { type: 'daily', time: '09:00' },
      })
    ).body;
    const run = await t.services.routines.runNow(r.id);
    await t.services.turns.idle();
    await t.db.db.update(schema.turns).set({ costUsd: 0.4 }).where(eq(schema.turns.routineRunId, run!.id));
    await turn(a.id, '2026-11-16T04:00:00.000Z', 1);
    // The turns and runs above were stamped by the real clock, so the report must count from it too.
    t.now.value = new Date();
    const report = (await t.api<UsageReport>('GET', '/api/usage?days=7')).body;
    expect(report.routines).toEqual([
      { routineId: r.id, name: 'Sabah özeti', botId: a.id, costUsd: 0.4, turns: 1, unpriced: 0 },
    ]);
  });

  it('bugünü özetler: botların turları, hatalar ve rutin çalışmaları', async () => {
    const a = await t.bot({ name: 'Katip' });
    // 08:00 in Istanbul; Istanbul's day began at 2026-11-15T21:00Z.
    await turn(a.id, '2026-11-15T20:00:00.000Z', 3);
    await turn(a.id, '2026-11-16T04:00:00.000Z', 1);
    await turn(a.id, '2026-11-16T04:30:00.000Z', null);
    const today = (await t.api<TodayReport>('GET', '/api/today')).body;
    expect(today.date).toBe('2026-11-16');
    expect(today.costUsd).toBe(1);
    expect(today.bots).toEqual([{ botId: a.id, name: 'Katip', turns: 2, failed: 1, costUsd: 1 }]);
    expect(today.runs).toEqual([]);
  });

  it('son 7 günü kişiye özel sayar: yalnız kendi kayıtları, 7 günün dışı sayılmaz', async () => {
    const a = await t.bot({ name: 'Katip' });
    const ayse = await t.person('ayse');
    const can = await t.person('can', 'admin');
    const thread = (await t.api<Thread>('GET', `/api/bots/${a.id}/main-thread`)).body;
    // Istanbul's seventh day back began at 2026-11-09T21:00Z.
    const inside = new Date('2026-11-12T09:00:00.000Z');
    const outside = new Date('2026-11-05T09:00:00.000Z');
    const db = t.db.db;
    const turnOf = (userId: string, at: Date, cost: number) =>
      db.insert(schema.turns).values({
        id: `tur-${Math.random().toString(36).slice(2)}`,
        threadId: thread.id,
        botId: a.id,
        source: 'user',
        status: 'done',
        prompt: 'x',
        userId,
        costUsd: cost,
        createdAt: at,
        finishedAt: at,
      });
    await turnOf('ayse', inside, 0.5);
    await turnOf('ayse', inside, 0.25);
    await turnOf('ayse', outside, 9);
    await turnOf('can', inside, 1);

    const ownThread = async (userId: string) => {
      const id = `thr-${userId}`;
      await db.insert(schema.threads).values({ id, botId: a.id, kind: 'user', userId });
      return id;
    };
    const ayseThread = await ownThread('ayse');
    const canThread = await ownThread('can');
    const card = (threadId: string, mailDraft: Record<string, unknown>, at: Date) =>
      db.insert(schema.messages).values({
        id: `msg-${Math.random().toString(36).slice(2)}`,
        threadId,
        role: 'system',
        author: `bot:${a.id}`,
        text: 'x',
        props: { mailDraft },
        createdAt: at,
      });
    await card(ayseThread, { connectionId: 'c', draftId: 'd1' }, inside);
    await card(ayseThread, { connectionId: 'c', draftId: 'd2', sentAt: inside.toISOString() }, inside);
    await card(ayseThread, { connectionId: 'c', draftId: 'd3', replaced: true }, inside);
    await card(ayseThread, { connectionId: 'c', draftId: 'd4' }, outside);
    await card(canThread, { connectionId: 'c', draftId: 'd5' }, inside);
    // Written before the week, sent in it: sent this week.
    await card(ayseThread, { connectionId: 'c', draftId: 'd6', sentAt: inside.toISOString() }, outside);

    const approval = (userId: string, at: Date) =>
      db.insert(schema.approvals).values({
        id: `apr-${Math.random().toString(36).slice(2)}`,
        threadId: ayseThread,
        botId: a.id,
        kind: 'tool',
        toolName: 'x',
        status: 'allowed',
        decidedByUserId: userId,
        decidedBy: 'person',
        decidedAt: at,
      });
    await approval('ayse', inside);
    await approval('ayse', outside);
    await approval('can', inside);

    const meeting = async (threadId: string, status: 'saved' | 'draft', at: Date) => {
      await db.insert(schema.rooms).values({ id: threadId }).onConflictDoNothing();
      await db.insert(schema.meetings).values({
        id: `mee-${Math.random().toString(36).slice(2)}`,
        roomId: threadId,
        status,
        fromAt: at,
        createdAt: at,
        updatedAt: at,
      });
    };
    await meeting(ayseThread, 'saved', inside);
    await meeting(ayseThread, 'draft', inside);
    await meeting(canThread, 'saved', inside);

    const routine = async (userId: string) => {
      const id = `rtn-${userId}`;
      await db.insert(schema.routines).values({
        id,
        botId: a.id,
        name: 'R',
        prompt: 'p',
        schedule: { type: 'daily', time: '09:00' },
        timezone: 'Europe/Istanbul',
        createdByUserId: userId,
      });
      return id;
    };
    const run = (routineId: string, status: 'done' | 'error', at: Date, n: string) =>
      db.insert(schema.routineRuns).values({
        id: `run-${n}`,
        routineId,
        occurrence: n,
        status,
        promptSnapshot: 'p',
        startedAt: at,
      });
    const ayseRoutine = await routine('ayse');
    const canRoutine = await routine('can');
    await run(ayseRoutine, 'done', inside, '1');
    await run(ayseRoutine, 'error', inside, '2');
    await run(ayseRoutine, 'done', outside, '3');
    await run(canRoutine, 'done', inside, '4');

    const week = async (p: typeof ayse) => (await p.api<TodayReport>('GET', '/api/today')).body.week;
    expect(await week(ayse)).toEqual({
      turns: 2,
      routinesDone: 1,
      routinesFailed: 1,
      mailsSent: 2,
      mailDrafts: 1,
      cardsAnswered: 1,
      minutesSaved: 1,
      costUsd: 0.75,
    });
    // An admin sees only their own too.
    expect(await week(can)).toEqual({
      turns: 1,
      routinesDone: 1,
      routinesFailed: 0,
      mailsSent: 0,
      mailDrafts: 1,
      cardsAnswered: 1,
      minutesSaved: 1,
      costUsd: 1,
    });
  });

  it('turları CSV olarak verir; formül gibi başlayan hücreyi zararsızlaştırır', async () => {
    const a = await t.bot({ name: '=HYPERLINK("x")' });
    await turn(a.id, '2026-11-15T09:00:00.000Z', 0.25, { engine: 'claude', model: 'opus' });
    const res = await t.app.inject({ method: 'GET', url: '/api/usage/turns.csv?days=7', headers: AUTH });
    expect(res.headers['content-type']).toContain('text/csv');
    // Marked as UTF-8, so a spreadsheet reads İ, ğ and ş as they are.
    expect(res.body.startsWith('\uFEFF')).toBe(true);
    const [head, row] = res.body.slice(1).trim().split('\n');
    expect(head).toBe('finished_at,bot,source,status,engine,model,cost_usd');
    expect(row).toBe('2026-11-15T09:00:00.000Z,"\'=HYPERLINK(""x"")",user,done,claude,opus,0.25');
  });

  describe('kişi başına aylık sınır', () => {
    const turnOf = async (botId: string, userId: string | null, finishedAt: string, costUsd: number) => {
      const thread = (await t.api<Thread>('GET', `/api/bots/${botId}/main-thread`)).body;
      await t.db.db.insert(schema.turns).values({
        id: `tur-${Math.random().toString(36).slice(2)}`,
        threadId: thread.id,
        botId,
        source: 'user',
        userId,
        status: 'done',
        prompt: 'x',
        costUsd,
        finishedAt: new Date(finishedAt),
      });
    };

    it('turu başlatan kişiye yazılır; bu ay dolunca sınır durur, eski ya da kişisiz kayıtlar kimseye sayılmaz', async () => {
      const bot = await t.bot({ name: 'Katip' });
      await t.person('ayse');
      await t.person('mert');
      await t.api('PATCH', '/api/people/ayse', { monthlyLimitUsd: 1 });
      await t.api('PATCH', '/api/people/mert', { monthlyLimitUsd: 1 });
      await turnOf(bot.id, 'ayse', '2026-11-10T09:00:00.000Z', 0.6);
      // Last month, and a turn nobody asked for, count for no one.
      await turnOf(bot.id, 'ayse', '2026-10-30T09:00:00.000Z', 5);
      await turnOf(bot.id, null, '2026-11-10T09:00:00.000Z', 5);
      await turnOf(bot.id, 'mert', '2026-11-11T09:00:00.000Z', 0.2);

      expect(await t.services.usage.reachedByPerson('ayse')).toBeNull();
      await turnOf(bot.id, 'ayse', '2026-11-12T09:00:00.000Z', 0.5);
      expect(await t.services.usage.reachedByPerson('ayse')).toMatchObject({
        scope: 'person',
        period: 'month',
        limitUsd: 1,
      });
      expect((await t.services.usage.reachedByPerson('ayse'))!.spentUsd).toBeCloseTo(1.1, 6);
      // Another person's spend is theirs alone.
      expect(await t.services.usage.reachedByPerson('mert')).toBeNull();
    });

    it('sınırı olmayan kişi ve sahip hiç durmaz; sınır 0 yapılınca kalkar', async () => {
      const bot = await t.bot({ name: 'Katip' });
      await t.person('ayse');
      await turnOf(bot.id, 'ayse', '2026-11-10T09:00:00.000Z', 50);
      await turnOf(bot.id, 'owner', '2026-11-10T09:00:00.000Z', 50);
      expect(await t.services.usage.reachedByPerson('ayse')).toBeNull();
      // Even a limit written for the owner never stops them.
      await t.db.db.update(schema.users).set({ monthlyLimitUsd: 1 }).where(eq(schema.users.id, 'owner'));
      expect(await t.services.usage.reachedByPerson('owner')).toBeNull();
      await t.api('PATCH', '/api/people/ayse', { monthlyLimitUsd: 10 });
      expect(await t.services.usage.reachedByPerson('ayse')).not.toBeNull();
      await t.api('PATCH', '/api/people/ayse', { monthlyLimitUsd: 0 });
      expect(await t.services.usage.reachedByPerson('ayse')).toBeNull();
    });

    it('kişi listesi yöneticiye sınırı ve bu ayki harcamayı gösterir; üyeye göstermez', async () => {
      const bot = await t.bot({ name: 'Katip' });
      const ayse = await t.person('ayse');
      await t.api('PATCH', '/api/people/ayse', { monthlyLimitUsd: 4 });
      await turnOf(bot.id, 'ayse', '2026-11-10T09:00:00.000Z', 1.5);
      const list = (await t.api<PersonInfo[]>('GET', '/api/people')).body;
      expect(list.find((p) => p.id === 'ayse')).toMatchObject({ monthlyLimitUsd: 4, monthSpentUsd: 1.5 });
      const seen = (await ayse.api<PersonInfo[]>('GET', '/api/people')).body;
      expect(seen.find((p) => p.id === 'ayse')!.monthSpentUsd).toBeUndefined();
    });

    it('ayı dolan kişinin yeni turu başlamaz ve açık bir mesajla durur; sahibinki sürer', async () => {
      const bot = await t.bot({ name: 'Katip' });
      await t.api('PUT', `/api/bots/${bot.id}/access`, { everyone: 'chat', people: {} });
      const ayse = await t.person('ayse');
      await t.api('PATCH', '/api/people/ayse', { monthlyLimitUsd: 1 });
      await turnOf(bot.id, 'ayse', '2026-11-10T09:00:00.000Z', 1);
      const thread = (await ayse.api<Thread>('GET', `/api/bots/${bot.id}/main-thread`)).body;
      await ayse.api('POST', `/api/threads/${thread.id}/messages`, { clientId: 'c-ayse-1', text: 'merhaba' });
      await t.services.turns.idle();
      const last = (await ayse.api<Message[]>('GET', `/api/threads/${thread.id}/messages`)).body.at(-1)!;
      expect(last.role).toBe('error');
      expect(last.text).toContain('Bu ayki harcama sınırına ulaştın');

      const mine = (await t.api<Thread>('GET', `/api/bots/${bot.id}/main-thread`)).body;
      await t.send(mine.id, 'merhaba');
      await t.services.turns.idle();
      expect((await t.messages(mine.id)).at(-1)!.role).toBe('assistant');
    });
  });

  it('tur sınırında duran turun kartında Dur denince devam önerisi kalkar', async () => {
    const a = await t.bot({ name: 'Katip' });
    await t.api('PATCH', `/api/bots/${a.id}`, { turnLimitUsd: 0.5 });
    const ta = (await t.api<Thread>('GET', `/api/bots/${a.id}/main-thread`)).body;
    await t.send(ta.id, 'uzun iş [maliyet:0.8]');
    await t.services.turns.idle();
    const card = (await t.messages(ta.id)).at(-1)!;
    expect(card.props.spendLimit).toBe(true);
    expect((await t.api('POST', `/api/messages/${card.id}/dismiss-limit`)).status).toBe(200);
    expect((await t.messages(ta.id)).at(-1)!.props.dismissed).toBe(true);
    // Said once: a second Stop has nothing left to stop.
    expect((await t.api('POST', `/api/messages/${card.id}/dismiss-limit`)).status).toBe(409);

    // Continue is a new turn in the same conversation with the limit given again in full.
    await t.send(ta.id, 'Kaldığın yerden devam et. [maliyet:0.3]');
    await t.services.turns.idle();
    expect((await t.messages(ta.id)).at(-1)!.role).toBe('assistant');
    expect(t.engine.requests.at(-1)!.maxBudgetUsd).toBe(0.5);
  });

  it('yaz saati geçişinde gün atlamaz', () => {
    const days = lastDays(new Date('2026-04-01T12:00:00.000Z'), 5, 'Europe/Berlin');
    expect(days).toEqual(['2026-03-28', '2026-03-29', '2026-03-30', '2026-03-31', '2026-04-01']);
  });
});
