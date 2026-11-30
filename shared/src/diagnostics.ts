import type { DoctorCheckId } from './schemas.js';

/** How big the database is, in steps coarse enough not to tell a person's usage apart. */
export type DatabaseSize = 'under-10mb' | '10-100mb' | '100mb-1gb' | 'over-1gb' | 'unknown';

/** Why a turn failed, as one of a few kinds; the failure's own text is never kept. */
export const FAILURE_KINDS = [
  'usage-limit',
  'signed-out',
  'timeout',
  'network',
  'stalled',
  'tool',
  'other',
] as const;
export type FailureKind = (typeof FAILURE_KINDS)[number];

/** Turns by how they stand or ended, over a period. */
export interface TurnCounts {
  queued: number;
  running: number;
  done: number;
  error: number;
  interrupted: number;
}

/**
 * What a person can attach to a bug report: counts, versions, states and booleans only. It holds
 * no conversation text, names, addresses, paths, addresses of machines or secrets; a last pass
 * removes any string that looks like one (`scrubbed` counts them).
 */
export interface Diagnostics {
  format: 1;
  createdAt: string;
  app: { version: string; build: string | null };
  system: { os: string; osRelease: string; arch: string; node: string; cpus: number };
  database: { kind: 'embedded' | 'external'; size: DatabaseSize };
  capabilities: {
    claude: { status: string; auth: string | null };
    shellSandbox: { status: string; reason: string | null };
    browser: { status: string; window: boolean | null };
    computer: { status: string };
    egress: { enabled: boolean; connected: boolean } | null;
    accountLink: { linked: boolean; running: boolean; webrtc: boolean };
    publicAddressSet: boolean;
    onPersonComputer: boolean;
  };
  ai: {
    /** Bots by the engine they run on. */
    botsByEngine: Record<string, number>;
    /** Providers with a key or sign-in, by kind; custom endpoints are only counted. */
    providers: string[];
    customProviders: number;
    /** Accounts by provider. */
    accountsByProvider: Record<string, number>;
    /** Where each service (images, speech, ...) gets its model from: settings, env or none. */
    services: Record<string, string>;
  };
  codingAgents: { id: string; version: string | null }[];
  counts: {
    bots: number;
    people: number;
    peopleByRole: Record<string, number>;
    conversations: number;
    messages: number;
    routines: { enabled: number; disabled: number };
  };
  turns: {
    last24h: TurnCounts;
    last7d: TurnCounts;
    failuresLast7d: Record<string, number>;
  };
  queue: { queuedTurns: number; runningTurns: number; pendingApprovals: number };
  doctor: { id: DoctorCheckId; status: string }[];
  process: {
    uptimeSeconds: number;
    rssMb: number;
    heapUsedMb: number;
    heapTotalMb: number;
    cpuPercentSinceStart: number;
    loadAverage1m: number;
  };
  /** How many strings the last pass removed for looking like a path, address or secret. */
  scrubbed: number;
}
