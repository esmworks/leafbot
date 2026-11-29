import { readFileSync } from 'node:fs';
import { freemem, totalmem } from 'node:os';

const MB = 1024 * 1024;

/** The memory this server may use and how much of it is free now. */
export interface MemoryReading {
  /** The smaller of the machine's memory and the limit of the container or service it runs in. */
  limitBytes: number;
  /** Free for a new process now, counting the file cache the kernel takes back first as free. */
  availableBytes: number;
}

type Read = (path: string) => string | null;

const readText: Read = (path) => {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
};

/** A `Key:  123 kB` line of /proc/meminfo, in bytes. */
function meminfo(text: string, key: string): number | null {
  const m = new RegExp(`^${key}:\\s+(\\d+) kB$`, 'm').exec(text);
  return m ? Number(m[1]) * 1024 : null;
}

function number(text: string | null): number | null {
  const n = text === null ? NaN : Number(text.trim());
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/**
 * Reads the memory from Linux's own files, or from Node's counts elsewhere. /proc/meminfo is the
 * whole machine's even inside a container, so a cgroup v2 limit below it (a container's
 * `mem_limit`, a service's `MemoryMax`) narrows both numbers. The cgroup counts the file cache it
 * holds as used, though the kernel reclaims the inactive part before it kills anything; counted
 * as used, a warm server would look full and hold its turns back for nothing.
 */
export function readMemory(read: Read = readText): MemoryReading {
  const info = read('/proc/meminfo');
  const hostTotal = (info ? meminfo(info, 'MemTotal') : null) ?? totalmem();
  const hostFree = (info ? meminfo(info, 'MemAvailable') : null) ?? freemem();
  const limit = number(read('/sys/fs/cgroup/memory.max'));
  if (limit === null || limit >= hostTotal) return { limitBytes: hostTotal, availableBytes: hostFree };
  const current = number(read('/sys/fs/cgroup/memory.current')) ?? 0;
  const stat = read('/sys/fs/cgroup/memory.stat') ?? '';
  const inactive = Number(/^inactive_file (\d+)$/m.exec(stat)?.[1] ?? 0);
  const used = Math.max(0, current - inactive);
  return { limitBytes: limit, availableBytes: Math.max(0, Math.min(hostFree, limit - used)) };
}

/**
 * What one turn's engine is taken to need until the machine says otherwise: the Claude Code
 * process, the tools it starts and their sandboxes. An estimate, not a measurement; a server that
 * finds its turns larger or smaller sets LEAFBOT_TURN_MEMORY_MB.
 */
export const TURN_MEMORY_MB = 600;
/** The server itself, its embedded database and the cache it keeps, before any turn runs. */
const BASE_MEMORY_MB = 768;
/** Below the old fixed number a small server would run fewer turns than before; the gate guards it. */
const MIN_TURNS = 3;
/** Past this, a person's AI account limits the work long before the machine does. */
export const MAX_TURNS = 16;

/** Turns that may run at once on a server with this much memory of its own. */
export function turnsFor(limitBytes: number, turnMemoryMb = TURN_MEMORY_MB): number {
  const fit = Math.floor((limitBytes / MB - BASE_MEMORY_MB) / turnMemoryMb);
  return Math.min(MAX_TURNS, Math.max(MIN_TURNS, fit));
}

/** Memory kept free under every turn, for the server, the browsers and the cache. */
export const memoryFloor = (limitBytes: number) => Math.max(320 * MB, limitBytes * 0.1);
/**
 * A started turn's process takes a while to grow to its size, and the free memory does not show
 * it yet: until then, its estimate counts against the room.
 */
const SETTLE_MS = 90_000;

/**
 * Lets a new turn start only while the memory holds one more besides the turns that started a
 * moment ago. A machine without swap that runs out does not fail cleanly: it reclaims pages until
 * it stops answering, and in a container the kernel kills a turn's process outright. A turn that
 * does not fit waits in the queue; one turn always runs, so a small or busy machine still works
 * through its queue.
 */
export class MemoryGate {
  private started: number[] = [];

  constructor(
    private opts: {
      turnBytes: number;
      read?: () => MemoryReading | null;
      now?: () => number;
    },
  ) {}

  /** Whether one more turn may start now with `running` turns under way; a yes reserves its room. */
  admit(running: number): boolean {
    const now = (this.opts.now ?? Date.now)();
    this.started = this.started.filter((at) => now - at < SETTLE_MS);
    if (running > 0) {
      let m: MemoryReading | null;
      try {
        m = (this.opts.read ?? readMemory)();
      } catch {
        m = null;
      }
      if (m) {
        const need = this.opts.turnBytes * (1 + this.started.length);
        if (m.availableBytes - memoryFloor(m.limitBytes) < need) return false;
      }
    }
    this.started.push(now);
    return true;
  }
}
