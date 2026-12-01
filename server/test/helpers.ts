import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Bot, BotCreate, Message } from '@leafbot/shared';
import { createServer, type LeafBotServer } from '../src/app';
import { SESSION_COOKIE } from '../src/auth';
import { schema } from '../src/db';
import { loadConfig, type Config } from '../src/config';
import { FakeEngine } from '../src/engine/fake';
import type { AcpEngineOptions } from '../src/engine/acp';
import type { Engine } from '../src/engine/types';
import type { GitAuthorLookup } from '../src/services/github-author';
import postgres from 'postgres';

/** Set to run the suite on PostgreSQL instead of in-memory PGlite; each server gets its own database. */
const PG_URL = process.env.LEAFBOT_TEST_DATABASE_URL;

async function freshDatabase(): Promise<{ url: string; drop(): Promise<void> } | null> {
  if (!PG_URL) return null;
  const name = `leafbot_t_${Math.random().toString(36).slice(2, 10)}`;
  const admin = postgres(PG_URL, { max: 1, onnotice: () => {} });
  await admin.unsafe(`create database ${name}`);
  await admin.end();
  const url = new URL(PG_URL);
  url.pathname = `/${name}`;
  return {
    url: url.toString(),
    async drop() {
      const a = postgres(PG_URL, { max: 1, onnotice: () => {} });
      await a.unsafe(`drop database if exists ${name} with (force)`);
      await a.end();
    },
  };
}

export const KEY = 'test-access-key-123';
export const AUTH = { authorization: `Bearer ${KEY}` };

export interface TestServer extends LeafBotServer {
  engine: FakeEngine;
  dataDir: string;
  now: { value: Date };
  api<T = unknown>(method: string, url: string, body?: unknown): Promise<{ status: number; body: T }>;
  bot(input?: Partial<BotCreate>): Promise<Bot>;
  send(threadId: string, text: string): Promise<Message>;
  messages(threadId: string): Promise<Message[]>;
  /** Adds a signed-in person and calls the API as them. */
  person(id: string, role?: 'admin' | 'member'): Promise<Person>;
  dispose(): Promise<void>;
}

/** Someone signed in other than with the access key. */
export interface Person {
  id: string;
  cookie: string;
  api<T = unknown>(method: string, url: string, body?: unknown): Promise<{ status: number; body: T }>;
}

/** `engine`: what runs the bots' turns instead of the fake engine, which `t.engine` still is. */
/**
 * The account of a GitHub key in tests, named after the word before its digits
 * (`github_pat_benim_0123…` is `acct-benim`), so a test can tell which key a command's commits were
 * written as; no test reaches GitHub.
 */
export const testGitAuthor: GitAuthorLookup = async (token) => {
  const name = `acct-${token.split('_').at(-2) ?? 'x'}`;
  return { name, email: `1+${name}@users.noreply.github.com` };
};

