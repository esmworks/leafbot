import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IceRecovery, type RestartOptions } from './restart';

/** An attempt the test settles by hand. */
function attempts() {
  const calls: { signal: AbortSignal; ok: () => void; fail: (e?: unknown) => void }[] = [];
  return {
    calls,
    attempt: (signal: AbortSignal) =>
      new Promise<void>((ok, fail) =>
        calls.push({ signal, ok: () => ok(), fail: (e) => fail(e ?? new Error('no')) }),
      ),
  };
}

function recovery(extra: Partial<RestartOptions> = {}) {
  const a = attempts();
  const giveUp = vi.fn();
  const r = new IceRecovery({
    attempt: a.attempt,
    giveUp,
    graceMs: 4000,
    windowMs: 15_000,
    settleMs: 1000,
    maxRestarts: 10,
    ...extra,
  });
  return { r, a, giveUp };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('IceRecovery', () => {
  it('gives a disconnected connection a grace before restarting it', async () => {
    const { r, a } = recovery();
    r.state('connected');
    r.state('disconnected');
    expect(r.recovering).toBe(true);
    await vi.advanceTimersByTimeAsync(3999);
    expect(a.calls.length).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(a.calls.length).toBe(1);
    expect(r.restarts).toBe(1);
  });

  it('does not restart one that comes back by itself within the grace', async () => {
    const { r, a } = recovery();
    r.state('disconnected');
    await vi.advanceTimersByTimeAsync(2000);
    r.state('connected');
    expect(r.recovering).toBe(false);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(a.calls.length).toBe(0);
  });

  it('restarts a failed connection at once', () => {
    const { r, a } = recovery();
    r.state('failed');
    expect(a.calls.length).toBe(1);
  });

  it('makes one restart of a burst of network changes, once they settle', async () => {
    const { r, a } = recovery();
    r.state('disconnected');
    r.networkChanged();
    r.networkChanged();
    r.networkChanged();
    await vi.advanceTimersByTimeAsync(1000);
    expect(a.calls.length).toBe(1);
    // Not again while it runs.
    r.networkChanged();
    r.state('disconnected');
    await vi.advanceTimersByTimeAsync(5000);
    expect(a.calls.length).toBe(1);
  });

  it('leaves a healthy connection alone after a network change, and restarts one that broke', async () => {
    const { r, a } = recovery();
    r.state('connected');
    r.networkChanged();
    await vi.advanceTimersByTimeAsync(2000);
    expect(a.calls.length).toBe(0);
    expect(r.recovering).toBe(false);

    r.networkChanged();
    r.state('disconnected');
    await vi.advanceTimersByTimeAsync(1000);
    expect(a.calls.length).toBe(1);
  });

  it('goes back to waiting for the next drop once a restart brought the connection back', async () => {
    const { r, a, giveUp } = recovery();
    r.state('failed');
    r.state('connected');
    a.calls[0]!.ok();
    await vi.advanceTimersByTimeAsync(0);
    expect(r.recovering).toBe(false);
    r.state('disconnected');
    await vi.advanceTimersByTimeAsync(4000);
    expect(a.calls.length).toBe(2);
    expect(giveUp).not.toHaveBeenCalled();
  });

  it('gives up when a restart is refused', async () => {
    const { r, a, giveUp } = recovery();
    r.state('failed');
    a.calls[0]!.fail();
    await vi.advanceTimersByTimeAsync(0);
    expect(giveUp).toHaveBeenCalledTimes(1);
    expect(r.recovering).toBe(false);
    // Over: nothing starts again.
    r.state('failed');
    r.networkChanged();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(a.calls.length).toBe(1);
  });

  it('gives up, and stops the attempt, when the window ends without the connection back', async () => {
    const { r, a, giveUp } = recovery();
    r.state('failed');
    await vi.advanceTimersByTimeAsync(14_999);
    expect(giveUp).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(giveUp).toHaveBeenCalledTimes(1);
    expect(a.calls[0]!.signal.aborted).toBe(true);
  });

  it('allows ten restarts to a connection and then gives up instead of an eleventh', async () => {
    const { r, a, giveUp } = recovery();
    for (let i = 0; i < 10; i++) {
      r.state('failed');
      expect(a.calls.length).toBe(i + 1);
      r.state('connected');
      a.calls[i]!.ok();
      await vi.advanceTimersByTimeAsync(0);
      expect(giveUp).not.toHaveBeenCalled();
    }
    expect(r.restarts).toBe(10);
    r.state('failed');
    expect(a.calls.length).toBe(10);
    expect(giveUp).toHaveBeenCalledTimes(1);
  });

  it('counts a restart that failed against the budget as well', async () => {
    const { r, a, giveUp } = recovery({ maxRestarts: 1 });
    r.state('failed');
    r.state('connected');
    a.calls[0]!.ok();
    await vi.advanceTimersByTimeAsync(0);
    r.state('disconnected');
    await vi.advanceTimersByTimeAsync(4000);
    expect(a.calls.length).toBe(1);
    expect(giveUp).toHaveBeenCalledTimes(1);
  });

  it('starts again at once when the path broke while the restart finished', async () => {
    const { r, a } = recovery();
    r.state('failed');
    a.calls[0]!.ok();
    await vi.advanceTimersByTimeAsync(0);
    // Still failed when the attempt returned.
    expect(a.calls.length).toBe(2);
  });

  it('ends quietly when the connection closes', async () => {
    const { r, a, giveUp } = recovery();
    r.state('failed');
    r.state('closed');
    expect(a.calls[0]!.signal.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(giveUp).not.toHaveBeenCalled();
    r.state('failed');
    expect(a.calls.length).toBe(1);
  });
});
