import type { Diagnostics } from '@leafbot/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { schema } from '../src/db';
import { newId } from '../src/util';
import { testServer, type TestServer } from './helpers';

describe('diagnostics export', () => {
  let t: TestServer;
  beforeEach(async () => {
    t = await testServer();
  });
  afterEach(() => t.dispose());

  it('holds none of what a person wrote or stored, however it is spelled', async () => {
    const secrets = [
      'https://secret-client.example.com/private',
      'secret-client.example.com',
      'dana@secret-client.example.com',
      '/Users/dana/Documents/contract.pdf',
      '10.20.30.40',
      'Project Nightingale',
      'sk-live-abcdefghijklmnopqrstuvwxyz',
    ];
    const bot = await t.bot({
      name: 'Project Nightingale',
      description: secrets[0],
      instructions: `Mail ${secrets[2]} about ${secrets[3]} from ${secrets[4]}`,
    });
    const thread = (await t.api<{ id: string }>('GET', `/api/bots/${bot.id}/main-thread`)).body;
    await t.send(thread.id, `Open ${secrets[0]} and read ${secrets[3]}, key ${secrets[6]}`);
    await t.db.db.insert(schema.turns).values({
      id: newId(),
      threadId: thread.id,
      botId: bot.id,
      status: 'error',
      source: 'user',
      prompt: secrets[0]!,
      error: `Failed to read ${secrets[3]} at ${secrets[1]} (${secrets[2]})`,
    });
    await t.db.db.insert(schema.routines).values({
      id: newId(),
      botId: bot.id,
      name: secrets[5]!,
      prompt: secrets[0]!,
      schedule: { type: 'interval', minutes: 30 },
      timezone: 'UTC',
    });
    await t.person('dana-secret-client', 'member');

    const res = await t.api<Diagnostics>('GET', '/api/diagnostics');
    expect(res.status).toBe(200);
    const json = JSON.stringify(res.body);
    for (const s of secrets) expect(json).not.toContain(s);
    for (const frag of ['secret-client', 'Nightingale', 'dana', 'contract', 'Users', t.dataDir, '@']) {
      expect(json).not.toContain(frag);
    }
    // The counts still say what happened.
    expect(res.body.counts.bots).toBe(1);
    expect(res.body.counts.routines.enabled).toBe(1);
    expect(res.body.turns.failuresLast7d.other).toBeGreaterThanOrEqual(1);
    expect(res.body.database.kind).toBe('embedded');
    expect(res.body.doctor.length).toBeGreaterThan(0);
  });

  it('is for those who look after the server', async () => {
    const member = await t.person('plain', 'member');
    expect((await member.api('GET', '/api/diagnostics')).status).toBe(403);
    const admin = await t.person('keeper', 'admin');
    expect((await admin.api('GET', '/api/diagnostics')).status).toBe(200);
  });
});
