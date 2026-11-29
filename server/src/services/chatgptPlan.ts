import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import type { PlanWindow } from '@leafbot/shared';
import { onPath, shellPath } from '../engine/acp';

/**
 * The usage windows of a ChatGPT plan, as the Codex command-line tool reports them for the
 * person's own login. The tool's app server answers `account/rateLimits/read` over stdio; that is
 * the tool's own, documented way to tell a client how much of the plan is left. Every field is
 * optional: an answer of another shape gives fewer windows, never an error.
 */

const FIVE_HOURS_MIN = 300;
const WEEK_MIN = 10_080;
/** How long the tool may take to answer before it is stopped. */
const READ_TIMEOUT_MS = 5000;

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** The window's kind from its length: the known two by name, any other by its minutes. */
export function chatgptKind(minutes: number | null, fallback: 'five_hour' | 'seven_day'): string {
  if (minutes === null || minutes <= 0) return fallback;
  if (Math.abs(minutes - FIVE_HOURS_MIN) <= 5) return 'five_hour';
  if (Math.abs(minutes - WEEK_MIN) <= 60) return 'seven_day';
  return `minutes:${Math.round(minutes)}`;
}

function windowOf(raw: unknown, fallback: 'five_hour' | 'seven_day'): PlanWindow | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const percent = num(o.usedPercent);
  if (percent === null) return null;
  const at = num(o.resetsAt);
  const resets = at !== null && at > 0 ? new Date(at * 1000) : null;
  return {
    provider: 'chatgpt',
    kind: chatgptKind(num(o.windowDurationMins), fallback),
    used: Math.min(1, Math.max(0, percent / 100)),
    resetsAt: resets && Number.isFinite(resets.getTime()) ? resets.toISOString() : null,
  };
}

/**
 * The windows of an `account/rateLimits/read` answer: the `codex` bucket when the answer has
 * buckets by id, else the single `rateLimits` view. `resetsAt` is in seconds since 1970.
 */
export function chatgptWindowsFromAnswer(raw: unknown): PlanWindow[] {
  if (!raw || typeof raw !== 'object') return [];
  const a = raw as { rateLimits?: unknown; rateLimitsByLimitId?: unknown };
  const byId =
    a.rateLimitsByLimitId && typeof a.rateLimitsByLimitId === 'object'
      ? (a.rateLimitsByLimitId as Record<string, unknown>).codex
      : undefined;
  const snapshot = byId && typeof byId === 'object' ? byId : a.rateLimits;
  if (!snapshot || typeof snapshot !== 'object') return [];
  const s = snapshot as { primary?: unknown; secondary?: unknown };
  return [windowOf(s.primary, 'five_hour'), windowOf(s.secondary, 'seven_day')].filter(
    (w): w is PlanWindow => w !== null,
  );
}

/** What the tool is started with: its own login folder and what a command needs, no secrets of ours. */
function toolEnv(env: NodeJS.ProcessEnv, path: string): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { PATH: path };
  for (const k of ['HOME', 'USER', 'LOGNAME', 'TMPDIR', 'LANG', 'SHELL', 'TZ', 'CODEX_HOME']) {
    if (env[k] !== undefined) out[k] = env[k];
  }
  return out;
}

export interface CodexReadOptions {
  /** Starts the tool; replaceable in tests. */
  spawnFn?: (command: string, args: string[], env: NodeJS.ProcessEnv) => ChildProcessWithoutNullStreams;
  /** Whether the tool is installed, given the PATH; replaceable in tests. */
  installed?: (command: string, path: string) => Promise<boolean>;
  path?: string;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}

/**
 * Asks the Codex tool, signed in as the person, for the plan's usage windows: start its app
 * server, greet it, ask once, end it. Empty when the tool is not installed, not signed in, does
 * not know the question, or does not answer in time; the process is always ended.
 */
export async function readCodexWindows(opts: CodexReadOptions = {}): Promise<PlanWindow[]> {
  const path = opts.path ?? (await shellPath());
  if (!(await (opts.installed ?? onPath)('codex', path))) return [];
  const env = toolEnv(opts.env ?? process.env, path);
  const start =
    opts.spawnFn ??
    ((command, args, e) =>
      spawn(command, args, {
        env: e,
        stdio: ['pipe', 'pipe', 'pipe'],
        // On Windows the tool is installed as a `codex.cmd` script, which only a shell starts; the
        // command and its arguments are fixed words, so nothing reaches the shell from outside.
        shell: process.platform === 'win32',
      }) as ChildProcessWithoutNullStreams);
  return new Promise<PlanWindow[]>((resolve) => {
    let child: ChildProcessWithoutNullStreams;
    try {
      child = start('codex', ['app-server'], env);
    } catch {
      return resolve([]);
    }
    let settled = false;
    let buffer = '';
    const finish = (windows: PlanWindow[]) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        child.kill('SIGKILL');
      } catch {
        // Already gone.
      }
      resolve(windows);
    };
    const timer = setTimeout(() => finish([]), opts.timeoutMs ?? READ_TIMEOUT_MS);
    const send = (message: object) => {
      try {
        child.stdin.write(`${JSON.stringify(message)}\n`);
      } catch {
        finish([]);
      }
    };
    child.stdin.on('error', () => finish([]));
    child.stderr.on('data', () => {});
    child.once('error', () => finish([]));
    child.once('exit', () => finish([]));
    child.stdout.on('data', (chunk: Buffer) => {
      buffer += chunk.toString();
      let at: number;
      while ((at = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, at).trim();
        buffer = buffer.slice(at + 1);
        if (!line) continue;
        let msg: { id?: unknown; result?: unknown; error?: unknown };
        try {
          msg = JSON.parse(line) as typeof msg;
        } catch {
          continue;
        }
        if (msg.id === 1) {
          if (msg.error) return finish([]);
          send({ method: 'initialized' });
          send({ id: 2, method: 'account/rateLimits/read', params: null });
        } else if (msg.id === 2) {
          return finish(msg.error ? [] : chatgptWindowsFromAnswer(msg.result));
        }
      }
    });
    send({
      id: 1,
      method: 'initialize',
      params: { clientInfo: { name: 'leafbot', title: 'Leaf Bot', version: '1' } },
    });
  });
}
