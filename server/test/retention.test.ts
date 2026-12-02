import type { AuditPage, RetentionPreview, Thread } from '@leafbot/shared';
import { eq } from 'drizzle-orm';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { schema } from '../src/db';
import { testServer, type TestServer } from './helpers';

describe('veri saklama süresi', () => {
  let t: TestServer;
  beforeEach(async () => {
    t = await testServer();
  });
  afterEach(() => t.dispose());

  const ago = (days: number) => new Date(t.now.value.getTime() - days * 86_400_000);
  const threadOf = async (
    botId: string,
    days: number,
    extra: Partial<typeof schema.threads.$inferInsert> = {},
  ) => {
    const th = (await t.api<Thread>('POST', `/api/bots/${botId}/threads`, { title: 'x' })).body;
    await t.db.db.insert(schema.messages).values([
      { id: `${th.id}-1`, threadId: th.id, role: 'user', author: 'user', text: 'merhaba' },
      { id: `${th.id}-2`, threadId: th.id, role: 'assistant', author: 'bot', text: 'selam' },
    ]);
    await t.db.db
      .update(schema.threads)
      .set({ updatedAt: ago(days), ...extra })
      .where(eq(schema.threads.id, th.id));
    return th.id;
  };
  const exists = async (id: string) =>
    (await t.db.db.select({ id: schema.threads.id }).from(schema.threads).where(eq(schema.threads.id, id)))
      .length === 1;

  it('kapalıyken hiçbir şey silmez; açıkken yalnız süresi geçmiş, sabitlenmemiş sohbeti siler, dosyalarıyla', async () => {
    const bot = await t.bot();
    const old = await threadOf(bot.id, 120);
    const fresh = await threadOf(bot.id, 10);
    const pinned = await threadOf(bot.id, 200, { pinnedAt: ago(150) });
    const dir = join(t.dataDir, 'workspaces', 'bots', bot.id, 'threads', old);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'rapor.txt'), 'x');

    expect(await t.services.retention.run()).toBe(0);
    expect(await exists(old)).toBe(true);

    await t.api('PATCH', '/api/settings', { retentionDays: 90 });
    expect(await t.services.retention.run()).toBe(1);
    expect(await exists(old)).toBe(false);
    expect(existsSync(dir)).toBe(false);
    expect(await exists(fresh)).toBe(true);
    expect(await exists(pinned)).toBe(true);
    const left = await t.db.db.select().from(schema.messages).where(eq(schema.messages.threadId, old));
    expect(left).toEqual([]);

    // The run is recorded as one line with a count, and the log's own lines are never deleted by it.
    const log = (await t.api<AuditPage>('GET', '/api/audit?kind=thread')).body.entries;
    expect(log[0]).toMatchObject({ action: 'thread.deleted', actorId: null, fields: ['retention', '1'] });
  });

  it('odadaki her botun klasörünü siler; rutin, görev ve kart bekleyen sohbeti bırakır; listeden sonra yazılanı silmez', async () => {
    const bot = await t.bot();
    const other = await t.bot({ name: 'İkinci' });
    const room = await threadOf(bot.id, 120, { kind: 'room' });
    const otherDir = join(t.dataDir, 'workspaces', 'bots', other.id, 'threads', room);
    mkdirSync(otherDir, { recursive: true });
    writeFileSync(join(otherDir, 'ek.txt'), 'x');
    const routine = await threadOf(bot.id, 120, { kind: 'routine' });
    const ticket = await threadOf(bot.id, 120, { kind: 'ticket' });
    const waiting = await threadOf(bot.id, 120);
    await t.db.db.insert(schema.approvals).values({
      id: 'kart-1',
      threadId: waiting,
      botId: bot.id,
      kind: 'tool',
      toolName: 'Bash',
      status: 'pending',
    });
    await t.api('PATCH', '/api/settings', { retentionDays: 90 });
    expect(await t.api<RetentionPreview>('GET', '/api/retention/preview?days=90')).toMatchObject({
      body: { threads: 1, messages: 2 },
    });
    expect(await t.services.retention.run()).toBe(1);
    expect(await exists(room)).toBe(false);
    expect(existsSync(otherDir)).toBe(false);
    for (const kept of [routine, ticket, waiting]) expect(await exists(kept)).toBe(true);

    // Someone writes in an old conversation while a run is under way: it is no longer old.
    const late = await threadOf(bot.id, 120);
    const later = await threadOf(bot.id, 140);
    const select = t.services.retention as unknown as {
      deleteThread: (id: string, b: string) => Promise<void>;
    };
    const real = select.deleteThread.bind(select);
    let first = true;
    select.deleteThread = async (id, b) => {
      if (first && id === later) {
        first = false;
        await t.db.db
          .update(schema.threads)
          .set({ updatedAt: t.now.value })
          .where(eq(schema.threads.id, late));
      }
      return real(id, b);
    };
    await t.services.retention.run();
    expect(await exists(late)).toBe(true);
  });

  it('Slack, Teams ya da Discord thread’ine bağlı sohbeti bırakır', async () => {
    const bot = await t.bot();
    const slack = await threadOf(bot.id, 120, { kind: 'team' });
    const teams = await threadOf(bot.id, 120, { kind: 'team' });
    const discord = await threadOf(bot.id, 120, { kind: 'team' });
    const loose = await threadOf(bot.id, 120, { kind: 'team' });
    await t.db.db.insert(schema.slackThreads).values({ threadId: slack, channel: 'C1', threadTs: '1.1' });
    await t.db.db.insert(schema.teamsThreads).values({
      threadId: teams,
      botId: bot.id,
      conversationId: '19:abc;messageid=1',
      serviceUrl: 'https://smba.example',
    });
    await t.db.db
      .insert(schema.discordThreads)
      .values({ threadId: discord, serverId: 'g1', channel: 'c1', rootId: 'm1' });
    await t.api('PATCH', '/api/settings', { retentionDays: 90 });
    expect((await t.api<RetentionPreview>('GET', '/api/retention/preview?days=90')).body.threads).toBe(1);
    expect(await t.services.retention.run()).toBe(1);
    expect(await exists(loose)).toBe(false);
    for (const kept of [slack, teams, discord]) expect(await exists(kept)).toBe(true);
  });

  it('zaman ilerleyince yeni sohbet de süresi geçmiş olur', async () => {
    const bot = await t.bot();
    const th = await threadOf(bot.id, 10);
    await t.api('PATCH', '/api/settings', { retentionDays: 30 });
    expect(await t.services.retention.run()).toBe(0);
    t.now.value = new Date(t.now.value.getTime() + 25 * 86_400_000);
    expect(await t.services.retention.run()).toBe(1);
    expect(await exists(th)).toBe(false);
  });

  it('günde bir kez çalışır', async () => {
    const bot = await t.bot();
    await t.api('PATCH', '/api/settings', { retentionDays: 30 });
    await t.services.retention.runDue();
    const second = await threadOf(bot.id, 90);
    await t.services.retention.runDue();
    expect(await exists(second)).toBe(true);
    t.now.value = new Date(t.now.value.getTime() + 86_400_000);
    await t.services.retention.runDue();
    expect(await exists(second)).toBe(false);
  });

  it('açmadan önce kaç sohbet ve mesaj silineceğini söyler; üye göremez ve ayarlayamaz', async () => {
    const bot = await t.bot();
    await threadOf(bot.id, 120);
    await threadOf(bot.id, 100);
    await threadOf(bot.id, 5);
    const p = (days: number) => t.api<RetentionPreview>('GET', `/api/retention/preview?days=${days}`);
    expect((await p(90)).body).toEqual({ threads: 2, messages: 4 });
    expect((await p(365)).body).toEqual({ threads: 0, messages: 0 });
    expect((await p(0)).body).toEqual({ threads: 0, messages: 0 });
    const ayse = await t.person('ayse');
    expect((await ayse.api('GET', '/api/retention/preview?days=90')).status).toBe(403);
    expect((await ayse.api('PATCH', '/api/settings', { retentionDays: 30 })).status).toBe(403);
    expect((await t.api('PATCH', '/api/settings', { retentionDays: 7 })).status).toBe(400);
  });
});
