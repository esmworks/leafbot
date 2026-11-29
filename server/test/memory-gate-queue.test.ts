import { afterEach, describe, expect, it } from 'vitest';
import type { Thread, TurnEvent } from '@leafbot/shared';
import { MemoryGate } from '../src/runtime/memory';
import { testServer, waitFor, type TestServer } from './helpers';

const GB = 1024 ** 3;

describe('turns held back for memory', () => {
  let t: TestServer;
  afterEach(async () => t?.dispose());

  it('waits while the server has no room, says why, and starts once a turn ends', async () => {
    t = await testServer({ maxConcurrentTurns: 3 });
    let free = 0;
    t.services.turns.gate = new MemoryGate({
      turnBytes: 600 * 1024 * 1024,
      read: () => ({ limitBytes: 8 * GB, availableBytes: free }),
    });
    const events: TurnEvent[] = [];
    t.services.ctx.bus.on('turn', (e) => events.push(e));
    const bot = await t.bot();
    const a = (await t.api<Thread>('POST', `/api/bots/${bot.id}/threads`, {})).body;
    const b = (await t.api<Thread>('POST', `/api/bots/${bot.id}/threads`, {})).body;

    // The first turn runs whatever the memory says, so a full machine still works its queue.
    await t.send(a.id, '[bekle:300] first');
    await waitFor(async () => t.services.turns.isRunning(a.id));
    await t.send(b.id, 'second');
    await waitFor(async () => t.services.turns.heldForMemory().has(b.id));
    expect(t.services.turns.isRunning(b.id)).toBe(false);
    await waitFor(async () =>
      events.some((e) => e.threadId === b.id && e.state === 'queued' && e.held === 'memory'),
    );

    // The room comes back when the first turn ends; its end wakes the queue.
    free = 8 * GB;
    await t.services.turns.idle();
    expect(t.engine.requests.map((r) => r.prompt)).toEqual(['[bekle:300] first', 'second']);
    expect(t.services.turns.heldForMemory().size).toBe(0);
  });

  it('starts only one of the waiting turns when the room has not come back', async () => {
    t = await testServer({ maxConcurrentTurns: 3 });
    t.services.turns.gate = new MemoryGate({
      turnBytes: 600 * 1024 * 1024,
      read: () => ({ limitBytes: 8 * GB, availableBytes: 0 }),
    });
    const bot = await t.bot();
    const thread = async () => (await t.api<Thread>('POST', `/api/bots/${bot.id}/threads`, {})).body;
    const a = await thread();
    const b = await thread();
    const c = await thread();

    await t.send(a.id, '[bekle:200] first');
    await waitFor(async () => t.services.turns.isRunning(a.id));
    await t.send(b.id, '[bekle:300] second');
    await t.send(c.id, 'third');
    await waitFor(async () => t.services.turns.heldForMemory().size === 2);

    // The first turn's end lets one through, the one waiting longest; the other keeps waiting.
    await waitFor(async () => t.services.turns.isRunning(b.id));
    expect(t.services.turns.isRunning(c.id)).toBe(false);
    expect([...t.services.turns.heldForMemory().keys()]).toEqual([c.id]);
  });
});
