import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  readdir,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AcpEngine } from '../src/engine/acp';
import type { TurnRequest } from '../src/engine/types';
import {
  antigravityBotHome,
  antigravityEnv,
  antigravityHome,
  antigravityTokenPath,
  loginInput,
  loginLink,
  startAntigravityLogin,
  type AntigravityLogin,
} from '../src/engine/antigravity';
import { exec, ownBinDirs, setOwnToolsDir, type Exec } from '../src/engine/agent-tools';
import { AgentToolService } from '../src/services/agent-tools';
import { testServer, type TestServer } from './helpers';

const PAGE =
  'https://accounts.google.com/o/oauth2/auth?client_id=x&code_challenge=y&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&response_type=code&state=s1';

describe('Antigravity girişi', () => {
  it('yalnızca Google’ın kod sayfasına dönen giriş adresini alır', () => {
    expect(loginLink('Open this link:\n\n  ')).toBeNull();
    expect(loginLink(`Open this link:\n\n  ${PAGE}`)).toBeNull(); // henüz tamamı yazılmadı
    expect(loginLink(`Open this link:\n\n  ${PAGE}\n\nThen paste`)).toBe(PAGE);
    expect(loginLink('see https://example.com/o/oauth2/auth?x=1 \n')).toBe(false);
    const elsewhere = PAGE.replace('antigravity.google%2Foauth-callback', 'evil.example%2Fcb');
    expect(loginLink(`${elsewhere}\n`)).toBe(false);
  });

  it('yapıştırılanı kod ya da dönüş sayfasının adresi olarak kabul eder, başkasını etmez', () => {
    expect(loginInput('  4/0Abc-def_123  ')).toBe('4/0Abc-def_123');
    expect(loginInput('https://antigravity.google/oauth-callback?code=4/0A&state=s1')).toBe(
      'https://antigravity.google/oauth-callback?code=4/0A&state=s1',
    );
    expect(loginInput('')).toBeNull();
    expect(loginInput('a\nb')).toBeNull();
    expect(loginInput('kod var mı?')).toBeNull();
    expect(loginInput('https://antigravity.google/oauth-callback?error=access_denied')).toBeNull();
    expect(loginInput('https://evil.example/oauth-callback?code=1')).toBeNull();
  });

  it('başlatırken anahtar ve bulut projesi değişkenlerini atar, girişi dosyada tutturur', () => {
    const env = antigravityEnv({ PATH: '/bin', GEMINI_API_KEY: 'k', GOOGLE_CLOUD_PROJECT: 'p', HOME: '/h' });
    expect(env).toEqual({ PATH: '/bin', HOME: '/h', AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1' });
  });

  describe('CLI ile', () => {
    let dir: string;
    beforeEach(async () => {
      dir = await mkdtemp(join(tmpdir(), 'leafbot-antigravity-'));
    });
    afterEach(async () => {
      await rm(dir, { recursive: true, force: true });
    });

    /** A CLI that prints Google's page, notes how it was started, and takes `good` as the code. */
    const fakeCli = async () => {
      const file = join(dir, 'agy');
      await writeFile(
        file,
        [
          '#!/bin/sh',
          `printf '%s\\n' "$@" > "${join(dir, 'args')}"`,
          `env > "${join(dir, 'env')}"`,
          'printf "Open this link in a browser to log in with Google:\\n\\n  %s\\n\\nThen paste the code:\\n" ' +
            `'${PAGE}'`,
          'read line',
          '[ "$line" = good ] || exit 1',
          `mkdir -p "$4/antigravity-acp" && : > "$4/antigravity-acp/antigravity-oauth-token"`,
        ].join('\n'),
      );
      await chmod(file, 0o755);
      return file;
    };

    it('Google sayfasını verir, kodu iletir ve girişi o klasöre kaydettirir', async () => {
      const file = await fakeCli();
      const home = join(dir, 'home');
      await mkdir(home);
      const login = await startAntigravityLogin(
        file,
        { PATH: '/usr/bin:/bin', GEMINI_API_KEY: 'k', DISPLAY: ':0' },
        { home, timeoutMs: 10_000 },
      );
      expect(login.url).toBe(PAGE);
      expect(login.submit('kod var mı?')).toBe(false);
      expect(login.submit('good')).toBe(true);
      expect(login.submit('good')).toBe(false); // bir kez
      expect(await login.done).toEqual({ ok: true, error: null });
      expect((await readFile(join(dir, 'args'), 'utf8')).trim().split('\n')).toEqual([
        'acp',
        '--login',
        '--gemini-dir',
        home,
        '--app-data-dir',
        'antigravity-acp',
      ]);
      const env = await readFile(join(dir, 'env'), 'utf8');
      // Over SSH it only prints the page: no browser opens on the computer that runs it.
      expect(env).toMatch(/^SSH_CONNECTION=/m);
      expect(env).toMatch(/^AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1$/m);
      expect(env).not.toMatch(/GEMINI_API_KEY|^DISPLAY=/m);
      await readFile(antigravityTokenPath(home));
    });

    it('yanlış kodda girişi başarısız sayar; vazgeçmeyi hata saymaz', async () => {
      const file = await fakeCli();
      const home = join(dir, 'home');
      await mkdir(home);
      const bad = await startAntigravityLogin(file, { PATH: '/usr/bin:/bin' }, { home, timeoutMs: 10_000 });
      bad.submit('wrong');
      expect(await bad.done).toEqual({ ok: false, error: 'agentTools.googleFailed' });
      const left = await startAntigravityLogin(file, { PATH: '/usr/bin:/bin' }, { home, timeoutMs: 10_000 });
      left.cancel();
      expect(await left.done).toEqual({ ok: false, error: null });
    });

    it('sayfa vermeyen CLI’da girişi başlatmaz', async () => {
      const file = join(dir, 'silent');
      await writeFile(file, '#!/bin/sh\necho "no link here"\nexit 3\n');
      await chmod(file, 0o755);
      await expect(
        startAntigravityLogin(file, { PATH: '/usr/bin:/bin' }, { home: dir, timeoutMs: 10_000 }),
      ).rejects.toThrow('agentTools.google');
    });
  });
});

describe('Antigravity aracı', () => {
  let dir: string;
  let t: TestServer;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'leafbot-antigravity-tool-'));
  });
  afterEach(async () => {
    await t?.dispose();
    await rm(dir, { recursive: true, force: true });
  });

  /** A release file holding a program named as Google's, made with the system's tar. */
  const releaseFile = async (version: string) => {
    const src = join(dir, `src-${version}`);
    await mkdir(src, { recursive: true });
    await writeFile(join(src, 'antigravity'), `#!/bin/sh\necho ${version}\n`);
    await chmod(join(src, 'antigravity'), 0o755);
    const file = join(dir, `release-${version}.tar.gz`);
    await new Promise<void>((resolve, reject) =>
      execFile('tar', ['-czf', file, '-C', src, 'antigravity'], (err) => (err ? reject(err) : resolve())),
    );
    return readFile(file);
  };

  /** GitHub as the service reads it: the latest release, and its file. */
  const github = (bytes: Buffer, o: { digest?: string } = {}) => {
    const url =
      'https://github.com/google-antigravity/antigravity-cli/releases/download/1.5.23/agy_cli_mac_arm64.tar.gz';
    const asked: string[] = [];
    const fetcher = (async (u: string) => {
      asked.push(u);
      if (u.endsWith('/releases/latest'))
        return new Response(
          JSON.stringify({
            tag_name: '1.5.23',
            assets: [
              { name: 'agy_cli_linux_x64.tar.gz', browser_download_url: url, digest: 'sha256:00', size: 1 },
              {
                name: 'agy_cli_mac_arm64.tar.gz',
                browser_download_url: url,
                digest: o.digest ?? `sha256:${createHash('sha256').update(bytes).digest('hex')}`,
                size: bytes.length,
              },
            ],
          }),
        );
      if (u === url) return new Response(bytes);
      return new Response('', { status: 404 });
    }) as unknown as typeof fetch;
    return { fetcher, asked };
  };

  const service = async (
    fetcher: typeof fetch,
    extra: Partial<ConstructorParameters<typeof AgentToolService>[1]> = {},
  ) => {
    t = await testServer({ onUserComputer: true });
    // tar runs for real; every other command is the program the test made.
    const run: Exec = (file, args, opts) => exec(file, args, opts);
    return new AgentToolService(t.services.ctx, {
      toolsDir: join(dir, 'tools'),
      path: async () => ['/usr/bin:/bin', ...ownBinDirs()].join(':'),
      run,
      home: dir,
      platform: 'darwin',
      arch: 'arm64',
      fetcher,
      openPage: async () => true,
      ...extra,
    });
  };

  it('Google’ın sürüm dosyasını indirip özetiyle doğrular, açar ve agy olarak bağlar', async () => {
    const { fetcher } = github(await releaseFile('1.5.23'));
    const s = await service(fetcher);
    const before = (await s.entries()).find((e) => e.id === 'antigravity')!;
    expect(before.tool).toBeNull();
    expect(before.install?.runs).toBe(true);
    await s.install('antigravity');
    await s.settled('antigravity');
    const home = join(dir, 'tools', 'antigravity');
    const link = await readlink(join(home, 'bin', 'agy'));
    expect(link).toMatch(/1\.5\.23-[0-9a-z]+\/antigravity$/);
    expect((await readdir(home)).sort()).toEqual(['bin', link.split('/').at(-2)!].sort());
    const after = (await s.entries()).find((e) => e.id === 'antigravity')!;
    expect(after.tool).toMatchObject({ version: '1.5.23', own: true, signedIn: false });
  });

  it('özeti tutmayan dosyayı kurmaz ve geride bir şey bırakmaz', async () => {
    const { fetcher } = github(await releaseFile('1.5.23'), { digest: `sha256:${'0'.repeat(64)}` });
    const s = await service(fetcher);
    await s.install('antigravity');
    await s.settled('antigravity');
    const entry = (await s.entries()).find((e) => e.id === 'antigravity')!;
    expect(entry.tool).toBeNull();
    expect(entry.installError).toMatch(/SHA-256/);
    expect(await readdir(join(dir, 'tools', 'antigravity'))).toEqual([]);
  });

  it('girişi sayfa ve yapıştırılan kodla yapar; çıkış girişi yalnızca bu klasörden siler', async () => {
    const { fetcher } = github(await releaseFile('1.5.23'));
    let made: { submitted: string[]; finish(ok: boolean): void } | null = null;
    const fakeLogin: typeof startAntigravityLogin = async (_file, _env, o) => {
      let finish!: (ok: boolean) => void;
      const done = new Promise<{ ok: boolean; error: 'agentTools.googleFailed' | null }>((resolve) => {
        finish = (ok) => resolve({ ok, error: ok ? null : 'agentTools.googleFailed' });
      });
      const submitted: string[] = [];
      made = { submitted, finish };
      const login: AntigravityLogin = {
        url: PAGE,
        submit: (code) => {
          if (code !== 'good') return false;
          submitted.push(code);
          void mkdir(join(o.home, 'antigravity-acp'), { recursive: true }).then(async () => {
            await writeFile(antigravityTokenPath(o.home), '{}');
            finish(true);
          });
          return true;
        },
        done,
        cancel: () => finish(false),
      };
      return login;
    };
    const opened: string[] = [];
    const s = await service(fetcher, {
      antigravityLogin: fakeLogin,
      openPage: async (u) => {
        opened.push(u);
        return true;
      },
    });
    await s.install('antigravity');
    await s.settled('antigravity');

    // Before a sign-in there is no code to take.
    expect(() => s.submitSignInCode('antigravity', 'good')).toThrow();
    const r = await s.signIn('antigravity', { local: true });
    expect(r).toMatchObject({ opened: true, url: PAGE, paste: true });
    expect(opened).toEqual([PAGE]);
    expect((await s.state('antigravity'))?.signingIn).toEqual({ url: PAGE, paste: true });
    expect(() => s.submitSignInCode('antigravity', 'kod var mı?')).toThrow();
    s.submitSignInCode('antigravity', 'good');
    await made!.submitted;
    await new Promise((resolve) => setTimeout(resolve, 50));
    s.forget('antigravity');
    const signed = await s.state('antigravity');
    expect(signed?.signedIn).toBe(true);
    expect(signed?.signingIn).toBeUndefined();
    expect(signed?.signOut).toBe(true);

    // From another device the page is given, not opened here.
    await s.signOut('antigravity');
    expect((await s.state('antigravity'))?.signedIn).toBe(false);
    const away = await s.signIn('antigravity', { local: false });
    expect(away.opened).toBe(false);
    s.cancelSignIn('antigravity');
  });
});

