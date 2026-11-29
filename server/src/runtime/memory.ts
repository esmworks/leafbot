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
 * The cgroup directories this process is limited by, its own first and the root last. Inside a
 * container the process sees its own cgroup as the root; a systemd service sees the machine's
 * tree, where its own limit (`MemoryMax`) sits under its slice, not at the top.
 */
function cgroupDirs(read: Read): string[] {
  const own = read('/proc/self/cgroup');
  let path = ((own && /^0::(\/.*)$/m.exec(own)?.[1]) || '/').replace(/\/+$/, '');
  const dirs: string[] = [];
  for (;;) {
    dirs.push(`/sys/fs/cgroup${path}`);
    if (!path) return dirs;
    path = path.slice(0, path.lastIndexOf('/'));
  }
}

/**
 * Reads the memory from Linux's own files, or from Node's counts elsewhere. /proc/meminfo is the
 * whole machine's even inside a container, so a cgroup v2 limit below it (a container's
 * `mem_limit`, a service's `MemoryMax` or its slice's) narrows both numbers; the tightest one
 * along the way up counts. The cgroup counts the file cache it holds as used, though the kernel
 * reclaims the inactive part before it kills anything; counted as used, a warm server would look
 * full and hold its turns back for nothing.
 */
export function readMemory(read: Read = readText): MemoryReading {
  const info = read('/proc/meminfo');
  const hostTotal = (info ? meminfo(info, 'MemTotal') : null) ?? totalmem();
  const hostFree = (info ? meminfo(info, 'MemAvailable') : null) ?? freemem();
  let reading: MemoryReading = { limitBytes: hostTotal, availableBytes: hostFree };
  for (const dir of cgroupDirs(read)) {
    const limit = number(read(`${dir}/memory.max`));
    if (limit === null || limit >= reading.limitBytes) continue;
    const current = number(read(`${dir}/memory.current`)) ?? 0;
    const stat = read(`${dir}/memory.stat`) ?? '';
    const inactive = Number(/^inactive_file (\d+)$/m.exec(stat)?.[1] ?? 0);
    const used = Math.max(0, current - inactive);
    reading = { limitBytes: limit, availableBytes: Math.max(0, Math.min(hostFree, limit - used)) };
  }
  return reading;
}

/**
 * What one turn's engine is taken to need until the machine says otherwise: the Claude Code
 * process, the tools it starts and their sandboxes. An estimate, not a measurement; a server that
 * finds its turns larger or smaller sets LEAFBOT_TURN_MEMORY_MB.
 */
export const TURN_MEMORY_MB = 600;
/** The least a turn is taken to need, however small the server. */
const MIN_TURN_MEMORY_MB = 256;
/** One bot's browser with a few tabs open. */
const BROWSER_MEMORY_MB = 350;
/** The server itself, its embedded database and the cache it keeps, before any turn runs. */
const BASE_MEMORY_MB = 768;
/** Below the old fixed number a small server would run fewer turns than before; the gate guards it. */
const MIN_TURNS = 3;
/** Past this, a person's AI account limits the work long before the machine does. */
export const MAX_TURNS = 16;

const roomMb = (limitBytes: number) => limitBytes / MB - BASE_MEMORY_MB;

/**
 * What one turn is taken to need on a server with this much memory. On a small one the full
 * estimate would leave room for one turn where three ran before; there the estimate shrinks to a
 * third of the room, and the gate, which watches what the turns really take, holds back the ones
 * that do not fit.
 */
export function turnMemoryFor(limitBytes: number): number {
  const share = Math.floor(roomMb(limitBytes) / MIN_TURNS);
  return Math.min(TURN_MEMORY_MB, Math.max(MIN_TURN_MEMORY_MB, share));
}

/** Turns that may run at once on a server with this much memory of its own. */
export function turnsFor(limitBytes: number, turnMemoryMb = TURN_MEMORY_MB): number {
  const fit = Math.floor(roomMb(limitBytes) / turnMemoryMb);
  return Math.min(MAX_TURNS, Math.max(MIN_TURNS, fit));
}

/**
 * Browsers that may be open at once. A turn takes a browser after it started, past the gate, so
 * their number is held to the turns that fit with a browser each; the turns beyond it work
 * without one or wait for one to close.
 */
export function browsersFor(limitBytes: number, turns: number, turnMemoryMb = TURN_MEMORY_MB): number {
  const fit = Math.floor(roomMb(limitBytes) / (turnMemoryMb + BROWSER_MEMORY_MB));
  return Math.min(turns, Math.max(2, fit));
}

/** Memory kept free under every turn, for the kernel and the server's own swings. */
export const memoryFloor = (limitBytes: number) => Math.max(128 * MB, limitBytes * 0.05);
/**
 * A started turn's process takes a while to grow to its size, and the free memory does not show
 * it yet: until then, its estimate counts against the room.
 */
const SETTLE_MS = 90_000;

/** The room a started turn holds in the gate until it settles; given back when it ends sooner. */
export interface Seat {
  release(): void;
}

/**
 * Lets a new turn start only while the memory holds one more besides the turns that started a
 * moment ago. A machine without swap that runs out does not fail cleanly: it reclaims pages until
 * it stops answering, and in a container the kernel kills a turn's process outright. A turn that
 * does not fit waits in the queue; one turn always runs, so a small or busy machine still works
 * through its queue.
 */
export class MemoryGate {
  private started: { at: number }[] = [];

  constructor(
    private opts: {
      turnBytes: number;
      read?: () => MemoryReading | null;
      now?: () => number;
    },
  ) {}

  /**
   * A seat for one more turn now, with `running` turns (and other engine runs) under way, or null
   * when the memory has no room for it. The seat holds the turn's room until the free memory shows
   * it; release it when the turn does not start after all, or ends.
   */
  admit(running: number): Seat | null {
    const now = (this.opts.now ?? Date.now)();
    this.started = this.started.filter((s) => now - s.at < SETTLE_MS);
    if (running > 0) {
      let m: MemoryReading | null;
      try {
        m = (this.opts.read ?? readMemory)();
      } catch {
        m = null;
      }
      if (m) {
        const need = this.opts.turnBytes * (1 + this.started.length);
        if (m.availableBytes - memoryFloor(m.limitBytes) < need) return null;
      }
    }
    const seat = { at: now };
    this.started.push(seat);
    return {
      release: () => {
        this.started = this.started.filter((s) => s !== seat);
      },
    };
  }
}
