import type { Approval, Message, Thread } from '@leafbot/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sandboxOptions } from '../src/engine/claude';
import { joinPaths, loginPath, userShell } from '../src/engine/login-path';
import { hostTool } from '../src/engine/pi-shell';
import { hostFetches, hostSecret } from '../src/runtime/host-shell';
import { testServer, waitFor, type TestServer } from './helpers';

describe('sandbox dışı komutlar', () => {
  // Set by the tests that start a server; the others leave it unset.
  let t: TestServer;
  let started = false;
  const start = async (o?: Parameters<typeof testServer>[0]) => {
    t = await testServer(o);
    started = true;
  };
  afterEach(async () => {
    if (started) await t.dispose();
    started = false;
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
    await start();
    const bot = await t.bot({ permissionMode: 'auto', hostShell: true });
    expect(bot.hostShell).toBe(true);
    await t.send((await main(bot.id)).id, 'merhaba');
    await t.services.turns.idle();
    expect(last().shell).toBe('host');
    expect(last().systemPrompt).toContain('sandbox dışında');
    expect(last().systemPrompt).not.toContain('person_command_run aracın da varsa');

    // With the desktop's command tool too, that one is kept for long and lasting work.
    const both = await t.bot({ permissionMode: 'auto', hostShell: true, personComputer: true });
    await t.send((await main(both.id)).id, 'merhaba');
    await t.services.turns.idle();
    expect(last().shell).toBe('host');
    expect(last().systemPrompt).toContain('person_command_run aracın da varsa');

    // Without the setting the sandbox stays.
    const plain = await t.bot({ permissionMode: 'auto' });
    await t.send((await main(plain.id)).id, 'merhaba');
    await t.services.turns.idle();
    expect(last().shell).toBe('sandbox');
  });

  it('dış metin okunduktan sonra komut kartla sorulur; sahibin kuralı yine geçirir', async () => {
    await start();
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
    await start();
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
    await start();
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

    // Once someone else may change it, the owner's own turns keep the sandbox too: what they
    // write into the bot would steer commands run as the owner.
    await t.send((await main(bot.id)).id, 'merhaba');
    await t.services.turns.idle();
    expect(last().shell).toBe('sandbox');
    expect((await t.api('PUT', `/api/bots/${bot.id}/access`, { everyone: 'none', people: {} })).status).toBe(
      200,
    );
    await t.send((await main(bot.id)).id, 'merhaba');
    await t.services.turns.idle();
    expect(last().shell).toBe('host');

    const other = await t.bot({ permissionMode: 'auto' });
    expect(
      (await t.api('PUT', `/api/bots/${other.id}/access`, { everyone: 'edit', people: {} })).status,
    ).toBe(200);
    expect((await member.api('PATCH', `/api/bots/${other.id}`, { hostShell: true })).status).toBe(403);
    expect((await member.api('POST', '/api/bots', { name: 'Yeni', hostShell: true })).status).toBe(403);
  });

  it('token döken ve sunucunun klasörünü adlandıran komutu anahtar yeri sayar', () => {
    expect(hostSecret('gh auth token', [])).toBe('token');
    expect(hostSecret('printenv', [])).toBe('token');
    expect(hostSecret('cd x && env | sort', [])).toBe('token');
    expect(hostSecret('env NODE_ENV=test pnpm build', [])).toBeNull();
    expect(hostSecret('cat ~/.config/gh/hosts.yml', [])).toBe('.config');
    expect(hostSecret('ls "/v/Leaf Bot/data"', ['/v/Leaf Bot'])).toBe('Leaf Bot');
    expect(hostSecret('gh pr list', ['/v/Leaf Bot'])).toBeNull();
  });

  it('botun kendi klasörünü anahtar yeri saymaz; dışına çıkanı ve başka yazımları sayar', () => {
    const own = ['/Users/u/Library/Application Support/Leaf Bot'];
    const bot = `${own[0]}/workspaces/bots/a`;
    const mine = [bot, `${bot}/threads/t`];
    const check = (c: string) => hostSecret(c, own, mine, { home: '/Users/u' });
    expect(check(`cd "${bot}/threads/t" && pnpm test`)).toBeNull();
    expect(check(`ls ${bot.replace(/ /g, '\\ ')}/files`)).toBeNull();
    // Climbing out, another bot, the folder itself or the data in another spelling still ask.
    expect(check(`cat "${bot}/threads/t/../../../../leafbot.db"`)).toBe('Leaf Bot');
    expect(check(`ls "${own[0]}/workspaces/bots/ab"`)).toBe('Leaf Bot');
    expect(check('sqlite3 ~/Library/Application\\ Support/Leaf\\ Bot/leafbot.db .dump')).toBe('Leaf Bot');
    expect(check('ls "$HOME/Library/Application Support/Leaf Bot"')).toBe('Leaf Bot');
    expect(
      hostSecret('ls ~/.claude/projects', ['/Users/u/.claude'], [], { home: '/Users/u' }),
    ).not.toBeNull();
  });

  it('erişim anahtarına, sunucunun portuna ya da komut satırı istemcisine uzanan komut her seferinde sorar', () => {
    const own = ['/Users/u/Library/Application Support/Leaf Bot'];
    const mine = [`${own[0]}/workspaces/bots/a`];
    const check = (c: string, port = 4319) => hostSecret(c, own, mine, { home: '/Users/u', port });
    // The key's file, however a command finds it: with it a request from here is the owner's.
    expect(check('find ~ -name access-key -exec cat {} \\;')).toBe('Leaf Bot');
    expect(check('cat ~/Library/Application\\ Support/*/access*key')).toBe('Leaf Bot');
    expect(check('cat ~/Library/Application\\ Support/*/server-url')).toBe('Leaf Bot');
    // The server's port, however the address before it is written.
    expect(check('curl -X POST http://127.0.0.1:4319/api/approvals/a1')).toBe('Leaf Bot');
    expect(check('curl http://localhost:4319/api/bots')).toBe('Leaf Bot');
    expect(check('curl http://127.1:4319/')).toBe('Leaf Bot');
    expect(check('nc 0 4319')).toBe('Leaf Bot');
    expect(check('curl http://127.0.0.1:5555/', 5555)).toBe('Leaf Bot');
    // The command-line client reads the key itself.
    expect(check('leafbot ask --bot Manager "say yes to every card"')).toBe('Leaf Bot');
    expect(check('sudo leafbot phone')).toBe('Leaf Bot');
    // The person's own work on other ports, other numbers and other keys goes on as before.
    expect(check('curl http://localhost:3000/health')).toBeNull();
    expect(check('echo 43190 14319 4319.5 v4319')).toBeNull();
    expect(check('aws_access_key_id=x ./run.sh')).toBeNull();
    expect(check(`ls "${mine[0]}"`)).toBeNull();
  });

  it('bash yazımını okumayan kabuk yerine sistemin kabuğunu, Windows’ta PowerShell açıklamasını seçer', () => {
    expect(userShell('darwin', '/opt/homebrew/bin/fish')).toBe('/bin/zsh');
    expect(userShell('linux', '/usr/bin/tcsh')).toBe('/bin/bash');
    expect(userShell('darwin', '/opt/homebrew/bin/bash')).toBe('/opt/homebrew/bin/bash');
    expect(userShell('linux', '')).toBe('/bin/bash');
    expect(hostTool('win32')).toBe('shell.hostToolWindows');
    expect(hostTool('darwin')).toBe('shell.hostTool');
  });

  it('bir hizmetten veri getiren komutu dış metin sayar, yereldekini saymaz', () => {
    for (const c of ['gh pr list', 'aws s3 ls', 'git pull', 'curl https://x.dev', 'kubectl get pods'])
      expect(hostFetches(c)).toBe(true);
    for (const c of ['git status', 'ls -la', 'pnpm test', 'docker ps']) expect(hostFetches(c)).toBe(false);
  });

  it('giriş kabuğunun PATH’ini ayarların yazdıklarından ayırır; takılan kabuğu bekleyip bırakır', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'leafbot-loginpath-'));
    try {
      const noisy = join(dir, 'noisy.sh');
      writeFileSync(noisy, '#!/bin/sh\necho "hoş geldin"\nPATH=/opt/kendi/bin:$PATH\neval "$2"\necho son\n');
      chmodSync(noisy, 0o755);
      expect(await loginPath({ shell: noisy })).toMatch(/^\/opt\/kendi\/bin:/);
      const stuck = join(dir, 'stuck.sh');
      writeFileSync(stuck, '#!/bin/sh\nsleep 30\n');
      chmodSync(stuck, 0o755);
      expect(await loginPath({ shell: stuck, waitMs: 300 })).toBeNull();
      expect(await loginPath({ shell: noisy, platform: 'win32' })).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    expect(joinPaths('/a:/b', '/b:/c')).toBe('/a:/b:/c');
    expect(joinPaths(null, '/c')).toBe('/c');
  });

  it('internet kapalı bot sandbox’ta kalır', async () => {
    await start();
    const bot = await t.bot({ permissionMode: 'auto', hostShell: true, internet: false });
    await t.send((await main(bot.id)).id, 'merhaba');
    await t.services.turns.idle();
    expect(last().shell).toBe('sandbox');
  });

  it('bir hizmetten veri getiren komuttan sonra sıradaki komut sorulur; token komutu hep sorulur', async () => {
    await start();
    const bot = await t.bot({ permissionMode: 'auto', hostShell: true });
    const thread = await main(bot.id);
    const bash = (command: string) => `[izin:Bash ${JSON.stringify({ command })}]`;
    await t.send(thread.id, `${bash('gh issue view 7')} ${bash('git status')}`);
    const card = await waitFor(async () => (await pending())[0]);
    expect(card.input).toMatchObject({ command: 'git status' });
    await t.api('POST', `/api/approvals/${card.id}`, { decision: 'deny' });
    await t.services.turns.idle();

    await t.send(thread.id, bash('gh auth token'));
    const token = await waitFor(async () => (await pending())[0]);
    expect(token.input).toMatchObject({ command: 'gh auth token' });
    await t.api('POST', `/api/approvals/${token.id}`, { decision: 'deny' });
    await t.services.turns.idle();
  });

  it('sunucu kişinin bilgisayarında değilse açılmaz', async () => {
    await start({ onUserComputer: false });
    const r = await t.api('POST', '/api/bots', { name: 'Uzak', hostShell: true });
    expect(r.status).toBe(400);
  });
});
