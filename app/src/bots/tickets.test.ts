import { describe, expect, it, vi } from 'vitest';
import { openingTickets } from './tickets';

const asker = () => {
  let n = 0;
  return vi.fn(async () => `t${++n}`);
};

describe('the tickets a tunnel opens with', () => {
  it('asks for the proof’s ticket while WebRTC sets up, and uses each once', async () => {
    const ask = asker();
    const t = openingTickets(ask);
    expect(await t.forRelay()).toBe('t1');
    // The second is on its way before the proof asks.
    expect(ask).toHaveBeenCalledTimes(2);
    expect(await t.forProof()).toBe('t2');
    // A later proof asks afresh.
    expect(await t.forProof()).toBe('t3');
    expect(ask).toHaveBeenCalledTimes(3);
  });

  it('leaves a ticket that waited too long for a fresh one', async () => {
    const ask = asker();
    let clock = 0;
    const t = openingTickets(ask, () => clock);
    await t.forRelay();
    clock = 31_000;
    expect(await t.forProof()).toBe('t3');
  });

  it('asks again when asking ahead failed', async () => {
    const ask = vi
      .fn<() => Promise<string>>()
      .mockResolvedValueOnce('t1')
      .mockRejectedValueOnce(new Error('unreachable'))
      .mockResolvedValueOnce('t3');
    const t = openingTickets(ask);
    await t.forRelay();
    expect(await t.forProof()).toBe('t3');
  });
});
