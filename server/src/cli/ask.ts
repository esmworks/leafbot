import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Locale } from '@leafbot/shared';
import { loadAccessKey } from '../auth';
import type { Config } from '../config';
import { translator } from '../i18n';

/** The file the running server writes its own address to, for commands on the same computer. */
export const SERVER_URL_FILE = 'server-url';

/** Exit codes a script can tell apart. */
export const ASK_EXIT = {
  /** The reply came, or without `--wait` the message was taken. */
  done: 0,
  /** The turn failed or was stopped. */
  failed: 1,
  /** Wrong arguments, or no bot (or more than one) by that name. */
  usage: 2,
  /** The server cannot be reached or refused the request. */
  unreachable: 3,
  /** The wait ran out before the reply; the turn goes on. */
  timeout: 4,
} as const;

export interface AskOptions {
  config: Config;
  locale: Locale;
  args: string[];
  /** Standard output: the reply, or the JSON result. */
  out(text: string): void;
  /** Standard error: what went wrong. */
  err(text: string): void;
  /** The running server as the tests stand it in; a request to its address otherwise. */
  fetcher?: typeof fetch;
  /** Standard input, read for `--file -`. */
  stdin?: () => Promise<string>;
  /** Milliseconds, for the elapsed time; tests set their own. */
  now?: () => number;
}

interface AskArgs {
  bot: string;
  text: string;
  wait: boolean;
  json: boolean;
  timeoutS: number;
  file: string | null;
}

/** The longest one request to the server waits for a reply; a longer wait asks again. */
const WAIT_STEP_S = 600;
const DEFAULT_TIMEOUT_S = 1800;

function parse(args: string[]): AskArgs | null {
  const out: AskArgs = {
    bot: '',
    text: '',
    wait: false,
    json: false,
    timeoutS: DEFAULT_TIMEOUT_S,
    file: null,
  };
  const words: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '--wait') out.wait = true;
    else if (a === '--json') out.json = true;
    else if (a === '--bot' || a === '--timeout' || a === '--file') {
      const v = args[++i];
      if (v === undefined) return null;
      if (a === '--bot') out.bot = v;
      else if (a === '--file') out.file = v;
      else {
        const n = Number(v);
        if (!Number.isFinite(n) || n <= 0) return null;
        out.timeoutS = n;
      }
    } else if (a === '--') {
      words.push(...args.slice(i + 1));
      break;
    } else if (a.startsWith('--')) return null;
    else words.push(a);
  }
  out.text = words.join(' ');
  if (!out.bot || (!out.text && !out.file) || (out.text && out.file)) return null;
  return out;
}

/** The running server's address: LEAFBOT_URL, the one it wrote at start, or its configured port. */
export function serverOrigin(config: Config, env: NodeJS.ProcessEnv = process.env): string {
  if (env.LEAFBOT_URL) return env.LEAFBOT_URL.replace(/\/+$/, '');
  try {
    const written = readFileSync(join(config.dataDir, SERVER_URL_FILE), 'utf8').trim();
    if (/^https?:\/\/\S+$/.test(written)) return written.replace(/\/+$/, '');
  } catch {
    // Not written yet: an older server, or one that never started here.
  }
  const any = !config.host || config.host === '0.0.0.0' || config.host === '::';
  const host = any ? '127.0.0.1' : config.host.includes(':') ? `[${config.host}]` : config.host;
  return `http://${host}:${config.port}`;
}

interface Result {
  status: 'done' | 'error' | 'interrupted' | 'running';
  reply: string | null;
  error: string | null;
  turnId: string;
  threadId: string;
}

/**
 * `leafbot ask --bot <id or name> [--wait] [--json] [--timeout s] [--file path|-] <text>`: sends a
 * message to a bot from a script on the server's own computer and, with `--wait`, prints the reply
 * once the bot is done. It uses the access key, which counts only from the same computer. It never
 * answers a card itself: a turn waiting on one runs into the timeout. Returns the exit code.
 */
