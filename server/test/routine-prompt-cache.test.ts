import type { Routine } from '@leafbot/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { nextRunMissesLongCache } from '../src/services/routines';
import { testServer, type TestServer } from './helpers';

describe('rutin koşusunun istem önbelleği', () => {
  let t: TestServer;
  beforeEach(async () => {
    t = await testServer();
  });
  afterEach(() => t.dispose());

  /** Makes a routine at 08:30 Istanbul on a Monday and runs its 09:00 slot on the clock. */
  const runOnClock = async (
    input: Partial<Routine> & { schedule: Routine['schedule'] },
    others: Routine['schedule'][] = [],
  ) => {
    const bot = await t.bot({ engine: 'claude' });
    t.now.value = new Date('2026-11-16T05:30:00.000Z');
    for (const [i, schedule] of others.entries())
      await t.api('POST', '/api/routines', {
        botId: bot.id,
        name: `Başka ${i}`,
        prompt: 'Bak',
        timezone: 'Europe/Istanbul',
        inMain: false,
        schedule,
      });
    const r = (
      await t.api<Routine>('POST', '/api/routines', {
        botId: bot.id,
        name: 'Sabah özeti',
        prompt: 'Günün özetini yaz',
        timezone: 'Europe/Istanbul',
        inMain: false,
        ...input,
      })
    ).body;
    t.now.value = new Date(new Date(r.nextRunAt!).getTime() + 30_000);
    await t.services.routines.tick();
    await t.services.turns.idle();
    return { r, req: t.engine.requests.find((x) => x.botId === bot.id)! };
  };

  it('günde bir koşan rutin kendi sohbetinde beş dakikalık önbellek ister', async () => {
    const { req } = await runOnClock({ schedule: { type: 'daily', time: '09:00' } });
    expect(req.shortPromptCache).toBe(true);
  });

  it('saatte bir koşan rutin uzun önbelleği tutar: sonraki koşu onu okur', async () => {
    const { req } = await runOnClock({ schedule: { type: 'interval', minutes: 60 } });
    expect(req.shortPromptCache).toBeUndefined();
  });

  it('botun başka bir rutini az sonra koşacaksa uzun önbelleği tutar: aynı talimatlarla başlar', async () => {
    const { req } = await runOnClock({ schedule: { type: 'daily', time: '09:00' } }, [
      { type: 'daily', time: '09:20' },
    ]);
    expect(req.shortPromptCache).toBeUndefined();
    const far = await runOnClock({ schedule: { type: 'daily', time: '09:00' } }, [
      { type: 'daily', time: '18:00' },
    ]);
    expect(far.req.shortPromptCache).toBe(true);
  });

  it('ana konuşmadaki rutin uzun önbelleği tutar: kişi raporu az sonra yanıtlayabilir', async () => {
    const { req } = await runOnClock({ schedule: { type: 'daily', time: '09:00' }, inMain: true });
    expect(req.shortPromptCache).toBeUndefined();
  });

  it('elle başlatılan koşu uzun önbelleği tutar', async () => {
    const bot = await t.bot({ engine: 'claude' });
    const r = (
      await t.api<Routine>('POST', '/api/routines', {
        botId: bot.id,
        name: 'Elle',
        prompt: 'Özetle',
        schedule: { type: 'daily', time: '09:00' },
        inMain: false,
      })
    ).body;
    await t.api('POST', `/api/routines/${r.id}/run`);
    await t.services.turns.idle();
    expect(t.engine.requests.find((x) => x.botId === bot.id)!.shortPromptCache).toBeUndefined();
  });

  it('sonraki koşunun ne zaman geleceğine bakar', () => {
    const now = new Date('2026-11-16T06:00:00.000Z');
    const tz = 'Europe/Istanbul';
    expect(nextRunMissesLongCache({ type: 'interval', minutes: 60 }, tz, null, now)).toBe(false);
    expect(nextRunMissesLongCache({ type: 'interval', minutes: 120 }, tz, null, now)).toBe(true);
    expect(nextRunMissesLongCache({ type: 'once', date: '2026-11-16', time: '09:00' }, tz, null, now)).toBe(
      true,
    );
    // A routine started by events: nobody knows when the next one comes.
    expect(nextRunMissesLongCache({ type: 'unscheduled' }, tz, null, now)).toBe(false);
    // Its last day is over: no run reads the cache again.
    expect(nextRunMissesLongCache({ type: 'interval', minutes: 30 }, tz, '2026-11-15', now)).toBe(true);
  });
});
