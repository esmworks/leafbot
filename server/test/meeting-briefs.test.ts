import type { Memory, Thread } from '@leafbot/shared';
import { desc, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CalendarEvent } from '../src/connections/gcal';
import { schema } from '../src/db';
import { OWNER_ID } from '../src/users';
import { testServer, type TestServer } from './helpers';

describe('toplantı öncesi brifing', () => {
  let t: TestServer;
  beforeEach(async () => {
    t = await testServer();
  });
  afterEach(() => t.dispose());

  const main = async (botId: string) => (await t.api<Thread>('GET', `/api/bots/${botId}/main-thread`)).body;
  const write = async (botId: string, body: Record<string, unknown>) =>
    (await t.api<Memory>('POST', '/api/memory', { scope: 'bot', botId, ...body })).body;
  const calendar = async (o: { allBots?: boolean } = {}) =>
    t.db.db.insert(schema.connections).values({
      id: 'takvim',
      userId: OWNER_ID,
      slug: 'google-calendar',
      name: 'Google Calendar',
      url: 'https://calendarmcp.googleapis.com/mcp/v1',
      auth: 'oauth',
      status: 'connected',
      allBots: o.allBots ?? true,
    });
  const inMinutes = (n: number) => new Date(t.now.value.getTime() + n * 60_000);
  const meeting = (id: string, guests: [string, boolean?][], title = 'Teklif görüşmesi'): CalendarEvent => ({
    id,
    title,
    start: inMinutes(40),
    guests: [
      { email: 'ben@example.com', self: true, declined: false },
      ...guests.map(([email, declined]) => ({ email, self: false, declined: !!declined })),
    ],
  });
  const briefs = () => t.db.db.select().from(schema.followUps).where(eq(schema.followUps.kind, 'brief'));
  const lastTurn = async () =>
    (
      await t.db.db
        .select()
        .from(schema.turns)
        .where(eq(schema.turns.source, 'followup'))
        .orderBy(desc(schema.turns.createdAt))
        .limit(1)
    )[0];

  it('notu olan katılımcının toplantısı için bir kez, notlara dayanarak brifing verir', async () => {
    const bot = await t.bot();
    const th = await main(bot.id);
    await t.send(th.id, 'merhaba');
    await t.services.turns.idle();
    const ayse = await write(bot.id, {
      content: 'Ayşe Kaya, Acme satın alma müdürü; fiyat teklifimizi bekliyor',
      kind: 'person',
      address: 'Ayse@Acme.example',
    });
    await write(bot.id, {
      content: 'Acme: kargo tedarikçisi, ödemeleri geç yapar',
      kind: 'org',
      address: 'acme.example',
    });
    const project = await write(bot.id, { content: 'Depo taşıma projesi: Mart sonunda bitecek' });
    await t.api('PATCH', `/api/memory/${project.id}`, { kind: 'project', links: [ayse.id] });
    await write(bot.id, { content: 'Hiç ilgisi olmayan bir not' });
    await calendar();
    const look = vi
      .spyOn(t.services.connections, 'meetingsOn')
      .mockResolvedValue([
        meeting('m1', [['ayse@acme.example'], ['bora@baska.example']]),
        meeting('m2', [['soguk@yabanci.example']], 'Tanışma'),
        meeting('m3', [['ayse@acme.example', true]], 'Reddedilen'),
      ]);

    await t.services.meetingBriefs.look();
    const [first, ...rest] = await briefs();
    expect(rest).toEqual([]);
    expect(first).toMatchObject({ botId: bot.id, userId: OWNER_ID, status: 'open', outside: 'email' });
    expect(look).toHaveBeenCalledWith('takvim', t.now.value, inMinutes(60));

    await t.services.followUps.tick();
    await t.services.turns.idle();
    const turn = (await lastTurn())!;
    expect(turn).toMatchObject({ threadId: th.id, botId: bot.id, outside: 'email' });
    expect(turn.prompt).toContain('Ayşe Kaya, Acme satın alma müdürü');
    expect(turn.prompt).toContain('Acme: kargo tedarikçisi');
    // The project comes with the person it is tied to; a note about nobody here does not.
    expect(turn.prompt).toContain('Depo taşıma projesi');
    expect(turn.prompt).not.toContain('Hiç ilgisi olmayan');
    expect(turn.prompt).toContain('Teklif görüşmesi');
    expect(turn.prompt).toContain('ayse@acme.example ve 1 kişi daha');
    expect(turn.prompt).not.toContain('bora@baska.example');
    expect(turn.prompt).not.toContain('soguk@yabanci.example');

    // The next look finds the same meeting: nothing new, though the brief came up already.
    await t.services.meetingBriefs.look();
    expect(await briefs()).toHaveLength(1);
    expect((await briefs())[0]!.status).toBe('fired');
  });

  it('başka bir botun notlarını ve takvimin açık olmadığı botu kullanmaz', async () => {
    const asked = await t.bot({ name: 'Sohbet' });
    const other = await t.bot({ name: 'Başka' });
    const th = await main(asked.id);
    await t.send(th.id, 'merhaba');
    await t.services.turns.idle();
    await write(other.id, {
      content: 'Ayşe: yalnız diğer botun bildiği',
      kind: 'person',
      address: 'ayse@acme.example',
    });
    await calendar();
    vi.spyOn(t.services.connections, 'meetingsOn').mockResolvedValue([
      meeting('m1', [['ayse@acme.example']]),
    ]);
    await t.services.meetingBriefs.look();
    expect(await briefs()).toEqual([]);

    // The calendar open only to the other bot: the one the person writes to does not brief.
    await write(asked.id, {
      content: 'Ayşe: sohbet botunun notu',
      kind: 'person',
      address: 'ayse@acme.example',
    });
    await t.db.db
      .update(schema.connections)
      .set({ allBots: false })
      .where(eq(schema.connections.id, 'takvim'));
    await t.db.db.insert(schema.botConnections).values({ botId: other.id, connectionId: 'takvim' });
    await t.services.meetingBriefs.look();
    expect(await briefs()).toEqual([]);
  });

  it('takımın takvimine ve oturumu kapalı takvime bakmaz', async () => {
    const bot = await t.bot();
    const th = await main(bot.id);
    await t.send(th.id, 'merhaba');
    await t.services.turns.idle();
    await calendar();
    await t.db.db.update(schema.connections).set({ userId: null }).where(eq(schema.connections.id, 'takvim'));
    expect(await t.services.connections.calendars()).toEqual([]);
    await t.db.db
      .update(schema.connections)
      .set({ userId: OWNER_ID, status: 'signed-out' })
      .where(eq(schema.connections.id, 'takvim'));
    expect(await t.services.connections.calendars()).toEqual([]);
    await t.db.db
      .update(schema.connections)
      .set({ status: 'connected' })
      .where(eq(schema.connections.id, 'takvim'));
    expect(await t.services.connections.calendars()).toEqual([
      { id: 'takvim', userId: OWNER_ID, bots: null },
    ]);
  });
});
