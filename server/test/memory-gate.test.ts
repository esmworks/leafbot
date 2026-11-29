import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';
import { MAX_TURNS, MemoryGate, memoryFloor, readMemory, turnsFor } from '../src/runtime/memory';

const MB = 1024 * 1024;
const GB = 1024 * MB;

/** A /proc and /sys made of the given files; a missing one reads as absent. */
const files = (map: Record<string, string>) => (path: string) => map[path] ?? null;

const meminfo = (totalMb: number, freeMb: number) =>
  `MemTotal:       ${totalMb * 1024} kB\nMemFree:          1000 kB\nMemAvailable:   ${freeMb * 1024} kB\n`;

describe('readMemory', () => {
  it('reads the machine when no cgroup limit is set', () => {
    const m = readMemory(
      files({ '/proc/meminfo': meminfo(8192, 6000), '/sys/fs/cgroup/memory.max': 'max\n' }),
    );
    expect(m).toEqual({ limitBytes: 8192 * MB, availableBytes: 6000 * MB });
  });

  it('narrows to a container limit and counts the inactive file cache as free', () => {
    const m = readMemory(
      files({
        '/proc/meminfo': meminfo(8192, 6000),
        '/sys/fs/cgroup/memory.max': String(4 * GB),
        '/sys/fs/cgroup/memory.current': String(3 * GB),
        '/sys/fs/cgroup/memory.stat': `anon ${2 * GB}\ninactive_file ${GB}\nactive_file 1000\n`,
      }),
    );
    // 3 GB counted against the limit, of which 1 GB is cache the kernel takes back first.
    expect(m).toEqual({ limitBytes: 4 * GB, availableBytes: 2 * GB });
  });

  it('never reports more free than the machine has, however roomy the container', () => {
    const m = readMemory(
      files({
        '/proc/meminfo': meminfo(8192, 500),
        '/sys/fs/cgroup/memory.max': String(6 * GB),
        '/sys/fs/cgroup/memory.current': String(GB),
        '/sys/fs/cgroup/memory.stat': 'inactive_file 0\n',
      }),
    );
    expect(m.availableBytes).toBe(500 * MB);
  });
});

describe('turnsFor', () => {
  it('keeps the old three on a small server', () => {
    expect(turnsFor(1.5 * GB)).toBe(3);
    expect(turnsFor(2 * GB)).toBe(3);
  });

  it('grows with the memory the server may use', () => {
    expect(turnsFor(3.3 * GB)).toBe(4);
    expect(turnsFor(7 * GB)).toBe(10);
  });

  it('stops at the most a person’s AI account can carry anyway', () => {
    expect(turnsFor(32 * GB)).toBe(MAX_TURNS);
  });

  it('follows a turn size set for the server', () => {
    expect(turnsFor(7 * GB, 1200)).toBe(5);
  });
});

describe('MemoryGate', () => {
  const room =
    (freeGb: number, limitGb = 8) =>
    () => ({
      limitBytes: limitGb * GB,
      availableBytes: freeGb * GB,
    });

  it('always lets the first turn run, even with no room', () => {
    const gate = new MemoryGate({ turnBytes: 600 * MB, read: room(0) });
    expect(gate.admit(0)).toBe(true);
  });

  it('holds a turn back while the memory has no room for it above the floor', () => {
    const gate = new MemoryGate({ turnBytes: 600 * MB, read: room(1) });
    // 1 GB free, 0.8 GB kept as the floor of 8 GB: 600 MB does not fit.
    expect(memoryFloor(8 * GB)).toBeCloseTo(0.8 * GB);
    expect(gate.admit(1)).toBe(false);
  });

  it('counts turns that started a moment ago, which have not grown yet', () => {
    let now = 0;
    // 1.6 GB free above the 0.8 GB floor: room for two estimates of 600 MB, not three.
    const gate = new MemoryGate({ turnBytes: 600 * MB, read: room(2.4), now: () => now });
    expect(gate.admit(1)).toBe(true);
    expect(gate.admit(2)).toBe(true);
    expect(gate.admit(3)).toBe(false);
    // Once they have settled, the free memory shows what they took, and the estimate goes.
    now = 120_000;
    expect(gate.admit(3)).toBe(true);
  });

  it('lets turns run when the memory cannot be read', () => {
    const gate = new MemoryGate({
      turnBytes: 600 * MB,
      read: () => {
        throw new Error('no /proc');
      },
    });
    expect(gate.admit(5)).toBe(true);
  });
});

describe('sizing in the config', () => {
  it('keeps three turns and no gate on the person’s own computer', () => {
    const c = loadConfig({}, { onUserComputer: true, engine: 'claude' });
    expect(c.maxConcurrentTurns).toBe(3);
    expect(c.maxBrowsers).toBe(3);
    expect(c.memoryGate).toBe(false);
  });

  it('takes a number set in the environment over the machine’s', () => {
    const c = loadConfig({ LEAFBOT_MAX_TURNS: '7', LEAFBOT_MAX_BROWSERS: '2' }, { onUserComputer: false });
    expect(c.maxConcurrentTurns).toBe(7);
    expect(c.maxBrowsers).toBe(2);
  });

  it('reads a blank value, as compose passes an unset one, as unset', () => {
    const c = loadConfig({ LEAFBOT_MAX_TURNS: '', LEAFBOT_TURN_MEMORY_MB: '' }, { onUserComputer: true });
    expect(c.maxConcurrentTurns).toBe(3);
    expect(c.turnMemoryMb).toBe(600);
  });

  it('turns the gate on only for a Linux server of its own that runs real engines', () => {
    const server = loadConfig({}, { onUserComputer: false, engine: 'claude' });
    expect(server.memoryGate).toBe(process.platform === 'linux');
    expect(loadConfig({}, { onUserComputer: false, engine: 'fake' }).memoryGate).toBe(false);
    expect(
      loadConfig({ LEAFBOT_MEMORY_GATE: '0' }, { onUserComputer: false, engine: 'claude' }).memoryGate,
    ).toBe(false);
  });
});
