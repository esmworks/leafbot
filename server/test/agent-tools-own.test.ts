import { chmod, mkdir, mkdtemp, readdir, readlink, rm, writeFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AcpAgentToolEntry } from '@leafbot/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { installedBy, ownBinDirs, updateCommand, AGENT_TOOLS, type Exec } from '../src/engine/agent-tools';
import type { CodexLogin } from '../src/engine/codex-account';
import { AgentToolService } from '../src/services/agent-tools';
import { testServer, type TestServer } from './helpers';

describe('Leaf Bot’un kendi kurduğu araçlar', () => {
  let dir: string;
  let t: TestServer;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'leafbot-own-tools-'));
  });
  afterEach(async () => {
    await t?.dispose();
    await rm(dir, { recursive: true, force: true });
  });

  const program = async (file: string) => {
    await mkdir(join(file, '..'), { recursive: true });
    await writeFile(file, '#!/bin/sh\n');
    await chmod(file, 0o755);
  };

  /**
   * npm as the service runs it: "installs" by writing the package's program under the prefix, the
   * platform's own program for OpenCode; a version is read from the file's folder name.
   */
  const fakeNpm = (o: { fail?: boolean; silent?: boolean } = {}) => {
    const ran: string[][] = [];
    const run: Exec = async (file, args) => {
      ran.push([file, ...args]);
      if (file.endsWith('npm')) {
        if (o.fail) return { code: 1, stdout: '', stderr: 'E404 not found' };
        const prefix = args[args.indexOf('--prefix') + 1]!;
        const spec = args.at(-1)!;
        if (spec.startsWith('opencode-ai@'))
          await program(join(prefix, 'node_modules', 'opencode-darwin-arm64', 'bin', 'opencode'));
        else
          await program(
            join(prefix, 'node_modules', '.bin', spec.startsWith('@openai/codex') ? 'codex' : 'x'),
          );
        return { code: 0, stdout: '', stderr: '' };
      }
      if (args[0] === '--version') {
        if (o.silent) return { code: 1, stdout: '', stderr: 'crash' };
        const m = /(\d+\.\d+\.\d+)-/.exec(realpathSync(file));
        return { code: 0, stdout: `v ${m?.[1] ?? '0.0.0'}`, stderr: '' };
      }
      if (args[0] === 'logout') return { code: 0, stdout: '', stderr: '' };
      return { code: 1, stdout: '', stderr: '' };
    };
    return { run, ran };
  };

  const service = async (
    run: Exec,
    extra: Partial<ConstructorParameters<typeof AgentToolService>[1]> = {},
  ) => {
    t = await testServer({ onUserComputer: true });
    const tools = join(dir, 'tools');
    await program(join(dir, 'bin', 'npm'));
    let latest = '1.0.0';
    const s = new AgentToolService(t.services.ctx, {
      toolsDir: tools,
      // The PATH holds npm, then the app's own folders, as `shellPath` gives them.
      path: async () => [join(dir, 'bin'), ...ownBinDirs()].join(':'),
      run,
      home: dir,
      platform: 'darwin',
      arch: 'arm64',
      fetcher: (async () => new Response(JSON.stringify({ version: latest }))) as unknown as typeof fetch,
      codex: {
        account: async () => ({ signedIn: false, email: null, apiKey: false }),
        login: async () => fakeLogin(),
      },
      ...extra,
    });
    return { s, tools, setLatest: (v: string) => (latest = v) };
  };

  let finishLogin: (r: { ok: boolean; error: string | null }) => void = () => {};
  let cancelled = 0;
  const fakeLogin = (code: string | null = null): CodexLogin => {
    const done = new Promise<{ ok: boolean; error: string | null }>((r) => (finishLogin = r));
    const finish = finishLogin;
    return {
      url: code ? 'https://auth.openai.com/device' : 'https://auth.openai.com/oauth?x=1',
      code,
      done,
      cancel: () => {
        cancelled++;
        finish({ ok: false, error: null });
      },
    };
  };

  it('kurulu olmayanı kendi klasörüne kurar, sürümü okuyunca bağlar; günceller ve eskisini siler', async () => {
    const { run, ran } = fakeNpm();
    const { s, tools, setLatest } = await service(run);
    expect(await s.state('codex')).toBeNull();
    const entry = (await s.entries()).find((e) => e.id === 'codex');
    expect(entry).toMatchObject({ tool: null, install: { runs: true } });

    await s.install('codex');
    await s.settled('codex');
    const npm = ran.find((r) => r[0]!.endsWith('npm'))!;
    expect(npm).toEqual(expect.arrayContaining(['install', '--ignore-scripts', '@openai/codex@1.0.0']));
    const state = await s.state('codex');
    expect(state).toMatchObject({ version: '1.0.0', own: true, path: join(tools, 'codex', 'bin', 'codex') });
    expect(await installedBy(join(tools, 'codex', 'bin', 'codex'))).toBe('leafbot');
    // The tool's own update would put the new version elsewhere: the app installs it again.
    expect(updateCommand(AGENT_TOOLS.codex, join(tools, 'codex', 'bin', 'codex'), 'leafbot').run).toBeNull();

    setLatest('1.1.0');
    expect((await s.check('codex'))?.update).toEqual({ command: '', runs: true });
    await s.update('codex');
    await s.settled('codex');
    expect((await s.state('codex'))?.version).toBe('1.1.0');
    expect((await readdir(join(tools, 'codex'))).sort()).toEqual([expect.stringMatching(/^1\.1\.0-/), 'bin']);
  });

  it('OpenCode’un platform programını doğrudan bağlar', async () => {
    const { run } = fakeNpm();
    const { s, tools } = await service(run);
    await s.install('opencode');
    await s.settled('opencode');
    expect(await readlink(join(tools, 'opencode', 'bin', 'opencode'))).toMatch(
      /node_modules\/opencode-darwin-arm64\/bin\/opencode$/,
    );
  });

  it('çalışmayan ya da kurulamayan sürümü bağlamaz, nedenini söyler; Kimi’yi kendisi kurmaz', async () => {
    const silent = fakeNpm({ silent: true });
    const { s, tools } = await service(silent.run);
    await s.install('codex');
    await s.settled('codex');
    expect(await s.state('codex')).toBeNull();
    expect((await s.entries()).find((e) => e.id === 'codex')?.installError).toContain('--version');
    expect(await readdir(join(tools, 'codex'))).toEqual([]);
    await expect(s.install('kimi')).rejects.toMatchObject({ key: 'agentTools.cannotInstall' });
    expect((await s.entries()).find((e) => e.id === 'kimi')?.install).toEqual({ runs: false, command: '' });
  });

  it('npm yoksa kurmaz', async () => {
    const { run } = fakeNpm();
    const { s } = await service(run, { path: async () => ownBinDirs().join(':') });
    await expect(s.install('gemini')).rejects.toMatchObject({ key: 'agentTools.noNpm' });
  });

  it('Codex’e bu bilgisayarda tarayıcıyla, başka cihazdan kodla girer; çıkış yapar; modelleri gizler', async () => {
    const { run, ran } = fakeNpm();
    const pages: string[] = [];
    let mode = '';
    let signed = false;
    const { s } = await service(run, {
      openPage: async (u) => {
        pages.push(u);
        return true;
      },
      codex: {
        account: async () => ({ signedIn: signed, email: signed ? 'a@b.test' : null, apiKey: false }),
        login: async (_f, _e, o) => {
          mode = o.mode;
          return fakeLogin(o.mode === 'code' ? 'ABCD-1234' : null);
        },
      },
    });
    await s.install('codex');
    await s.settled('codex');

    const local = await s.signIn('codex', { local: true });
    expect(local).toMatchObject({ opened: true, url: 'https://auth.openai.com/oauth?x=1' });
    expect(mode).toBe('browser');
    expect(pages).toEqual(['https://auth.openai.com/oauth?x=1']);
    expect((await s.state('codex'))?.signingIn).toEqual({ url: 'https://auth.openai.com/oauth?x=1' });

    // From another device the browser sign-in cannot come back here: a code is given instead.
    const remote = await s.signIn('codex', { local: false });
    expect(remote).toMatchObject({ opened: false, code: 'ABCD-1234' });
    expect(pages).toHaveLength(1);
    // The browser's sign-in is ended, so its Codex does not wait on until it times out.
    expect(cancelled).toBe(1);

    signed = true;
    finishLogin({ ok: true, error: null });
    await new Promise((r) => setTimeout(r, 0));
    const after = await s.state('codex');
    expect(after).toMatchObject({ signedIn: true, account: 'a@b.test', signOut: true });
    expect(after?.signingIn).toBeUndefined();

    signed = false;
    await s.signOut('codex');
    expect(ran.some((r) => r[1] === 'logout')).toBe(true);
    // What was kept of the account is read anew, not shown as still signed in.
    expect((await s.state('codex'))?.signedIn).toBe(false);

    expect(await s.setModelHidden('codex', 'gpt-old', true)).toEqual(['gpt-old']);
    expect((await s.state('codex'))?.hiddenModels).toEqual(['gpt-old']);
    expect(await s.setModelHidden('codex', 'gpt-old', false)).toEqual([]);
  });

  it('kurma, giriş ve gizleme yolları yalnızca sahibe açık', async () => {
    t = await testServer({ onUserComputer: true });
    const list = await t.api<AcpAgentToolEntry[]>('GET', '/api/agent-tools');
    expect(list.status).toBe(200);
    expect(list.body.map((e) => e.id)).toEqual([
      'gemini',
      'antigravity',
      'codex',
      'opencode',
      'kimi',
      'pi',
      'codezal',
    ]);
    const guest = await t.person('ayse', 'admin');
    for (const [method, path, body] of [
      ['GET', '/api/agent-tools', undefined],
      ['POST', '/api/acp-agents/codex/install', {}],
      ['POST', '/api/acp-agents/codex/check', {}],
      ['POST', '/api/acp-agents/codex/sign-out', {}],
      ['DELETE', '/api/acp-agents/codex/sign-in', undefined],
      ['POST', '/api/acp-agents/antigravity/sign-in/code', { code: 'x' }],
      ['PUT', '/api/acp-agents/codex/hidden-models', { model: 'x', hidden: true }],
    ] as const)
      expect((await guest.api(method, path, body)).status).toBe(403);
  });
});
