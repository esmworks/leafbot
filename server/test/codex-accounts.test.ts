import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AiAccount, Bot, ProviderSignIn } from '@leafbot/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CodexLogin } from '../src/engine/codex-account';
import { CodexAccountService, renewedLogin, serverCodexHome } from '../src/services/codex-accounts';
import { testServer, waitFor, type TestServer } from './helpers';

/** Codex as the test drives it: each sign-in waits until the test ends it, as the person would. */
function fakeCodex() {
  const homes: string[] = [];
  const ends: ((r: { ok: boolean; error: string | null }) => void)[] = [];
  let end: (r: { ok: boolean; error: string | null }) => void = () => {};
  const runner = {
    version: 'test',
    run: async () => ({ file: '/bin/codex', env: { PATH: '/bin', CODEX_HOME: '/never' } }),
    login: async (_file: string, env: NodeJS.ProcessEnv): Promise<CodexLogin> => {
      homes.push(env.CODEX_HOME!);
      const done = new Promise<{ ok: boolean; error: string | null }>((r) => ends.push((end = r)));
      return {
        url: 'https://auth.openai.com/codex/device',
        code: 'ABCD-EFGH',
        done,
        cancel: () => end({ ok: false, error: null }),
      };
    },
    account: async (_file: string, env: NodeJS.ProcessEnv) => ({
      signedIn: true,
      email: `${env.CODEX_HOME!.split('/').at(-2)}@example.com`,
      apiKey: false,
    }),
  };
  return {
    runner,
    homes,
    /** Codex writes its login, then tells how the sign-in ended. */
    finish: async (ok: boolean) => {
      if (ok) await writeFile(join(homes.at(-1)!, 'auth.json'), '{}');
      end({ ok, error: ok ? null : 'denied' });
    },
  };
}

