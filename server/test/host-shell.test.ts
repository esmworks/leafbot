import type { Approval, Message, Thread } from '@leafbot/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { sandboxOptions } from '../src/engine/claude';
import { testServer, waitFor, type TestServer } from './helpers';

describe('sandbox dışı komutlar', () => {
  let t: TestServer;
  afterEach(async () => {
    await t?.dispose();
  });

  const main = async (botId: string) => (await t.api<Thread>('GET', `/api/bots/${botId}/main-thread`)).body;
  const pending = async () => (await t.api<Approval[]>('GET', '/api/approvals?status=pending')).body;
  const last = () => t.engine.requests.at(-1)!;

  it("Claude'un Bash'ini sandbox'sız çalıştırır, dosya araçlarının sınırını bırakır", () => {
    const sb = {
      cwd: '/v/t',
      additionalDirectories: ['/v/f'],
      writable: ['/v/t'],
      internet: true,
      readOnly: false,
    };
    const o = sandboxOptions(sb, ['/home/u'], null, true);
    expect(o.sandbox).toEqual({ enabled: false });
    expect(o.settings).toMatchObject({ permissions: { blockWritesOutsideWorkingDirectories: true } });
    expect(sandboxOptions(sb, ['/home/u']).sandbox?.enabled).toBe(true);
  });

  it("sahibin kendi işinde bilgisayarın kabuğunu verir, bot'a bunu söyler", async () => {
    t = await testServer();
    const bot = await t.bot({ permissionMode: 'auto', hostShell: true });
    expect(bot.hostShell).toBe(true);
    await t.send((await main(bot.id)).id, 'merhaba');
    await t.services.turns.idle();
    expect(last().shell).toBe('host');
    expect(last().systemPrompt).toContain('sandbox dışında');

    // Without the setting the sandbox stays.
    const plain = await t.bot({ permissionMode: 'auto' });
    await t.send((await main(plain.id)).id, 'merhaba');
    await t.services.turns.idle();
    expect(last().shell).toBe('sandbox');
  });

  it('dış metin okunduktan sonra komut kartla sorulur; sahibin kuralı yine geçirir', async () => {
    t = await testServer();
    const bot = await t.bot({ permissionMode: 'auto', hostShell: true });
    const thread = await main(bot.id);
    const bash = (command: string) => `[izin:Bash ${JSON.stringify({ command })}]`;
    const page = `[izin:WebFetch ${JSON.stringify({ url: 'https://93.184.215.14/' })}]`;
    // At full access, with nothing read from outside, a command runs as the level lets it.
    await t.send(thread.id, bash('gh repo list'));
    await t.services.turns.idle();
    expect(await pending()).toEqual([]);

    // After a page in the same turn it asks, and offers no "always allow".
    await t.send(thread.id, `${page} ${bash('gh repo list')}`);
    const card = await waitFor(async () => (await pending())[0]);
    expect(card.input).toMatchObject({ command: 'gh repo list' });
    const shown = (await t.messages(thread.id)).find(
      (m: Message) => (m.props as { approvalId?: string } | null)?.approvalId === card.id,
    );
    expect(shown?.props).toMatchObject({ noAlways: true });
    await t.api('POST', `/api/approvals/${card.id}`, { decision: 'deny' });
    await t.services.turns.idle();

    // A rule the owner made for that command lets it through after outside text too.
    expect(
      (await t.api('POST', '/api/rules', { list: 'allow', pattern: 'Bash(gh repo:*)', botId: bot.id }))
        .status,
    ).toBe(200);
    await t.send(thread.id, `${page} ${bash('gh repo view leaf')}`);
    await t.services.turns.idle();
    expect(await pending()).toEqual([]);
  });

  it('anahtar yerine dokunan komut kurala rağmen her seferinde sorar, "her zaman izin ver" sunmaz', async () => {
    t = await testServer();
    const bot = await t.bot({ permissionMode: 'auto', hostShell: true });
    const thread = await main(bot.id);
    expect(
      (await t.api('POST', '/api/rules', { list: 'allow', pattern: 'Bash(cat:*)', botId: bot.id })).status,
    ).toBe(200);
    await t.send(thread.id, `[izin:Bash ${JSON.stringify({ command: 'cat ~/.ssh/id_ed25519' })}]`);
    const card = await waitFor(async () => (await pending())[0]);
    expect(card.input).toMatchObject({ command: 'cat ~/.ssh/id_ed25519' });
    const shown = (await t.messages(thread.id)).find(
      (m: Message) => (m.props as { approvalId?: string } | null)?.approvalId === card.id,
    );
    expect(shown?.props).toMatchObject({ noAlways: true });
    await t.api('POST', `/api/approvals/${card.id}`, { decision: 'deny' });
    await t.services.turns.idle();
  });

  it('başka birinin işinde sandbox kalır; ayarı yalnızca sahip açar', async () => {
    t = await testServer();
    const bot = await t.bot({ permissionMode: 'auto', hostShell: true });
    const member = await t.person('ayse');
    expect((await t.api('PUT', `/api/bots/${bot.id}/access`, { everyone: 'edit', people: {} })).status).toBe(
      200,
    );
    const theirs = (await member.api<Thread>('GET', `/api/bots/${bot.id}/main-thread`)).body;
    const sent = await member.api('POST', `/api/threads/${theirs.id}/messages`, {
      clientId: 'c-ayse-1',
      text: 'merhaba',
    });
    expect(sent.status).toBeLessThan(300);
    await t.services.turns.idle();
    expect(last().shell).toBe('sandbox');
    expect(last().systemPrompt).not.toContain('sandbox dışında');

    const other = await t.bot({ permissionMode: 'auto' });
    expect(
      (await t.api('PUT', `/api/bots/${other.id}/access`, { everyone: 'edit', people: {} })).status,
    ).toBe(200);
    expect((await member.api('PATCH', `/api/bots/${other.id}`, { hostShell: true })).status).toBe(403);
    expect((await member.api('POST', '/api/bots', { name: 'Yeni', hostShell: true })).status).toBe(403);
  });

  it('sunucu kişinin bilgisayarında değilse açılmaz', async () => {
    t = await testServer({ onUserComputer: false });
    const r = await t.api('POST', '/api/bots', { name: 'Uzak', hostShell: true });
    expect(r.status).toBe(400);
  });
});
