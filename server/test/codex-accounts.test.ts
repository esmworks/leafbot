import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AiAccount, Bot, ProviderSignIn } from '@leafbot/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CodexLogin } from '../src/engine/codex-account';
import { CodexAccountService, serverCodexHome } from '../src/services/codex-accounts';
import { testServer, waitFor, type TestServer } from './helpers';

/** Codex as the test drives it: each sign-in waits until the test ends it, as the person would. */
function fakeCodex() {
  const homes: string[] = [];
  let end: (r: { ok: boolean; error: string | null }) => void = () => {};
  const runner = {
    version: 'test',
    run: async () => ({ file: '/bin/codex', env: { PATH: '/bin', CODEX_HOME: '/never' } }),
    login: async (_file: string, env: NodeJS.ProcessEnv): Promise<CodexLogin> => {
      homes.push(env.CODEX_HOME!);
      const done = new Promise<{ ok: boolean; error: string | null }>((r) => (end = r));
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
      expect((await on.api('GET', '/api/acp-registry')).status).toBe(400);
    } finally {
      await on.dispose();
    }
  });
});