describe('ChatGPT plans for Codex, each in a folder of its own', () => {
  let t: TestServer;
  let codex: ReturnType<typeof fakeCodex>;
  let service: CodexAccountService;
  beforeEach(async () => {
    t = await testServer();
    codex = fakeCodex();
    service = new CodexAccountService(t.services.ctx, t.services.accounts, codex.runner);
  });
  afterEach(() => {
    service.stop();
    return t.dispose();
  });

  const accounts = async () =>
    (await t.api<AiAccount[]>('GET', '/api/accounts')).body.filter((a) => a.provider === 'codex');

  it('signs a plan in by code in a folder of its own, then keeps it under the account’s id', async () => {
    const started = await service.start({ add: { label: 'Work' } });
    expect(started).toMatchObject({ provider: 'codex', status: 'waiting', userCode: 'ABCD-EFGH' });
    // The sign-in never lands in the server's own login or the person's home.
    const pending = codex.homes[0]!;
    expect(pending.startsWith(join(t.dataDir, 'codex', 'pending'))).toBe(true);

    await codex.finish(true);
    await waitFor(async () => (service.status(started.id).status === 'done' ? true : null));
    const [work] = await accounts();
    expect(work).toMatchObject({ label: 'Work', kind: 'plan', isDefault: false });
    expect(work!.hint).toBe('pending@example.com');
    expect(existsSync(join(service.accountHome(work!.id), 'auth.json'))).toBe(true);
    expect(existsSync(pending)).toBe(false);
  });

  it('two people adding plans at once both go on; signing one account in again ends its earlier try', async () => {
    const one = await service.start({ add: { label: 'One' } });
    const two = await service.start({ add: { label: 'Two' } });
    expect(service.status(one.id).status).toBe('waiting');
    expect(service.status(two.id).status).toBe('waiting');
    const row = await t.services.accounts.add('codex', 'Work', '{}');
    const first = await service.start({ account: row.id });
    await service.start({ account: row.id });
    expect(service.status(first.id).status).toBe('cancelled');
    expect(service.status(one.id).status).toBe('waiting');
  });

  it('a jailed bot runs from a folder of its own with a copy of the plan’s login; only a renewed login of the same account goes back', async () => {
    const plan = join(t.dataDir, 'codex', 'accounts', 'plan');
    await mkdir(plan, { recursive: true });
    const login = (token: string, account = 'acct-1') =>
      JSON.stringify({ OPENAI_API_KEY: null, tokens: { account_id: account, refresh_token: token } });
    await writeFile(join(plan, 'auth.json'), login('r1'));
    const a = await service.botHome('bot-a', plan);
    const b = await service.botHome('bot-b', plan);
    expect(a.home).not.toBe(b.home);
    expect(a.home).not.toBe(plan);
    expect(await readFile(join(a.home, 'auth.json'), 'utf8')).toBe(login('r1'));
    // Codex renewed the login: it goes back, for the plan's other bots.
    await writeFile(join(a.home, 'auth.json'), login('r2'));
    await a.done();
    expect(await readFile(join(plan, 'auth.json'), 'utf8')).toBe(login('r2'));
    // A bot's commands put another account's login there: it stays with that bot.
    await writeFile(join(b.home, 'auth.json'), login('x', 'acct-other'));
    await b.done();
    expect(await readFile(join(plan, 'auth.json'), 'utf8')).toBe(login('r2'));
    // A link the commands left in the bot's folder is replaced, never written through.
    const elsewhere = join(t.dataDir, 'vault-like');
    await writeFile(elsewhere, 'keep');
    const c = await service.botHome('bot-c', plan);
    await rm(join(c.home, 'auth.json'));
    await symlink(elsewhere, join(c.home, 'auth.json'));
    await c.done();
    const again = await service.botHome('bot-c', plan);
    expect(await readFile(elsewhere, 'utf8')).toBe('keep');
    expect(await readFile(join(again.home, 'auth.json'), 'utf8')).toBe(login('r2'));
    await expect(service.botHome('../x', plan)).rejects.toThrow();
  });

  it('takes back only a login to the same account, with no key put in its place', () => {
    const l = (o: unknown) => JSON.stringify(o);
    const given = l({ OPENAI_API_KEY: null, tokens: { account_id: 'a', refresh_token: '1' } });
    expect(
      renewedLogin(given, l({ OPENAI_API_KEY: null, tokens: { account_id: 'a', refresh_token: '2' } })),
    ).toBe(true);
    expect(renewedLogin(given, l({ OPENAI_API_KEY: 'sk-x', tokens: { account_id: 'a' } }))).toBe(false);
    expect(renewedLogin(given, l({ OPENAI_API_KEY: null, tokens: { account_id: 'b' } }))).toBe(false);
    expect(renewedLogin(given, 'not json')).toBe(false);
    expect(renewedLogin(l({ tokens: {} }), l({ tokens: {} }))).toBe(false);
  });

  it('a sign-in that did not go through leaves no account and no folder behind', async () => {
    const started = await service.start({ add: { label: 'Work' } });
    await codex.finish(false);
    await waitFor(async () => (service.status(started.id).status === 'error' ? true : null));
    expect(service.status(started.id).error).toBe('denied');
    expect(await accounts()).toEqual([]);
    expect(existsSync(codex.homes[0]!)).toBe(false);
  });

  it('signs an account in again in its own folder, keeping its id and name', async () => {
    const first = await service.start({ add: { label: 'Work' } });
    await codex.finish(true);
    await waitFor(async () => (service.status(first.id).status === 'done' ? true : null));
    const [work] = await accounts();
    const again = await service.start({ account: work!.id });
    expect(codex.homes[1]).toBe(service.accountHome(work!.id));
    await codex.finish(true);
    await waitFor(async () => (service.status(again.id).status === 'done' ? true : null));
    expect((await accounts()).map((a) => [a.id, a.label])).toEqual([[work!.id, 'Work']]);
  });

  it('a Codex bot runs in the folder of the plan it chose, else the default’s, else the server’s own', async () => {
    const one = await t.services.accounts.add('codex', 'One', '{}');
    const two = await t.services.accounts.add('codex', 'Two', '{}');
    const bot = await t.bot({ engine: 'acp', model: 'codex' });
    // On the owner's computer the server's own login is the computer's.
    expect(await service.homeFor(bot.id)).toBeUndefined();
    expect((await t.api('PATCH', `/api/bots/${bot.id}`, { account: two.id })).status).toBe(200);
    expect(await service.homeFor(bot.id)).toBe(service.accountHome(two.id));
    await t.api('PATCH', `/api/bots/${bot.id}`, { account: null });
    await t.api('PATCH', `/api/accounts/${one.id}`, { isDefault: true });
    expect(await service.homeFor(bot.id)).toBe(service.accountHome(one.id));
    // A plan is Codex's alone: an API-key bot and another coding agent cannot take one.
    const pi = await t.bot({ engine: 'pi', model: 'openai/gpt-4o-mini' });
    expect((await t.api('PATCH', `/api/bots/${pi.id}`, { account: one.id })).status).toBe(400);
    const gemini = await t.bot({ engine: 'acp', model: 'gemini' });
    expect((await t.api('PATCH', `/api/bots/${gemini.id}`, { account: one.id })).status).toBe(400);
    // Moving to another agent lets go of the plan.
    const moved = await t.api<Bot>('PATCH', `/api/bots/${bot.id}`, { account: two.id });
    expect(moved.body.account).toBe(two.id);
    expect((await t.api<Bot>('PATCH', `/api/bots/${bot.id}`, { model: 'gemini' })).body.account).toBeNull();
  });

  it('removing an account takes its login with it; the default can go, since the server’s own stays', async () => {
    const row = await t.services.accounts.add('codex', 'Work', '{}', { firstIsDefault: true });
    await t.services.accounts.add('codex', 'Home', '{}');
    const home = t.services.codexAccounts.accountHome(row.id);
    await mkdir(home, { recursive: true });
    await writeFile(join(home, 'auth.json'), '{}');
    expect((await t.api('DELETE', `/api/accounts/${row.id}`)).status).toBe(200);
    expect(existsSync(home)).toBe(false);
  });

  it('starts through the providers’ sign-in, as the app does, and is followed and ended there', async () => {
    const own = t.services.codexAccounts as unknown as { codex: typeof codex.runner };
    own.codex = codex.runner;
    const started = await t.api<ProviderSignIn>('POST', '/api/providers/codex/sign-in', {
      add: { label: 'Work' },
    });
    expect(started.body).toMatchObject({ provider: 'codex', status: 'waiting' });
    expect((await t.api<ProviderSignIn>('GET', `/api/sign-ins/${started.body.id}`)).body.userCode).toBe(
      'ABCD-EFGH',
    );
    expect((await t.api('DELETE', `/api/sign-ins/${started.body.id}`)).status).toBe(200);
    expect((await t.api<ProviderSignIn>('GET', `/api/sign-ins/${started.body.id}`)).body.status).toBe(
      'cancelled',
    );
    // Nothing is signed in without a name for the new account, or an account to sign in again.
    expect((await t.api('POST', '/api/providers/codex/sign-in', {})).status).toBe(400);
  });

  it('a server elsewhere keeps its own Codex login in the data folder, not in a home folder it loses', () => {
    expect(serverCodexHome({ dataDir: '/data', onUserComputer: true })).toBeUndefined();
    expect(serverCodexHome({ dataDir: '/data', onUserComputer: false })).toBe('/data/codex/home');
    expect(() => service.accountHome('../x')).toThrow();
  });
});

