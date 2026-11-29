import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';
import {
  browsersFor,
  MAX_TURNS,
  MemoryGate,
  memoryFloor,
  readMemory,
  turnMemoryFor,
  turnsFor,
} from '../src/runtime/memory';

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

  it('finds a service’s own limit under its slice, where systemd puts it', () => {
    const m = readMemory(
      files({
        '/proc/meminfo': meminfo(8192, 6000),
        '/proc/self/cgroup': '0::/system.slice/leafbot.service\n',
        '/sys/fs/cgroup/system.slice/leafbot.service/memory.max': String(6 * GB),
        '/sys/fs/cgroup/system.slice/leafbot.service/memory.current': String(5 * GB),
        '/sys/fs/cgroup/system.slice/leafbot.service/memory.stat': 'inactive_file 0\n',
        '/sys/fs/cgroup/system.slice/memory.max': 'max\n',
      }),
    );
    expect(m).toEqual({ limitBytes: 6 * GB, availableBytes: GB });
  });

  it('takes the tightest limit on the way up, a slice’s over a roomier service’s', () => {
    const m = readMemory(
      files({
        '/proc/meminfo': meminfo(8192, 6000),
        '/proc/self/cgroup': '0::/leafbot.slice/leafbot.service\n',
        '/sys/fs/cgroup/leafbot.slice/leafbot.service/memory.max': String(6 * GB),
        '/sys/fs/cgroup/leafbot.slice/memory.max': String(3 * GB),
        '/sys/fs/cgroup/leafbot.slice/memory.current': String(GB),
      }),
    );
    expect(m).toEqual({ limitBytes: 3 * GB, availableBytes: 2 * GB });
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

  it('takes turns as smaller on a small server, so its three still fit', () => {
    // 1.5 GB less the server's own 768 MB leaves 768 MB: a third each.
    expect(turnMemoryFor(1.5 * GB)).toBe(256);
    expect(turnsFor(1.5 * GB, turnMemoryFor(1.5 * GB))).toBe(3);
    expect(turnMemoryFor(8 * GB)).toBe(600);
  });
});

describe('browsersFor', () => {
  it('opens as many browsers as turns fit with one each, never more than the turns', () => {
    // 6.6 GB less 768 MB, at 600 MB a turn and 350 MB a browser: six pairs.
    expect(browsersFor(6.6 * GB, 10)).toBe(6);
    expect(browsersFor(32 * GB, 16)).toBe(16);
  });

  it('keeps two on a small server', () => {
    expect(browsersFor(1.5 * GB, 3, 256)).toBe(2);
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
    expect(gate.admit(0)).not.toBeNull();
  });

  it('holds a turn back while the memory has no room for it above the floor', () => {
    const gate = new MemoryGate({ turnBytes: 600 * MB, read: room(0.9) });
    // 0.9 GB free, 0.4 GB kept as the floor of 8 GB: 600 MB does not fit.
    expect(memoryFloor(8 * GB)).toBeCloseTo(0.4 * GB);
    expect(gate.admit(1)).toBeNull();
  });

  it('counts turns that started a moment ago, which have not grown yet', () => {
    let now = 0;
    // 1.2 GB free above the 0.4 GB floor: room for two estimates of 600 MB, not three.
    const gate = new MemoryGate({ turnBytes: 600 * MB, read: room(1.6), now: () => now });
    expect(gate.admit(1)).not.toBeNull();
    expect(gate.admit(2)).not.toBeNull();
    expect(gate.admit(3)).toBeNull();
    // Once they have settled, the free memory shows what they took, and the estimate goes.
    now = 120_000;
    expect(gate.admit(3)).not.toBeNull();
  });

  it('gives the room back of a turn that did not start or ended before it settled', () => {
    const gate = new MemoryGate({ turnBytes: 600 * MB, read: room(1.6), now: () => 0 });
    const first = gate.admit(1);
    const second = gate.admit(2);
    expect(gate.admit(3)).toBeNull();
    first?.release();
    second?.release();
    expect(gate.admit(1)).not.toBeNull();
  });

  it('lets turns run when the memory cannot be read', () => {
    const gate = new MemoryGate({
      turnBytes: 600 * MB,
      read: () => {
        throw new Error('no /proc');
      },
    });
    expect(gate.admit(5)).not.toBeNull();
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
