import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DbTicketStore } from '../src/tunnel/ticket-store';
import { testServer, type TestServer } from './helpers';

describe('DbTicketStore', () => {
  let t: TestServer;
  beforeAll(async () => {
    t = await testServer();
    await t.app.ready();
  });
  afterAll(async () => {
    await t.dispose();
  });

  const store = (hostId = 'host_store_1') => new DbTicketStore(t.services.ctx.db, hostId);

  it('hands back, to a new store on the same database, what an earlier one kept', async () => {
    const before = store();
    expect((await before.load(100)).epoch).toBe(0);
    await before.remember('ticket-a', 200);
    await before.remember('ticket-b', 300);
    await before.saveEpoch(4);
    const after = await store().load(100);
    expect(after.epoch).toBe(4);
    expect(after.seen.get('ticket-a')).toBe(200);
    expect(after.seen.get('ticket-b')).toBe(300);
  });

  it('forgets ids once they expire, so the table stays as small as the tickets in flight', async () => {
    const s = store('host_store_2');
    await s.remember('ticket-old', 50);
    await s.remember('ticket-new', 500);
    // Expired ones are not read back even before they are swept out.
    const ids = async (now: number) =>
      [...(await s.load(now)).seen.keys()].filter(
        (i) => i.startsWith('ticket-o') || i.startsWith('ticket-n'),
      );
    expect(await ids(100)).toEqual(['ticket-new']);
    await s.prune(100);
    expect(await ids(0)).toEqual(['ticket-new']);
  });

  it('keeps one counter per server', async () => {
    await store('host_store_3').saveEpoch(9);
    await store('host_store_4').saveEpoch(2);
    expect((await store('host_store_3').load(0)).epoch).toBe(9);
    expect((await store('host_store_4').load(0)).epoch).toBe(2);
  });
});
