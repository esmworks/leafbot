import type { Routine, RoutineCalendarTrigger, RoutineRun } from '@leafbot/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CalendarEvent } from '../src/connections/gcal';
import { schema } from '../src/db';
import { meetingMeets, meetingWindow } from '../src/services/routine-calendar';
import { OWNER_ID } from '../src/users';
import { testServer, type TestServer } from './helpers';

describe('takvimden başlayan rutin', () => {
  let t: TestServer;
  beforeEach(async () => {
    t = await testServer();
  });
  afterEach(() => t.dispose());

  const at = (minutes: number) => new Date(t.now.value.getTime() + minutes * 60_000);
  const meeting = (id: string, o: Partial<CalendarEvent> = {}): CalendarEvent => ({
    id,
    series: null,
    title: 'Acme görüşmesi',
    start: at(10),
    end: at(40),
    organizer: 'Ayşe Kaya',
    description: 'Fiyat teklifi',
    link: 'https://meet.example/abc',
    guests: [
      { email: 'ben@example.com', self: true, declined: false },
      { email: 'ayse@acme.example', self: false, declined: false, name: 'Ayşe' },
    ],
    ...o,
  });
  const calendar = (o: { allBots?: boolean; userId?: string } = {}) =>
    t.db.db.insert(schema.connections).values({
      id: 'takvim',
      userId: o.userId ?? OWNER_ID,
      slug: 'google-calendar',
      name: 'Google Calendar',
      url: 'https://calendarmcp.googleapis.com/mcp/v1',
      auth: 'oauth',
      status: 'connected',
      allBots: o.allBots ?? true,
    });
  const routine = async (trigger: Partial<RoutineCalendarTrigger> & { when: 'before' | 'after' }) => {
    const bot = await t.bot();
    const r = (
      await t.api<Routine>('POST', '/api/routines', {
        botId: bot.id,
        name: 'Toplantı',
        prompt: 'Hazırla.',
        schedule: { type: 'unscheduled' },
        calendarTrigger: { minutes: 15, filter: '', ...trigger },
      })
    ).body;
    return { bot, r };
  };
  const runs = async (id: string) => (await t.api<RoutineRun[]>('GET', `/api/routines/${id}/runs`)).body;
  const look = async () => {
    await t.services.routineCalendar.look();
    await t.services.turns.idle();
  };

  it('pencereleri hesaplar: önce başlamamış toplantıları, sonra yakın zamanda bitenleri seçer', () => {
    const now = new Date('2026-12-03T10:00:00Z');
    const min = (n: number) => new Date(now.getTime() + n * 60_000);
    expect(meetingWindow({ when: 'before', minutes: 15 }, now)).toEqual({
      from: now,
      to: min(15),
      by: 'start',
    });
    // At the start itself a meeting that began since the last look still counts.
    expect(meetingWindow({ when: 'before', minutes: 0 }, now)).toEqual({
      from: min(-5),
      to: now,
      by: 'start',
    });
    // Ended 10 minutes ago or earlier, but not more than half an hour before that.
    expect(meetingWindow({ when: 'after', minutes: 10 }, now)).toEqual({
      from: min(-40),
      to: min(-10),
      by: 'end',
    });
  });

  it('süzgeci başlık, konuk (adres ya da ad), düzenleyen ve açıklamada uygular', () => {
    const m = meeting('a');
    expect(meetingMeets('', m)).toBe(true);
    expect(meetingMeets('title~=acme', m)).toBe(true);
    expect(meetingMeets('guest~=@acme.example', m)).toBe(true);
    expect(meetingMeets('guest=Ayşe', m)).toBe(true);
    expect(meetingMeets('guest~=@baska.example', m)).toBe(false);
    expect(meetingMeets('organizer~=kaya\ndescription~=teklif', m)).toBe(true);
    expect(meetingMeets('title~=acme\ndescription~=yok', m)).toBe(false);
    // The person alone is no guest.
    expect(meetingMeets('guest~=ben@', m)).toBe(false);
  });

  it('keeps out every meeting a guest named on a guest!= line is in, whoever else comes', () => {
    const both = meeting('b', {
      guests: [
        { email: 'ayse@acme.example', self: false, declined: false, name: 'Ayşe' },
        { email: 'patron@acme.example', self: false, declined: false },
      ],
    });
    expect(meetingMeets('guest!=patron@acme.example', both)).toBe(false);
    expect(meetingMeets('guest!=patron@acme.example', meeting('a'))).toBe(true);
    // A line naming someone who comes and one keeping someone out, together.
    expect(meetingMeets('guest~=@acme.example\nguest!=patron@acme.example', both)).toBe(false);
    expect(meetingMeets('guest~=@acme.example\nguest!=patron@acme.example', meeting('a'))).toBe(true);
  });

  it('başlamasına süre kala bir kez çalışır ve toplantıyı dışarıdan gelen metin olarak alır', async () => {
    await calendar();
    const { r } = await routine({ when: 'before', minutes: 15 });
    const meetingsOn = vi
      .spyOn(t.services.connections, 'meetingsOn')
      .mockResolvedValue([meeting('m1'), meeting('m2', { title: 'Başka', guests: [] })]);
    await look();
    const got = await runs(r.id);
    // With no filter every meeting runs, one with no other guest too.
    expect(got).toHaveLength(2);
    expect(meetingsOn).toHaveBeenCalledWith('takvim', t.now.value, at(15), 'start');
    const prompt = t.engine.requests.map((q) => q.prompt).find((p) => p.includes('Acme görüşmesi'))!;
    expect(prompt).toContain('Ayşe <ayse@acme.example>');
    expect(prompt).toContain('Fiyat teklifi');
    expect(prompt).toContain('https://meet.example/abc');
    const rows = await t.db.db.select({ trigger: schema.routineRuns.trigger }).from(schema.routineRuns);
    expect(rows.every((x) => x.trigger === 'stored')).toBe(true);
    // The next look finds the same meetings: nothing starts twice.
    await look();
    expect(await runs(r.id)).toHaveLength(2);
  });

  it('süzgece uymayan toplantı için çalışmaz', async () => {
    await calendar();
    const { r } = await routine({ when: 'before', filter: 'guest~=@baska.example' });
    vi.spyOn(t.services.connections, 'meetingsOn').mockResolvedValue([meeting('m1')]);
    await look();
    expect(await runs(r.id)).toHaveLength(0);
  });

  it('bittikten sonra çalışır; çok eski toplantıyı seçmez', async () => {
    await calendar();
    const { r } = await routine({ when: 'after', minutes: 5 });
    const meetingsOn = vi
      .spyOn(t.services.connections, 'meetingsOn')
      .mockResolvedValue([meeting('bitti', { start: at(-60), end: at(-8) })]);
    await look();
    expect(meetingsOn).toHaveBeenCalledWith('takvim', at(-35), at(-5), 'end');
    const got = await runs(r.id);
    expect(got).toHaveLength(1);
    expect(t.engine.requests.at(-1)!.prompt).toContain('Acme görüşmesi');
    // Time passes and the same meeting shows up again (a wider calendar read): still once.
    t.now.value = at(3);
    await look();
    expect(await runs(r.id)).toHaveLength(1);
  });

  it('başka kişinin ya da botun erişemediği takvimi okumaz', async () => {
    await calendar({ allBots: false });
    await routine({ when: 'before' });
    const meetingsOn = vi.spyOn(t.services.connections, 'meetingsOn').mockResolvedValue([meeting('m1')]);
    await look();
    expect(meetingsOn).not.toHaveBeenCalled();
  });

  it('kapalı rutin için takvime bakmaz', async () => {
    await calendar();
    const { r } = await routine({ when: 'before' });
    await t.api('PATCH', `/api/routines/${r.id}`, { enabled: false });
    const meetingsOn = vi.spyOn(t.services.connections, 'meetingsOn').mockResolvedValue([meeting('m1')]);
    await look();
    expect(meetingsOn).not.toHaveBeenCalled();
  });
});