export async function ask(opts: AskOptions): Promise<number> {
  const t = translator(opts.locale);
  const now = opts.now ?? Date.now;
  const started = now();
  const a = parse(opts.args);
  if (!a) {
    opts.err(t('ask.usage'));
    return ASK_EXIT.usage;
  }
  let text = a.text;
  if (a.file) {
    try {
      text = a.file === '-' ? await (opts.stdin ?? readStdin)() : readFileSync(a.file, 'utf8');
    } catch (e) {
      opts.err(t('ask.fileUnreadable', { file: a.file, error: (e as Error).message }));
      return ASK_EXIT.usage;
    }
  }
  if (!text.trim()) {
    opts.err(t('ask.usage'));
    return ASK_EXIT.usage;
  }
  const origin = serverOrigin(opts.config);
  const key = loadAccessKey(opts.config);
  const call = async <T>(method: string, path: string, body?: unknown, waitS = 0) => {
    const res = await (opts.fetcher ?? fetch)(`${origin}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${key}`,
        'accept-language': opts.locale,
        ...(body !== undefined && { 'content-type': 'application/json' }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout((waitS + 30) * 1000),
    }).catch(() => null);
    if (!res) return { ok: false as const, status: 0, body: null };
    const parsed = (await res.json().catch(() => null)) as T | { error?: string } | null;
    return { ok: res.ok, status: res.status, body: parsed };
  };

  const list = await call<{ id: string; name: string; archivedAt?: string | null }[]>('GET', '/api/bots');
  if (!list.ok || !Array.isArray(list.body)) {
    opts.err(list.status ? t('ask.refused', { status: list.status }) : t('ask.noServer', { origin }));
    return ASK_EXIT.unreachable;
  }
  const bots = list.body.filter((b) => !b.archivedAt);
  const byId = bots.find((b) => b.id === a.bot);
  const byName = bots.filter((b) => b.name.toLocaleLowerCase() === a.bot.toLocaleLowerCase());
  if (!byId && byName.length > 1) {
    opts.err(t('ask.ambiguous', { name: a.bot, ids: byName.map((b) => b.id).join(', ') }));
    return ASK_EXIT.usage;
  }
  const bot = byId ?? byName[0];
  if (!bot) {
    opts.err(t('ask.noBot', { name: a.bot }));
    return ASK_EXIT.usage;
  }

  const left = () => Math.max(0, a.timeoutS - (now() - started) / 1000);
  const step = () => (a.wait ? Math.min(WAIT_STEP_S, Math.ceil(left())) : 0);
  const first = await call<Result>('POST', `/api/bots/${bot.id}/ask`, { text, wait: step() }, step());
  if (!first.ok || !first.body || !('turnId' in first.body)) {
    const said = (first.body as { error?: string } | null)?.error;
    opts.err(
      said ?? (first.status ? t('ask.refused', { status: first.status }) : t('ask.noServer', { origin })),
    );
    return ASK_EXIT.unreachable;
  }
  let result = first.body;
  while (a.wait && result.status === 'running' && left() > 0) {
    const next = await call<Result>(
      'GET',
      `/api/turns/${result.turnId}/result?wait=${step()}`,
      undefined,
      step(),
    );
    if (!next.ok || !next.body || !('turnId' in next.body)) {
      opts.err(next.status ? t('ask.refused', { status: next.status }) : t('ask.noServer', { origin }));
      return ASK_EXIT.unreachable;
    }
    result = next.body;
  }

  const timedOut = a.wait && result.status === 'running';
  const status = !a.wait
    ? 'accepted'
    : timedOut
      ? 'timeout'
      : result.status === 'done'
        ? 'completed'
        : 'failed';
  if (a.json) {
    opts.out(
      JSON.stringify({
        botId: bot.id,
        turnId: result.turnId,
        threadId: result.threadId,
        status,
        reply: a.wait ? result.reply : null,
        error: result.error,
        elapsedSeconds: Math.round((now() - started) / 100) / 10,
      }),
    );
  } else if (!a.wait) {
    opts.out(result.turnId);
  } else if (result.reply) {
    opts.out(result.reply);
  }
  if (timedOut) {
    opts.err(t('ask.timeout', { seconds: a.timeoutS, turn: result.turnId }));
    return ASK_EXIT.timeout;
  }
  if (a.wait && result.status !== 'done') {
    if (!a.json && result.error) opts.err(result.error);
    return ASK_EXIT.failed;
  }
  return ASK_EXIT.done;
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}