describe('Antigravity bir sunucuda', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'leafbot-antigravity-server-'));
  });
  afterEach(async () => {
    setOwnToolsDir(null);
    await rm(dir, { recursive: true, force: true });
  });

  it('her bota girişin kopyasını kendi klasöründe verir, oraya bırakılan bağlantının içine yazmaz', async () => {
    const shared = antigravityTokenPath(antigravityHome(dir));
    await mkdir(join(shared, '..'), { recursive: true });
    await writeFile(shared, '{"token":1}');
    const home = await antigravityBotHome(dir, 'bot1');
    expect(home).toBe(join(dir, 'antigravity-bots', 'bot1'));
    expect(await readFile(antigravityTokenPath(home), 'utf8')).toBe('{"token":1}');
    // The bot's commands leave a link where its copy goes: the next start removes it, not writes through it.
    const elsewhere = join(dir, 'elsewhere');
    await writeFile(elsewhere, 'kept');
    await rm(antigravityTokenPath(home));
    await symlink(elsewhere, antigravityTokenPath(home));
    await antigravityBotHome(dir, 'bot1');
    expect((await lstat(antigravityTokenPath(home))).isFile()).toBe(true);
    expect(await readFile(elsewhere, 'utf8')).toBe('kept');
    expect(await readFile(antigravityTokenPath(await antigravityBotHome(dir, null)), 'utf8')).toBe(
      '{"token":1}',
    );
    await expect(antigravityBotHome(dir, '../x')).rejects.toThrow();
  });

  it('sandbox’a çeviricisiz, girişi dosyada tutacak değişkenlerle girer', async () => {
    setOwnToolsDir(join(dir, 'tools'));
    const agy = join(dir, 'tools', 'antigravity', 'bin', 'agy');
    await mkdir(join(agy, '..'), { recursive: true });
    await writeFile(agy, '#!/bin/sh\n');
    await chmod(agy, 0o755);
    const opened: {
      id: string;
      command: { command: string; args: string[] };
      env: Record<string, string>;
    }[] = [];
    const engine = new AcpEngine({
      version: 'test',
      jail: {
        agents: ['codex', 'antigravity'],
        ready: () => true,
        open: async (id, command, _sandbox, env) => {
          opened.push({ id, command, env });
          throw new Error('stop here');
        },
      },
    });
    const req: TurnRequest = {
      turnId: 't1',
      threadId: 'th1',
      botId: 'b1',
      model: 'antigravity',
      prompt: 'Selam',
      sessionId: null,
      systemPrompt: '',
      locale: 'tr',
      sandbox: { cwd: dir, additionalDirectories: [], writable: [dir], internet: false, readOnly: false },
      shell: 'sandbox',
      tools: [],
      canUseTool: async () => ({ behavior: 'allow' }),
      onText: () => {},
      onSession: () => {},
      signal: new AbortController().signal,
    };
    await engine.run(req);
    expect(opened).toHaveLength(1);
    expect(opened[0]!.id).toBe('antigravity');
    expect(opened[0]!.command).toEqual({ command: agy, args: ['acp'] });
    expect(opened[0]!.env).toMatchObject({
      AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1',
      AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
    });
  });
});
