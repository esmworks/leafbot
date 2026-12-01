import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AcpAgentState, AcpAgentTool } from '@leafbot/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  AGENT_TOOLS,
  installedBy,
  knownDirs,
  latestVersion,
  newer,
  parseVersion,
  signedIn,
  updateCommand,
  which,
  withDirs,
  type Exec,
} from '../src/engine/agent-tools';
import { AgentToolService, shellWord } from '../src/services/agent-tools';
import { testServer, type TestServer } from './helpers';

describe('kodlama ajanlarının araçları', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'leafbot-agent-tools-'));
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  const tool = async (name: string, at = join(dir, 'bin')) => {
    await mkdir(at, { recursive: true });
    const file = join(at, name);
    await writeFile(file, '#!/bin/sh\n');
    await chmod(file, 0o755);
    return file;
  };

  it('sürümü yazdığından okur ve karşılaştırır', () => {
    expect(parseVersion('codex-cli 0.172.0')).toBe('0.172.0');
    expect(parseVersion('0.71.1\n')).toBe('0.71.1');
    expect(parseVersion('dsh 0.2.2-rc.1')).toBe('0.2.2-rc.1');
    expect(parseVersion('no version')).toBeNull();
    expect(newer('0.173.0', '0.172.9')).toBe(true);
    expect(newer('1.10.0', '1.9.0')).toBe(true);
    expect(newer('1.2.0', '1.2.0')).toBe(false);
    expect(newer('1.2.0', '1.2.0-rc.1')).toBe(true);
    expect(newer('1.2.0-rc.1', '1.2.0')).toBe(false);
    expect(newer('latest', '1.0.0')).toBe(false);
  });

  it('bilinen klasörleri yolun sonuna bir kez ekler; aracı ilk bulunduğu yerde bulur', async () => {
    expect(knownDirs('/h', 'darwin')).toContain('/h/.opencode/bin');
    expect(knownDirs('/h', 'win32')).toEqual([]);
    expect(withDirs('/a:/b', ['/b', '/c'])).toBe('/a:/b:/c');
    const second = await tool('codex', join(dir, 'two'));
    await mkdir(join(dir, 'one', 'codex'), { recursive: true });
    // A folder of the same name is not the tool.
    expect(await which('codex', `${join(dir, 'one')}:${join(dir, 'two')}`)).toBe(second);
    expect(await which('gemini', join(dir, 'two'))).toBeNull();
  });

  it('kurulumu kimin yaptığını dosyanın gerçek yerinden anlar', async () => {
    const real = await tool('cli.js', join(dir, 'prefix', 'lib', 'node_modules', '@google', 'gemini-cli'));
    await mkdir(join(dir, 'prefix', 'bin'), { recursive: true });
    await symlink(real, join(dir, 'prefix', 'bin', 'gemini'));
    const npm = await installedBy(join(dir, 'prefix', 'bin', 'gemini'));
    expect(npm).toEqual({ npm: expect.stringContaining('prefix') as string });
    const brewed = await tool('codex', join(dir, 'Cellar', 'codex', '1.0', 'bin'));
    expect(await installedBy(brewed)).toBe('brew');
    expect(await installedBy(await tool('kimi'))).toBe('other');
  });

  it('kendi güncelleme komutunu yeğler; Homebrew kurulumunu kişiye bırakır; npm ile kurulanı yerinde günceller', () => {
    expect(updateCommand(AGENT_TOOLS.codex, '/x/codex', 'other')).toEqual({
      run: { file: '/x/codex', args: ['update'] },
      manual: 'codex update',
    });
    expect(updateCommand(AGENT_TOOLS.codex, '/x/codex', 'brew')).toEqual({
      run: null,
      manual: 'brew upgrade codex',
    });
    expect(updateCommand(AGENT_TOOLS.gemini, '/p/bin/gemini', { npm: '/p' })).toEqual({
      run: { file: '/p/bin/npm', args: ['install', '-g', '--prefix', '/p', '@google/gemini-cli@latest'] },
      manual: 'npm install -g @google/gemini-cli@latest',
    });
    expect(updateCommand(AGENT_TOOLS.gemini, '/x/gemini', 'other').run).toBeNull();
  });

  it('en yeni sürümü npm’den ya da aracın kendi notundan okur', async () => {
    const asked: string[] = [];
    const fetcher = (async (url: string) => {
      asked.push(url);
      return new Response(JSON.stringify({ version: '0.173.0' }));
    }) as unknown as typeof fetch;
    expect(await latestVersion({ npm: '@openai/codex' }, { fetcher })).toBe('0.173.0');
    expect(asked).toEqual(['https://registry.npmjs.org/@openai%2Fcodex/latest']);
    const failing = (async () => new Response('', { status: 500 })) as unknown as typeof fetch;
    expect(await latestVersion({ npm: 'x' }, { fetcher: failing })).toBeNull();
    await mkdir(join(dir, '.kimi-code', 'updates'), { recursive: true });
    await writeFile(join(dir, '.kimi-code', 'updates', 'latest.json'), JSON.stringify({ latest: '0.29.0' }));
    expect(await latestVersion(AGENT_TOOLS.kimi.latest!, { home: dir })).toBe('0.29.0');
    expect(await latestVersion(AGENT_TOOLS.kimi.latest!, { home: join(dir, 'none') })).toBeNull();
  });

  it('girişi aracın komutundan ya da yalnızca dosyanın varlığından anlar', async () => {
    const run =
      (code: number): Exec =>
      async () => ({ code, stdout: '', stderr: '' });
    expect(await signedIn(AGENT_TOOLS.codex, '/x/codex', {}, { run: run(0) })).toBe(true);
    expect(await signedIn(AGENT_TOOLS.codex, '/x/codex', {}, { run: run(1) })).toBe(false);
    expect(await signedIn(AGENT_TOOLS.codex, '/x/codex', {}, { run: run(-1) })).toBeNull();
    expect(await signedIn(AGENT_TOOLS.gemini, '/x', {}, { home: dir })).toBe(false);
    expect(await signedIn(AGENT_TOOLS.gemini, '/x', { GEMINI_API_KEY: 'k' }, { home: dir })).toBe(true);
    await mkdir(join(dir, '.gemini'));
    await writeFile(join(dir, '.gemini', 'oauth_creds.json'), '{}');
    expect(await signedIn(AGENT_TOOLS.gemini, '/x', {}, { home: dir })).toBe(true);
    expect(await signedIn(AGENT_TOOLS.opencode, '/x', {}, { home: dir })).toBeNull();
  });

  it('kabukta sözcükleri tırnaklar', () => {
    expect(shellWord('/usr/bin/codex')).toBe('/usr/bin/codex');
    expect(shellWord("/A Folder/it's")).toBe(`'/A Folder/it'\\''s'`);
  });

  describe('sunucuda', () => {
    let t: TestServer;
    afterEach(() => t.dispose());

    const service = (
      t: TestServer,
      run: Exec,
      extra: Partial<ConstructorParameters<typeof AgentToolService>[1]> = {},
    ) =>
      new AgentToolService(t.services.ctx, {
        path: async () => join(dir, 'bin'),
        run,
        home: dir,
        fetcher: (async () =>
          new Response(JSON.stringify({ version: '0.173.0' }))) as unknown as typeof fetch,
        ...extra,
      });

    it('sürümü, yeni sürümü ve girişi söyler; güncellemeyi arka planda çalıştırır', async () => {
      t = await testServer({ onUserComputer: true });
      const codex = await tool('codex');
      const ran: string[][] = [];
      let version = '0.172.0';
      const run: Exec = async (file, args) => {
        ran.push([file, ...args]);
        if (args[0] === '--version') return { code: 0, stdout: `codex-cli ${version}`, stderr: '' };
        if (args[0] === 'login') return { code: 1, stdout: 'Not logged in', stderr: '' };
        if (args[0] === 'update') {
          version = '0.173.0';
          return { code: 0, stdout: '', stderr: '' };
        }
        return { code: 2, stdout: '', stderr: 'no' };
      };
      const s = service(t, run);
      expect(await s.state('codex')).toMatchObject({
        version: '0.172.0',
        latest: '0.173.0',
        signedIn: false,
        update: { command: 'codex update', runs: true },
        signIn: 'codex login',
      } satisfies Partial<AcpAgentTool>);
      expect(await s.state('gemini')).toBeNull();
      await s.update('codex');
      await s.settled('codex');
      expect(ran).toContainEqual([codex, 'update']);
      const after = await s.state('codex');
      expect(after?.version).toBe('0.173.0');
      expect(after?.latest).toBeNull();
      expect(after?.update).toBeUndefined();
    });

    it('başarısız güncellemenin nedenini gösterir; girişi terminalde açar', async () => {
      t = await testServer({ onUserComputer: true });
      const kimi = await tool('kimi');
      const run: Exec = async (_file, args) =>
        args[0] === 'upgrade'
          ? { code: 1, stdout: '', stderr: 'network down' }
          : { code: 0, stdout: '0.28.1', stderr: '' };
      const opened: string[] = [];
      const s = service(t, run, {
        openTerminal: async (c) => {
          opened.push(c);
          return true;
        },
      });
      await s.update('kimi');
      await s.settled('kimi');
      expect((await s.state('kimi'))?.updateError).toBe('network down');
      expect(await s.signIn('kimi')).toEqual({ opened: true, command: 'kimi login' });
      expect(opened).toEqual([`${kimi} login`]);
    });

    it('gizlenen yerleşik ajan botlara sunulmaz, katalogda gizli görünür; yalnızca sahip gizler', async () => {
      t = await testServer({ onUserComputer: true });
      expect((await t.api('PUT', '/api/acp-agents/gemini/hidden', { hidden: true })).status).toBe(200);
      const ids = (await t.api<AcpAgentState[]>('GET', '/api/acp-agents')).body.map((a) => a.id);
      expect(ids).not.toContain('gemini');
      expect(ids).toContain('codex');
      await t.api('PUT', '/api/acp-agents/gemini/hidden', { hidden: false });
      expect((await t.api<AcpAgentState[]>('GET', '/api/acp-agents')).body.map((a) => a.id)).toContain(
        'gemini',
      );
      expect((await t.api('PUT', '/api/acp-agents/nope/hidden', { hidden: true })).status).toBe(404);
      const member = await t.person('ayse');
      expect((await member.api('PUT', '/api/acp-agents/gemini/hidden', { hidden: true })).status).toBe(403);
      expect((await member.api('GET', '/api/acp-agents/gemini/tool')).status).toBe(403);
    });
  });
});