export async function testServer(
  overrides: Partial<Config> = {},
  opts: {
    engine?: Engine;
    claudeExecutable?: string | null;
    gitAuthor?: GitAuthorLookup;
    /** The skills the server ships; left out unless a test looks at them. */
    builtInSkills?: boolean;
    /** How coding agents start, in place of their tools on this computer. */
    acpStart?: AcpEngineOptions['start'];
  } = {},
): Promise<TestServer> {
  const dataDir = mkdtempSync(join(tmpdir(), 'leafbot-test-'));
  const pg = await freshDatabase();
  const config = loadConfig(
    {},
    {
      dataDir,
      memoryDb: !pg,
      databaseUrl: pg?.url ?? null,
      accessKey: KEY,
      engine: 'fake',
      routinesEnabled: false,
      reactionDelayMs: 10,
      browserPath: null,
      desktopBrowser: null,
      ffmpegPath: null,
      appDir: null,
      port: 0,
      // Tests never reach the public model catalog.
      modelCatalogUrl: null,
      // Nor the agent registry; a test hands the service its own copy.
      acpRegistryUrl: null,
      // Steps ask as they do on the person's own computer; a test of a server of its own says so.
      onUserComputer: true,
      personComputer: null,
      ...overrides,
    },
  );
  const engine = new FakeEngine();
  const now = { value: new Date('2026-11-16T05:00:00.000Z') };
  const server = await createServer(config, {
    engine: opts.engine ?? engine,
    clock: () => now.value,
    // No test runs the real Claude Code sign-in; its own tests hand it a stand-in.
    claudeExecutable: opts.claudeExecutable ?? null,
    gitAuthor: opts.gitAuthor ?? testGitAuthor,
    builtInSkills: opts.builtInSkills ?? false,
    ...(opts.acpStart && { acpStart: opts.acpStart }),
  });
  // A model-written title would replace the first message's words that many tests read back, and a
  // suggested next message adds a model call to every answered message; their own tests turn them on.
  await server.services.settings.update({ modelTitles: false, nextMessage: false });
  // Reading each turn for what is coming up would add a model call to every test that names a day;
  // the follow-ups' own tests turn it on.
  server.services.followUps.readTurns = false;
  const api = async <T>(method: string, url: string, body?: unknown) => {
    const res = await server.app.inject({
      method: method as 'GET',
      url,
      headers: { ...AUTH, host: 'localhost' },
      ...(body !== undefined ? { payload: body as object } : {}),
    });
    return { status: res.statusCode, body: (res.body ? res.json() : null) as T };
  };
  let n = 0;
  const t: TestServer = {
    ...server,
    engine,
    dataDir,
    now,
    api,
    async bot(input = {}) {
      // Bots work by themselves by default; a test bot asks, so a test sees the cards it is about.
      const r = await api<Bot>('POST', '/api/bots', { name: `Bot ${++n}`, permissionMode: 'ask', ...input });
      if (r.status !== 200) throw new Error(JSON.stringify(r.body));
      return r.body;
    },
    async send(threadId, text) {
      const r = await api<Message>('POST', `/api/threads/${threadId}/messages`, {
        clientId: `c-${Math.random().toString(36).slice(2, 12)}`,
        text,
      });
      if (r.status >= 300) throw new Error(JSON.stringify(r.body));
      return r.body;
    },
    async messages(threadId) {
      return (await api<Message[]>('GET', `/api/threads/${threadId}/messages`)).body;
    },
    async person(id, role = 'member') {
      await server.services.ctx.db
        .insert(schema.users)
        .values({ id, username: id, usernameKey: id, role })
        .onConflictDoNothing();
      const cookie = `${SESSION_COOKIE}=${await server.auth.createSession(id)}`;
      return {
        id,
        cookie,
        async api<T>(method: string, url: string, body?: unknown) {
          const res = await server.app.inject({
            method: method as 'GET',
            url,
            headers: {
              host: 'localhost',
              cookie,
              ...(method !== 'GET' && { origin: 'http://localhost' }),
            },
            ...(body !== undefined ? { payload: body as object } : {}),
          });
          // A file comes back as itself, not JSON.
          const json = String(res.headers['content-type'] ?? '').includes('json');
          return { status: res.statusCode, body: (res.body ? (json ? res.json() : res.body) : null) as T };
        },
      };
    },
    async dispose() {
      await server.close();
      await pg?.drop();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
  return t;
}

export async function waitFor<T>(
  fn: () => Promise<T | undefined | null | false>,
  timeoutMs = 10_000,
): Promise<T> {
  const start = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - start > timeoutMs) throw new Error('waitFor zaman aşımı');
    await new Promise((r) => setTimeout(r, 20));
  }
}

/**
 * Starts the browser once and closes it, for a block of tests that each start their own. The first
 * start in a test process reads the whole browser from disk, and on a CI runner that is starting
 * every other test file at the same moment it can take most of the 20 seconds a test gives its
 * turns. Paid here, under the hook's own longer timeout, it stays out of the first test's.
 */
export async function warmBrowser(executablePath: string, sandbox: boolean): Promise<void> {
  const { chromium } = await import('playwright-core');
  const warm = (async () => {
    const browser = await chromium.launch({
      executablePath,
      headless: true,
      chromiumSandbox: sandbox,
      args: ['--disable-dev-shm-usage'],
      timeout: 35_000,
    });
    try {
      await (await browser.newPage()).goto('about:blank', { timeout: 5_000 });
    } finally {
      await browser.close();
    }
  })();
  // Only a head start: a browser that fails or is still starting by the deadline, well inside the
  // hook's 60 seconds, is left to the tests, which each say why on their own. One still starting
  // closes itself once it is up.
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    warm.catch(() => {}),
    new Promise<void>((r) => {
      timer = setTimeout(r, 45_000);
    }),
  ]);
  clearTimeout(timer);
}