describe('Codex on a server that runs for others', () => {
  it('stays off unless the owner turns it on, and then opens Codex alone', async () => {
    const off = await testServer({ onUserComputer: false });
    try {
      expect((await off.api('GET', '/api/acp-agents')).body).toEqual([]);
      expect((await off.api('POST', '/api/bots', { name: 'C', engine: 'acp', model: 'codex' })).status).toBe(
        400,
      );
      expect((await off.api('POST', '/api/acp-agents/codex/install')).status).toBe(400);
    } finally {
      await off.dispose();
    }
    const on = await testServer({ onUserComputer: false, codexOnServer: true });
    try {
      const agents = (await on.api<{ id: string }[]>('GET', '/api/acp-agents')).body;
      expect(agents.map((a) => a.id)).toEqual(['codex']);
      const tools = (await on.api<{ id: string }[]>('GET', '/api/agent-tools')).body;
      expect(tools.map((a) => a.id)).toEqual(['codex']);
      expect((await on.api('POST', '/api/bots', { name: 'C', engine: 'acp', model: 'codex' })).status).toBe(
        200,
      );
      // Another agent, its tool, or one from the registry stays off.
      expect((await on.api('POST', '/api/bots', { name: 'G', engine: 'acp', model: 'gemini' })).status).toBe(
        400,
      );
      expect((await on.api('POST', '/api/acp-agents/gemini/install')).status).toBe(400);
      // Codex's own page keeps its switches there.
      expect((await on.api('PUT', '/api/acp-agents/codex/hidden', { hidden: false })).status).toBe(200);
      expect((await on.api('PUT', '/api/acp-agents/gemini/hidden', { hidden: false })).status).toBe(400);
      expect((await on.api('GET', '/api/acp-registry')).status).toBe(400);
    } finally {
      await on.dispose();
    }
  });
});
