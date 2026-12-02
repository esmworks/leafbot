import type { OAuthAuth, OAuthCredential } from '@earendil-works/pi-ai';
import type { AiAccount, Bot, PlanWindow, ProviderInfo, UsageReport } from '@leafbot/shared';
import { eq, like } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { schema } from '../src/db';
import { SubscriptionService } from '../src/services/subscriptions';
import { testServer, waitFor, type TestServer } from './helpers';

const WORK = `sk-ant-oat01-${'w0rk'.repeat(20)}wrk1`;
const HOME = `sk-ant-oat01-${'h0me'.repeat(20)}hom2`;
const KEY = `sk-ant-api03-${'c3d4'.repeat(20)}akey`;

const legacyCredential = {
  type: 'oauth',
  access: 'plan-token',
  refresh: 'r',
  expires: Date.now() + 3_600_000,
};

describe('accounts of the same AI', () => {
  let t: TestServer;
  beforeEach(async () => {
    t = await testServer();
  });
  afterEach(() => t.dispose());

  const add = (label: string, value: string, kind: 'token' | 'apiKey' = 'token') =>
    t.api<{ account: AiAccount }>('POST', '/api/accounts', { label, kind, value });
  const accounts = async () => (await t.api<AiAccount[]>('GET', '/api/accounts')).body;

  describe('moving what was saved before accounts', () => {
    it('makes the one Claude token the first account, default, under a fixed id, without asking anyone', async () => {
      const sealed = t.services.vault.seal(JSON.stringify({ kind: 'token', value: WORK }));
      await t.db.db.insert(schema.kv).values({ key: 'secret.claude', value: sealed });

      const list = await accounts();
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({
        id: 'claude-main',
        provider: 'claude',
        kind: 'token',
        hint: '…wrk1',
        isDefault: true,
      });
      // The old way's row is gone; the secret was moved as it was sealed, not re-typed.
      expect(await t.db.db.select().from(schema.kv).where(eq(schema.kv.key, 'secret.claude'))).toEqual([]);
      expect((await t.db.db.select().from(schema.aiAccounts))[0]!.secret).toBe(sealed);
      // Bots and the server's status go on as before.
      expect(await t.services.claudeAuth.credential()).toEqual({ kind: 'token', value: WORK });
      expect((await t.api('GET', '/api/claude/auth')).body).toEqual({ kind: 'token', hint: '…wrk1' });
    });

    it('moves a plan sign-in too, and does it again for a row restored later without doubling', async () => {
      const sealed = t.services.vault.seal(JSON.stringify(legacyCredential));
      await t.db.db.insert(schema.kv).values({ key: 'secret.oauth.github-copilot', value: sealed });
      expect((await accounts()).map((a) => [a.id, a.provider, a.kind, a.isDefault])).toEqual([
        ['github-copilot-main', 'github-copilot', 'plan', true],
      ]);
      await t.services.accounts.migrate();
      expect(await accounts()).toHaveLength(1);
      expect(await t.db.db.select().from(schema.kv).where(like(schema.kv.key, 'secret.oauth.%'))).toEqual([]);
      expect(await t.services.subscriptions.signedIn('github-copilot')).toBe(true);
    });

    it('an unnamed first account is shown by a name in the person’s language', async () => {
      await t.api('PUT', '/api/claude/auth', { kind: 'token', value: WORK });
      expect((await accounts())[0]!.label).toBe('Ana hesap');
    });
  });

  describe('which account a bot runs on', () => {
    it('uses the account the bot chose, else the default, and a removed account reads as the default', async () => {
      await t.api('PUT', '/api/claude/auth', { kind: 'token', value: WORK });
      const home = (await add('Personal', HOME)).body.account;
      const bot = await t.bot();
      const plain = await t.bot();

      // Adding an account does not move the bots that use the default.
      expect(await t.services.claudeAuth.credential(bot.id)).toEqual({ kind: 'token', value: WORK });

      const patch = await t.api<Bot>('PATCH', `/api/bots/${bot.id}`, { account: home.id });
      expect(patch.status).toBe(200);
      expect(patch.body.account).toBe(home.id);
      expect(await t.services.claudeAuth.credential(bot.id)).toEqual({ kind: 'token', value: HOME });
      expect(await t.services.claudeAuth.credential(plain.id)).toEqual({ kind: 'token', value: WORK });
      expect(await t.services.claudeAuth.credential()).toEqual({ kind: 'token', value: WORK });

      // Removed: the bot no longer points at it and goes the default way.
      expect((await t.api('DELETE', `/api/accounts/${home.id}`)).status).toBe(200);
      expect(await t.services.claudeAuth.credential(bot.id)).toEqual({ kind: 'token', value: WORK });
      expect((await t.api<Bot>('GET', `/api/bots/${bot.id}`)).body.account).toBeNull();
      expect(await t.services.claudeAuth.usesDefault(bot.id)).toBe(true);
    });

    it("an account added later under a removed one's id does not take over the bots that chose it", async () => {
      await t.api('PUT', '/api/claude/auth', { kind: 'token', value: WORK });
      const bot = await t.bot({ account: 'claude-main' });
      expect((await t.api('DELETE', '/api/accounts/claude-main')).status).toBe(200);
      // The provider's first account again gets the fixed id.
      const again = await t.services.accounts.add(
        'claude',
        'Other',
        JSON.stringify({ kind: 'token', value: HOME }),
      );
      expect(again.id).toBe('claude-main');
      expect((await t.api<Bot>('GET', `/api/bots/${bot.id}`)).body.account).toBeNull();
    });

    it('a bot can run on an API key account while the default is a token', async () => {
      await t.api('PUT', '/api/claude/auth', { kind: 'token', value: WORK });
      const metered = (await add('Metered', KEY, 'apiKey')).body.account;
      const bot = await t.bot({ account: metered.id });
      expect(await t.services.claudeAuth.credential(bot.id)).toEqual({ kind: 'apiKey', value: KEY });
    });

    it('adding a token on a server that uses the machine’s login leaves its bots on the login', async () => {
      const bot = await t.bot();
      const first = (await add('Work', WORK)).body.account;
      expect(first.isDefault).toBe(false);
      expect(await t.services.claudeAuth.credential(bot.id)).toBeNull();
      expect((await t.api('GET', '/api/claude/auth')).body).toEqual({ kind: 'login', hint: null });
      // The person makes it the default when they want to.
      await t.api('PATCH', `/api/accounts/${first.id}`, { isDefault: true });
      expect(await t.services.claudeAuth.credential(bot.id)).toEqual({ kind: 'token', value: WORK });
    });

    it('an account of another provider, or one that is gone, never stops a request', async () => {
      await t.services.accounts.add('openai', 'Plan', JSON.stringify(legacyCredential), {
        firstIsDefault: true,
      });
      await t.api('PUT', '/api/claude/auth', { kind: 'token', value: WORK });
      const plan = (await t.services.accounts.list('openai'))[0]!;
      const rows = t.services.accounts;
      expect((await rows.resolve('claude', plan.id))?.provider).toBe('claude');
      expect(await rows.resolve('claude', 'gone')).toMatchObject({ provider: 'claude', isDefault: true });
      expect(await rows.resolve('github-copilot', plan.id)).toBeNull();
    });

    it('turns an engine switch into the new provider’s default', async () => {
      await t.api('PUT', '/api/claude/auth', { kind: 'token', value: WORK });
      const home = (await add('Personal', HOME)).body.account;
      const bot = await t.bot({ account: home.id });
      const moved = await t.api<Bot>('PATCH', `/api/bots/${bot.id}`, {
        engine: 'pi',
        model: 'openai/gpt-4o-mini',
      });
      expect(moved.body.account).toBeNull();
    });
  });

  describe('plan sign-ins', () => {
    const flows = () => {
      let n = 0;
      let finish: (c: OAuthCredential) => void = () => {};
      const flow: OAuthAuth = {
        name: 'Plan',
        async login(i) {
          i.notify({
            type: 'device_code',
            userCode: `CODE-${++n}`,
            verificationUri: 'https://plan.example/d',
          });
          return new Promise<OAuthCredential>((r) => (finish = r));
        },
        refresh: async (c) => ({ ...c, access: `fresh-${c.refresh}`, expires: Date.now() + 3_600_000 }),
        toAuth: async (c) => ({ apiKey: c.access }),
      };
      return { flows: { openai: flow }, finish: (c: OAuthCredential) => finish(c) };
    };
    const cred = (access: string, refresh = access): OAuthCredential => ({
      type: 'oauth',
      access,
      refresh,
      expires: Date.now() + 3_600_000,
    });

    it('signs a second one in beside the first, which stays the default, and each is refreshed on its own', async () => {
      const f = flows();
      const plans = new SubscriptionService(t.services.ctx, t.services.vault, f.flows, t.services.accounts);
      const first = await plans.start('openai');
      await waitFor(async () => (plans.status(first.id).status === 'waiting' ? true : null));
      f.finish(cred('work-token'));
      await waitFor(async () => ((await plans.signedIn('openai')) ? true : null));

      const second = await plans.start('openai', { add: { label: 'Personal' } });
      await waitFor(async () => (plans.status(second.id).status === 'waiting' ? true : null));
      f.finish({ ...cred('home-token', 'home-refresh'), expires: Date.now() - 1 });
      await waitFor(async () => ((await t.services.accounts.list('openai')).length === 2 ? true : null));

      const list = (await accounts()).filter((a) => a.provider === 'openai');
      expect(list.map((a) => [a.label, a.kind, a.isDefault]).sort()).toEqual([
        ['Ana hesap', 'plan', true],
        ['Personal', 'plan', false],
      ]);
      const personal = list.find((a) => a.label === 'Personal')!;
      expect((await plans.auth('openai'))?.apiKey).toBe('work-token');
      // The one that ran out is refreshed with its own refresh token and keeps its place.
      expect((await plans.auth('openai', personal.id))?.apiKey).toBe('fresh-home-refresh');
      expect((await plans.auth('openai'))?.apiKey).toBe('work-token');
      plans.stop();
    });

    it('a ChatGPT sign-in kept from before is used neither as itself nor swapped for the saved key', async () => {
      await t.services.keys.set('openai', 'sk-saved-key-1234');
      const plan = await t.services.accounts.add('openai', 'Plan', JSON.stringify(cred('plan-token')), {
        firstIsDefault: true,
      });
      // Without a choice, or with one that is gone, the key goes as it always did.
      expect((await t.services.keys.auth('openai'))?.apiKey).toBe('sk-saved-key-1234');
      expect((await t.services.keys.auth('openai', null))?.apiKey).toBe('sk-saved-key-1234');
      expect((await t.services.keys.auth('openai', 'gone'))?.apiKey).toBe('sk-saved-key-1234');
      // A bot that chose the plan would be billed for the key unawares: it gets nothing, and why.
      expect(await t.services.keys.auth('openai', plan.id)).toBeNull();
      expect(await t.services.subscriptions.retired('openai', plan.id)).toBe(true);
      expect(await t.services.subscriptions.signedIn('openai')).toBe(false);
      const listed = (await t.api<ProviderInfo[]>('GET', '/api/providers')).body.find(
        (p) => p.id === 'openai',
      );
      expect(listed).toMatchObject({ configured: true, hint: '…1234' });
      expect(listed?.signIn).toBeUndefined();
    });

    it('ChatGPT sign-ins kept from before are removed, the default too, and say so when a bot ran on them', async () => {
      const work = await t.services.accounts.add('openai', 'Work', JSON.stringify(cred('w')), {
        firstIsDefault: true,
      });
      const home = await t.services.accounts.add('openai', 'Home', JSON.stringify(cred('h')));
      // A bot that ran on the server's sign-in without choosing one is told where its plan went.
      expect(await t.services.subscriptions.anyRetired('openai')).toBe(true);
      expect(await t.services.subscriptions.anyRetired('github-copilot')).toBe(false);
      // Neither is used again, so the default needs no other one to land on.
      expect((await t.api('DELETE', `/api/accounts/${work.id}`)).status).toBe(200);
      expect((await t.api('DELETE', `/api/accounts/${home.id}`)).status).toBe(200);
      expect(await t.services.subscriptions.anyRetired('openai')).toBe(false);
    });

    it('does not remove the default plan sign-in while others remain; choose another default first', async () => {
      const a = await t.services.accounts.add('github-copilot', 'One', JSON.stringify(cred('a')), {
        firstIsDefault: true,
      });
      const b = await t.services.accounts.add('github-copilot', 'Two', JSON.stringify(cred('b')));
      expect((await t.api('DELETE', `/api/accounts/${a.id}`)).status).toBe(409);
      expect((await t.api('DELETE', '/api/providers/github-copilot/sign-in')).status).toBe(409);
      expect((await accounts()).map((x) => x.id).sort()).toEqual([a.id, b.id].sort());
      await t.api('PATCH', `/api/accounts/${b.id}`, { isDefault: true });
      expect((await t.api('DELETE', `/api/accounts/${a.id}`)).status).toBe(200);
      expect((await accounts()).map((x) => [x.id, x.isDefault])).toEqual([[b.id, true]]);
    });
  });

  describe('removing, renaming and the default', () => {
    it('removing the default Claude account goes back to the machine’s login, never to another account', async () => {
      await t.api('PUT', '/api/claude/auth', { kind: 'token', value: WORK });
      const home = (await add('Personal', HOME)).body.account;
      const bot = await t.bot();
      expect((await t.api('DELETE', '/api/claude/auth')).status).toBe(200);
      expect(await t.services.claudeAuth.credential(bot.id)).toBeNull();
      expect((await accounts()).map((a) => [a.id, a.isDefault])).toEqual([[home.id, false]]);
    });

    it('renames, makes another the default, and refuses an empty name or an unknown account', async () => {
      await t.api('PUT', '/api/claude/auth', { kind: 'token', value: WORK });
      const home = (await add('Personal', HOME)).body.account;
      const renamed = await t.api<AiAccount>('PATCH', `/api/accounts/${home.id}`, { label: ' Side ' });
      expect(renamed.body.label).toBe('Side');
      expect((await t.api('PATCH', `/api/accounts/${home.id}`, { label: '  ' })).status).toBe(400);
      expect((await t.api('PATCH', '/api/accounts/nope', { label: 'x' })).status).toBe(404);
      expect((await t.api('DELETE', '/api/accounts/nope')).status).toBe(404);
      await t.api('PATCH', `/api/accounts/${home.id}`, { isDefault: true });
      expect((await accounts()).map((a) => [a.label, a.isDefault]).sort()).toEqual([
        ['Ana hesap', false],
        ['Side', true],
      ]);
      expect((await t.api('GET', '/api/claude/auth')).body).toEqual({ kind: 'token', hint: '…hom2' });
    });

    it('puts a default that a failed sign-in removed back as the same account', async () => {
      await t.api('PUT', '/api/claude/auth', { kind: 'token', value: WORK });
      const saved = (await t.services.accounts.defaultOf('claude'))!;
      await t.services.claudeAuth.clear();
      expect(await accounts()).toEqual([]);
      await t.services.accounts.restore(saved);
      expect((await accounts())[0]).toMatchObject({ id: saved.id, isDefault: true });
      expect(await t.services.claudeAuth.credential()).toEqual({ kind: 'token', value: WORK });
    });
  });

  describe('secrets', () => {
    it('never reach the app: not in the list, the bot, the settings or the info', async () => {
      await t.api('PUT', '/api/claude/auth', { kind: 'token', value: WORK });
      const home = (await add('Personal', HOME)).body.account;
      const bot = await t.bot({ account: home.id });
      for (const url of [
        '/api/accounts',
        `/api/bots/${bot.id}`,
        '/api/settings',
        '/api/info',
        '/api/claude/auth',
      ]) {
        const text = JSON.stringify((await t.api('GET', url)).body);
        expect(text).not.toContain(WORK.slice(20));
        expect(text).not.toContain(HOME.slice(20));
      }
      const rows = await t.db.db.select().from(schema.aiAccounts);
      expect(rows).toHaveLength(2);
      for (const r of rows) {
        expect(r.secret).toMatch(/^v1:/);
        expect(r.secret).not.toContain('sk-ant');
      }
    });

    it('are refused when they look like the wrong kind, like the single entry', async () => {
      expect((await add('Bad', KEY, 'token')).status).toBe(400);
      expect((await add('Bad', WORK, 'apiKey')).status).toBe(400);
      expect(
        (
          await t.api('POST', '/api/accounts', {
            label: 'Gw',
            kind: 'apiKey',
            value: KEY,
            baseUrl: 'http://10.0.0.5:4000',
          })
        ).status,
      ).toBe(400);
      expect(await accounts()).toEqual([]);
    });
  });

  describe('who may change what', () => {
    it('everyone signed in sees the accounts’ names; only those who look after the server change them', async () => {
      await t.api('PUT', '/api/claude/auth', { kind: 'token', value: WORK });
      const ayse = await t.person('ayse');
      const seen = (await ayse.api<AiAccount[]>('GET', '/api/accounts')).body;
      expect(seen.map((a) => a.id)).toEqual(['claude-main']);
      expect(JSON.stringify(seen)).not.toContain(WORK.slice(20));
      const body = { label: 'Mine', kind: 'token', value: HOME };
      expect((await ayse.api('POST', '/api/accounts', body)).status).toBe(403);
      expect((await ayse.api('PATCH', '/api/accounts/claude-main', { label: 'x' })).status).toBe(403);
      expect((await ayse.api('PATCH', '/api/accounts/claude-main', { isDefault: true })).status).toBe(403);
      expect((await ayse.api('DELETE', '/api/accounts/claude-main')).status).toBe(403);
      expect(await accounts()).toHaveLength(1);
    });

    it('someone who may change a bot still cannot pick its account: that is for those who look after the server', async () => {
      await t.api('PUT', '/api/claude/auth', { kind: 'token', value: WORK });
      const home = (await add('Personal', HOME)).body.account;
      const ayse = await t.person('ayse');
      const bot = await t.bot();
      await t.api('PUT', `/api/bots/${bot.id}/access`, { everyone: 'none', people: { ayse: 'edit' } });
      expect((await ayse.api('PATCH', `/api/bots/${bot.id}`, { account: home.id })).status).toBe(403);
      expect((await ayse.api('POST', '/api/bots', { name: 'Hers', account: home.id })).status).toBe(403);
      // Changing something else on the bot is still hers to do, and it stays on the default.
      expect((await ayse.api('PATCH', `/api/bots/${bot.id}`, { name: 'Renamed' })).status).toBe(200);
      expect(await t.services.claudeAuth.credential(bot.id)).toEqual({ kind: 'token', value: WORK });
      // Those who look after the server choose; she cannot undo it.
      expect((await t.api('PATCH', `/api/bots/${bot.id}`, { account: home.id })).status).toBe(200);
      expect((await ayse.api('PATCH', `/api/bots/${bot.id}`, { account: null })).status).toBe(403);
      expect((await t.api<Bot>('GET', `/api/bots/${bot.id}`)).body.account).toBe(home.id);
    });

    it('a bot only takes an account that exists and belongs to its own provider', async () => {
      await t.api('PUT', '/api/claude/auth', { kind: 'token', value: WORK });
      await t.services.accounts.add('github-copilot', 'Plan', JSON.stringify(legacyCredential), {
        firstIsDefault: true,
      });
      const bot = await t.bot();
      expect((await t.api('PATCH', `/api/bots/${bot.id}`, { account: 'nope' })).status).toBe(404);
      expect((await t.api('PATCH', `/api/bots/${bot.id}`, { account: 'github-copilot-main' })).status).toBe(
        400,
      );
      const pi = await t.bot({ engine: 'pi', model: 'github-copilot/gpt-4o' });
      expect((await t.api('PATCH', `/api/bots/${pi.id}`, { account: 'claude-main' })).status).toBe(400);
      expect((await t.api('PATCH', `/api/bots/${pi.id}`, { account: 'github-copilot-main' })).status).toBe(
        200,
      );
    });

    it('a ChatGPT sign-in kept from before is not chosen anew, and choosing the model again lets go of it', async () => {
      const plan = await t.services.accounts.add('openai', 'Plan', JSON.stringify(legacyCredential), {
        firstIsDefault: true,
      });
      const fresh = await t.bot({ engine: 'pi', model: 'openai/gpt-4o-mini' });
      expect((await t.api('PATCH', `/api/bots/${fresh.id}`, { account: plan.id })).status).toBe(400);
      // One that chose it before the move is let go of when its model is chosen again.
      const stuck = await t.bot({ engine: 'pi', model: 'openai/gpt-4o-mini' });
      await t.db.db.update(schema.bots).set({ account: plan.id }).where(eq(schema.bots.id, stuck.id));
      expect((await t.api<Bot>('PATCH', `/api/bots/${stuck.id}`, { name: 'Renamed' })).body.account).toBe(
        plan.id,
      );
      const moved = await t.api<Bot>('PATCH', `/api/bots/${stuck.id}`, { model: 'openai/gpt-4o' });
      expect(moved.body.account).toBeNull();
    });
  });

  describe('the plan meter', () => {
    const win = (kind: string, used: number, account?: string): PlanWindow => ({
      kind,
      used,
      resetsAt: '2026-11-16T09:00:00.000Z',
      ...(account && { account }),
    });

    it('keeps two Claude accounts’ windows apart, and a bot sees the windows of its own account', async () => {
      await t.api('PUT', '/api/claude/auth', { kind: 'token', value: WORK });
      const home = (await add('Personal', HOME)).body.account;
      const work = (await accounts())[0]!;
      await t.services.usage.notePlan([win('five_hour', 0.2, work.id)]);
      await t.services.usage.notePlan([win('five_hour', 0.9, home.id)]);
      const onWork = await t.bot();
      const onHome = await t.bot({ account: home.id });

      const all = (await t.api<UsageReport>('GET', '/api/usage?days=7')).body.plan;
      // Ids are random: compared as a set, not in an order they happen to sort in.
      expect(all!.windows.map((w) => [w.account, w.used]).sort()).toEqual(
        [
          [home.id, 0.9],
          [work.id, 0.2],
        ].sort(),
      );
      const plan = (id: string) =>
        t.api<{ plan: UsageReport['plan'] }>('GET', `/api/usage/plan?bot=${id}`).then((r) => r.body.plan);
      expect((await plan(onWork.id))!.windows.map((w) => w.used)).toEqual([0.2]);
      expect((await plan(onHome.id))!.windows.map((w) => w.used)).toEqual([0.9]);
      // Without a bot, everything that is known.
      expect(
        (await t.api<{ plan: UsageReport['plan'] }>('GET', '/api/usage/plan')).body.plan!.windows,
      ).toHaveLength(2);
    });

    it('reads windows kept before accounts as the default account’s, and a newer one replaces them', async () => {
      await t.services.usage.notePlan([win('five_hour', 0.4)]);
      await t.api('PUT', '/api/claude/auth', { kind: 'token', value: WORK });
      const work = (await accounts())[0]!;
      const read = (await t.services.usage.plan())!;
      expect(read.windows.map((w) => [w.account, w.used])).toEqual([[work.id, 0.4]]);
      await t.services.usage.notePlan([win('five_hour', 0.6, work.id)]);
      expect((await t.services.usage.plan())!.windows.map((w) => w.used)).toEqual([0.6]);
    });

    it('leaves the ChatGPT plan’s windows out of the accounts: they come from the Codex tool’s own login', async () => {
      await t.api('PUT', '/api/claude/auth', { kind: 'token', value: WORK });
      const bot = await t.bot();
      await t.services.usage.notePlan([{ ...win('five_hour', 0.3), provider: 'chatgpt' }]);
      const r = (await t.api<{ plan: UsageReport['plan'] }>('GET', `/api/usage/plan?bot=${bot.id}`)).body
        .plan;
      expect(r!.windows.map((w) => [w.provider, w.account])).toEqual([['chatgpt', undefined]]);
    });

    it('keeps the windows of many accounts without dropping any', async () => {
      for (let i = 0; i < 6; i++) {
        await t.services.usage.notePlan([
          win('five_hour', 0.1, `a${i}`),
          win('seven_day', 0.1, `a${i}`),
          win('seven_day_opus', 0.1, `a${i}`),
        ]);
      }
      expect((await t.services.usage.plan())!.windows).toHaveLength(18);
    });
  });
});
