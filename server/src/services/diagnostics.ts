import { arch, cpus, loadavg, platform, release } from 'node:os';
import type { AcpAgentState, Diagnostics, ServerInfo, TurnCounts } from '@leafbot/shared';
import { AI_KINDS, FAILURE_KINDS } from '@leafbot/shared';
import { and, count, eq, gte, sql } from 'drizzle-orm';
import { schema } from '../db';
import type { AccountHostState } from '../tunnel/host';
import { buildDiagnostics, failureKind, sizeClass } from '../diagnostics';
import type { Services } from './index';

const DAY_MS = 24 * 60 * 60 * 1000;
/** The most failed turns read to sort them into kinds; the rest of a flood adds nothing. */
const FAILED_READ = 2000;
const MB = 1024 * 1024;

/** What only the app's wiring knows; everything else is read from the services. */
export interface DiagnosticsSources {
  info: ServerInfo;
  account: AccountHostState;
  agents: AcpAgentState[];
  version: string;
}

const emptyTurns = (): TurnCounts => ({ queued: 0, running: 0, done: 0, error: 0, interrupted: 0 });

/** Gathers the diagnostics of this server: aggregates only, then scrubbed (see `buildDiagnostics`). */
export async function gatherDiagnostics(s: Services, src: DiagnosticsSources): Promise<Diagnostics> {
  const db = s.ctx.db;
  const now = Date.now();
  const since = (ms: number) => new Date(now - ms);

  const grouped = async <K extends string>(
    rows: Promise<{ key: K | null; n: number }[]>,
  ): Promise<Record<string, number>> =>
    Object.fromEntries((await rows).map((r) => [r.key ?? 'none', Number(r.n)]));
  const one = async (q: Promise<{ n: number }[]>) => Number((await q)[0]?.n ?? 0);

  const turnsSince = async (ms: number): Promise<TurnCounts> => {
    const out = emptyTurns();
    const rows = await db
      .select({ key: schema.turns.status, n: count() })
      .from(schema.turns)
      .where(gte(schema.turns.createdAt, since(ms)))
      .groupBy(schema.turns.status);
    for (const r of rows) out[r.key] = Number(r.n);
    return out;
  };

  const failed = await db
    .select({ error: schema.turns.error })
    .from(schema.turns)
    .where(and(eq(schema.turns.status, 'error'), gte(schema.turns.createdAt, since(7 * DAY_MS))))
    .limit(FAILED_READ);
  const failures: Record<string, number> = Object.fromEntries(FAILURE_KINDS.map((k) => [k, 0]));
  for (const f of failed) failures[failureKind(f.error)]!++;

  const bytes = await db
    .execute(sql`select pg_database_size(current_database())::float8 as n`)
    .then((r) => Number(((r as { rows?: { n: number }[] }).rows ?? (r as unknown as { n: number }[]))[0]?.n))
    .catch(() => null);

  const providers = await s.keys.list();
  const accounts = await grouped(
    db
      .select({ key: schema.aiAccounts.provider, n: count() })
      .from(schema.aiAccounts)
      .groupBy(schema.aiAccounts.provider),
  );
  const services = await s.ai.all();
  const mem = process.memoryUsage();
  const up = process.uptime();
  const cpu = process.cpuUsage();
  const doctor = await s.doctor.check();
  const link = src.account;
  const info = src.info;

  const mb = (n: number) => Math.round((n / MB) * 10) / 10;
  return buildDiagnostics({
    createdAt: new Date(now).toISOString(),
    app: { version: src.version, build: info.buildId ? info.buildId.slice(0, 12) : null },
    system: {
      os: platform(),
      osRelease: release(),
      arch: arch(),
      node: process.version,
      cpus: cpus().length,
    },
    database: { kind: s.ctx.config.databaseUrl ? 'external' : 'embedded', size: sizeClass(bytes) },
    capabilities: {
      claude: { status: info.claude.status, auth: info.claude.auth ?? null },
      shellSandbox: { status: info.shellSandbox.status, reason: info.shellSandbox.reason ?? null },
      browser: { status: info.browser.status, window: info.browser.window ?? null },
      computer: { status: info.computer.status },
      egress: info.egress ? { enabled: info.egress.enabled, connected: info.egress.connected } : null,
      accountLink: { linked: link.linked, running: link.running, webrtc: link.linked && !link.noWebRtc },
      publicAddressSet: !!info.publicUrl,
      onPersonComputer: s.ctx.config.onUserComputer,
    },
    ai: {
      botsByEngine: await grouped(
        db.select({ key: schema.bots.engine, n: count() }).from(schema.bots).groupBy(schema.bots.engine),
      ),
      providers: providers.filter((p) => p.configured && !p.custom).map((p) => p.id),
      customProviders: providers.filter((p) => p.custom).length,
      accountsByProvider: accounts,
      services: Object.fromEntries(AI_KINDS.map((k) => [k, services[k].source])),
    },
    codingAgents: src.agents
      .filter((a) => a.installed)
      .map((a) => ({ id: a.id, version: a.version ?? null })),
    counts: {
      bots: await one(db.select({ n: count() }).from(schema.bots)),
      people: await one(db.select({ n: count() }).from(schema.users)),
      peopleByRole: await grouped(
        db.select({ key: schema.users.role, n: count() }).from(schema.users).groupBy(schema.users.role),
      ),
      conversations: await one(db.select({ n: count() }).from(schema.threads)),
      messages: await one(db.select({ n: count() }).from(schema.messages)),
      routines: {
        enabled: await one(
          db.select({ n: count() }).from(schema.routines).where(eq(schema.routines.enabled, true)),
        ),
        disabled: await one(
          db.select({ n: count() }).from(schema.routines).where(eq(schema.routines.enabled, false)),
        ),
      },
    },
    turns: {
      last24h: await turnsSince(DAY_MS),
      last7d: await turnsSince(7 * DAY_MS),
      failuresLast7d: failures,
    },
    queue: {
      queuedTurns: await one(
        db.select({ n: count() }).from(schema.turns).where(eq(schema.turns.status, 'queued')),
      ),
      runningTurns: await one(
        db.select({ n: count() }).from(schema.turns).where(eq(schema.turns.status, 'running')),
      ),
      pendingApprovals: await one(
        db.select({ n: count() }).from(schema.approvals).where(eq(schema.approvals.status, 'pending')),
      ),
    },
    doctor: doctor.checks.map((c) => ({ id: c.id, status: c.status })),
    process: {
      uptimeSeconds: Math.round(up),
      rssMb: mb(mem.rss),
      heapUsedMb: mb(mem.heapUsed),
      heapTotalMb: mb(mem.heapTotal),
      cpuPercentSinceStart: up > 0 ? Math.round(((cpu.user + cpu.system) / 1e6 / up) * 1000) / 10 : 0,
      loadAverage1m: Math.round(loadavg()[0]! * 100) / 100,
    },
  });
}
