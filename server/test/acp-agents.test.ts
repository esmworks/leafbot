import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AcpAgentState, AcpCatalog, Bot } from '@leafbot/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { AcpEngine, agentEnv } from '../src/engine/acp';
import type { TurnRequest } from '../src/engine/types';
import { AcpAgentService, archiveKind, scrub, unsafeEntry, type Runner } from '../src/services/acp-agents';
import { parseAgent, type AcpRegistry } from '../src/services/acp-registry';
import { zip } from '../src/zip';
import { tarGz } from './fixtures/archives';
import { testServer, type TestServer } from './helpers';

const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');

/** The registry as the service reads it: a fixed list, no network. */
const registryOf = (agents: unknown[]) => {
  const list = agents.map((a) => parseAgent(a)!);
  return {
    read: async () => ({ agents: list, fetchedAt: 1, stale: false }),
    icon: async () => null,
  } as unknown as AcpRegistry;
};

const head = { id: 'demo', name: 'Demo', version: '1.0.0', description: 'Bir ajan' };
const URL_TGZ = 'https://example.com/releases/demo-1.0.0.tar.gz';

/** Answers each address with the bytes given for it; counts the calls. */
const net = (files: Record<string, Buffer | string>) => {
  const calls: string[] = [];
  const fetcher = (async (u: string) => {
    calls.push(String(u));
    const body = files[String(u)];
    return body === undefined ? new Response('yok', { status: 404 }) : new Response(body);
  }) as unknown as typeof fetch;
  return { fetcher, calls };
};

const platform = { platform: 'darwin' as const, arch: 'arm64' };
const tools = {
  has: async () => true,
  env: async () => ({ PATH: '/usr/bin:/bin', LEAFBOT_SECRET: 'x', ANTHROPIC_API_KEY: 'y' }),
};

describe('arşiv yolları', () => {
  it('mutlak ve üst klasöre çıkan adları tanır', () => {
    for (const bad of ['/etc/passwd', '../x', 'a/../../x', 'a/..', '..\\x', 'C:\\x', 'C:/x', '', '\\x'])
      expect(unsafeEntry(bad), bad).toBe(true);
    for (const ok of ['x', './x', 'a/b/c', 'a..b/c', '.hidden']) expect(unsafeEntry(ok), ok).toBe(false);
  });

  it('indirmenin türünü adresin yolundan çıkarır', () => {
    expect(archiveKind('https://x/a.tar.gz')).toBe('tar');
    expect(archiveKind('https://x/a.tar.bz2?x=1')).toBe('tar');
    expect(archiveKind('https://x/a.ZIP')).toBe('zip');
    expect(archiveKind('https://x/download/?file=muse-x86-linux')).toBe('raw');
    expect(archiveKind('https://x/sigit-win-amd64.exe')).toBe('raw');
  });

  it('günlüğe giren çıktıdan giriş bilgisini ve token’ı siler', () => {
    const out = scrub('fetch https://user:pw@registry.example/x failed _authToken=abc123 sonra');
    expect(out).not.toContain('pw@');
    expect(out).not.toContain('abc123');
  });
});

describe('kayıt defterinden ajan kurma', () => {
  let t: TestServer;
  afterEach(() => t.dispose());
  const setup = async (
    agents: unknown[],
    files: Record<string, Buffer | string> = {},
    runner?: Runner,
    extra = {},
  ) => {
    t = await testServer();
    const n = net(files);
    const svc = new AcpAgentService(t.services.ctx, {
      registry: registryOf(agents),
      fetcher: n.fetcher,
      ...(runner && { runner }),
      ...platform,
      ...tools,
      ...extra,
    });
    return { svc, n };
  };
  const binaryAgent = (archive: string, hash?: string, over: object = {}) => ({
    ...head,
    ...over,
    distribution: { binary: { 'darwin-aarch64': { archive, cmd: './demo', ...(hash && { sha256: hash }) } } },
  });
  const finish = async (svc: AcpAgentService, id = 'demo') => {
    await svc.start(id);
    await svc.settled();
    return svc.install!;
  };

  it('programı indirir, sağlama toplamını doğrular, açar, çalıştırılabilir yapar ve kaydeder', async () => {
    const archive = tarGz([
      { name: 'demo', data: '#!/bin/sh\necho merhaba\n' },
      { name: 'README', data: 'x' },
    ]);
    const { svc, n } = await setup([binaryAgent(URL_TGZ, sha(archive))], { [URL_TGZ]: archive });
    const job = await finish(svc);
    expect(job).toMatchObject({ id: 'demo', version: '1.0.0', status: 'done' });
    expect(n.calls).toEqual([URL_TGZ]);
    const file = join(svc.dir, 'demo', '1.0.0', 'demo');
    expect(readFileSync(file, 'utf8')).toContain('merhaba');
    expect(statSync(file).mode & 0o111).not.toBe(0);
    expect(await svc.resolve('demo')).toMatchObject({ name: 'Demo', command: file, args: [], env: {} });
    expect((await svc.added())[0]).toMatchObject({
      checksummed: true,
      how: 'binary',
      command: 'demo/1.0.0/demo',
    });
  });

  it('sağlama toplamı uyuşmazsa kurmaz, dosyaları siler ve ajanı kaydetmez', async () => {
    const archive = tarGz([{ name: 'demo', data: 'x' }]);
    const { svc } = await setup([binaryAgent(URL_TGZ, 'b'.repeat(64))], { [URL_TGZ]: archive });
    const job = await finish(svc);
    expect(job.status).toBe('failed');
    expect(svc.failure?.key).toBe('acpAgent.checksum');
    expect(existsSync(join(svc.dir, 'demo', '1.0.0'))).toBe(false);
    expect(await svc.added()).toEqual([]);
    expect(await svc.resolve('demo')).toBeNull();
  });

  it('sağlama toplamı olmayan kaydı kurar ve bunu kayıtta işaretler', async () => {
    const archive = tarGz([{ name: 'demo', data: 'x' }]);
    const { svc } = await setup([binaryAgent(URL_TGZ)], { [URL_TGZ]: archive });
    expect((await finish(svc)).status).toBe('done');
    expect((await svc.added())[0]!.checksummed).toBe(false);
    expect((await svc.catalog()).agents[0]).toMatchObject({ checksummed: false, how: 'binary' });
  });

  it('klasörün dışına yazan arşivi açmaz', async () => {
    const archive = tarGz([
      { name: 'demo', data: 'x' },
      { name: '../evil.txt', data: 'kötü' },
    ]);
    const { svc } = await setup([binaryAgent(URL_TGZ, sha(archive))], { [URL_TGZ]: archive });
    expect((await finish(svc)).status).toBe('failed');
    expect(svc.failure?.key).toBe('acpAgent.unsafeArchive');
    expect(existsSync(join(svc.dir, 'demo', 'evil.txt'))).toBe(false);
    expect(existsSync(join(svc.dir, 'evil.txt'))).toBe(false);
    expect(existsSync(join(svc.dir, 'demo', '1.0.0'))).toBe(false);
    expect(await svc.added()).toEqual([]);
  });

  it('bağlantı içeren arşivi açmaz', async () => {
    const archive = tarGz([
      { name: 'demo', data: 'x' },
      { name: 'kisayol', type: '2', link: '/etc' },
    ]);
    const { svc } = await setup([binaryAgent(URL_TGZ, sha(archive))], { [URL_TGZ]: archive });
    expect((await finish(svc)).status).toBe('failed');
    expect(svc.failure?.key).toBe('acpAgent.unsafeArchive');
    expect(existsSync(join(svc.dir, 'demo', '1.0.0', 'kisayol'))).toBe(false);
  });

  it('üst klasöre çıkan adı olan zip’i açmaz', async () => {
    const url = 'https://example.com/demo.zip';
    const archive = zip([
      { name: 'demo', data: Buffer.from('x'), modifiedAt: new Date() },
      { name: '../evil.txt', data: Buffer.from('kötü'), modifiedAt: new Date() },
    ]);
    const { svc } = await setup([binaryAgent(url, sha(archive))], { [url]: archive });
    expect((await finish(svc)).status).toBe('failed');
    expect(svc.failure?.key).toBe('acpAgent.unsafeArchive');
    expect(existsSync(join(svc.dir, 'demo', 'evil.txt'))).toBe(false);
    expect(existsSync(join(svc.dir, 'evil.txt'))).toBe(false);
  });

  it('düzgün bir zip’i açar', async () => {
    const url = 'https://example.com/demo.zip';
    const archive = zip([{ name: 'demo', data: Buffer.from('zip içi'), modifiedAt: new Date() }]);
    const { svc } = await setup([binaryAgent(url, sha(archive))], { [url]: archive });
    expect((await finish(svc)).status).toBe('done');
    expect(readFileSync(join(svc.dir, 'demo', '1.0.0', 'demo'), 'utf8')).toBe('zip içi');
  });

  it('komutu arşivin içinde bulamazsa kurmaz', async () => {
    const archive = tarGz([{ name: 'baska', data: 'x' }]);
    const { svc } = await setup([binaryAgent(URL_TGZ, sha(archive))], { [URL_TGZ]: archive });
    expect((await finish(svc)).status).toBe('failed');
    expect(svc.failure?.key).toBe('acpAgent.noCommand');
  });

  it('arşiv olmayan program dosyasını komutun adıyla kaydeder', async () => {
    const url = 'https://example.com/download/?file=demo-macos';
    const { svc } = await setup([binaryAgent(url, sha('#!/bin/sh\n'))], { [url]: '#!/bin/sh\n' });
    expect((await finish(svc)).status).toBe('done');
    expect(statSync(join(svc.dir, 'demo', '1.0.0', 'demo')).mode & 0o111).not.toBe(0);
  });

  it('hata dönen indirmeyi kurmadan bırakır', async () => {
    const { svc } = await setup([binaryAgent(URL_TGZ)], {});
    expect((await finish(svc)).status).toBe('failed');
    expect(svc.failure?.key).toBe('acpAgent.download');
    expect(existsSync(join(svc.dir, 'demo', '1.0.0'))).toBe(false);
  });

  it('npm paketini tam sürümle, betikleri kapalı ve sunucunun sırlarını vermeden kurar', async () => {
    const calls: { file: string; args: string[]; env: NodeJS.ProcessEnv }[] = [];
    const runner: Runner = async (file, args, { env }) => {
      calls.push({ file, args, env });
      const dir = args[args.indexOf('--prefix') + 1]!;
      mkdirSync(join(dir, 'node_modules', '@acme', 'demo'), { recursive: true });
      mkdirSync(join(dir, 'node_modules', '.bin'), { recursive: true });
      writeFileSync(
        join(dir, 'node_modules', '@acme', 'demo', 'package.json'),
        JSON.stringify({ bin: { demo: 'cli.js', other: 'o.js' } }),
      );
      writeFileSync(join(dir, 'node_modules', '.bin', 'demo'), '#!/bin/sh\n', { mode: 0o755 });
      return { stdout: '', stderr: '' };
    };
    const agent = {
      ...head,
      distribution: { npx: { package: '@acme/demo@1.0.0', args: ['--acp'], env: { DEMO_FLAG: '1' } } },
    };
    const { svc } = await setup([agent], {}, runner, { platform: 'linux', arch: 'x64' });
    expect((await finish(svc)).status).toBe('done');
    const target = join(svc.dir, 'demo', '1.0.0');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.file).toBe('npm');
    expect(calls[0]!.args).toEqual([
      'install',
      '--prefix',
      target,
      '--ignore-scripts',
      '--save-exact',
      '--no-audit',
      '--no-fund',
      '--loglevel=error',
      '@acme/demo@1.0.0',
    ]);
    expect(calls[0]!.env.LEAFBOT_SECRET).toBeUndefined();
    expect(calls[0]!.env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(await svc.resolve('demo')).toMatchObject({
      command: join(target, 'node_modules', '.bin', 'demo'),
      args: ['--acp'],
      env: { DEMO_FLAG: '1' },
    });
  });

  it('npm hata verirse hiçbir şey kaydetmez', async () => {
    const runner: Runner = async () => {
      throw Object.assign(new Error('x'), { stderr: 'E404 not found' });
    };
    const agent = { ...head, distribution: { npx: { package: 'demo@1.0.0' } } };
    const { svc } = await setup([agent], {}, runner, { platform: 'linux', arch: 'x64' });
    expect((await finish(svc)).status).toBe('failed');
    expect(svc.failure).toMatchObject({ key: 'acpAgent.npm' });
    expect(existsSync(join(svc.dir, 'demo', '1.0.0'))).toBe(false);
    expect(await svc.added()).toEqual([]);
  });

  it('uv aracını tam sürümle, kendi klasörüne ve yalnızca hazır paketlerle kurar', async () => {
    const calls: { file: string; args: string[]; env: NodeJS.ProcessEnv }[] = [];
    const runner: Runner = async (file, args, { env }) => {
      calls.push({ file, args, env });
      mkdirSync(env.UV_TOOL_BIN_DIR!, { recursive: true });
      writeFileSync(join(env.UV_TOOL_BIN_DIR!, 'demo-acp'), '#!/bin/sh\n', { mode: 0o755 });
      return { stdout: '', stderr: '' };
    };
    const agent = { ...head, distribution: { uvx: { package: 'demo-acp==1.0.0', args: ['-x'] } } };
    const { svc } = await setup([agent], {}, runner, { platform: 'linux', arch: 'x64' });
    expect((await finish(svc)).status).toBe('done');
    const target = join(svc.dir, 'demo', '1.0.0');
    expect(calls[0]).toMatchObject({
      file: 'uv',
      args: ['tool', 'install', '--no-build', 'demo-acp==1.0.0'],
    });
    expect(calls[0]!.env.UV_TOOL_DIR).toBe(join(target, 'tools'));
    expect(calls[0]!.env.UV_TOOL_BIN_DIR).toBe(join(target, 'bin'));
    expect(calls[0]!.env.LEAFBOT_SECRET).toBeUndefined();
    expect(await svc.resolve('demo')).toMatchObject({
      command: join(target, 'bin', 'demo-acp'),
      args: ['-x'],
    });
  });

  it('aracı olmayan bilgisayarda paket kurmayı reddeder', async () => {
    const agent = { ...head, distribution: { npx: { package: 'demo@1.0.0' } } };
    const { svc } = await setup([agent], {}, undefined, {
      platform: 'linux',
      arch: 'x64',
      has: async () => false,
    });
    expect((await svc.catalog()).agents[0]).toMatchObject({ how: 'npx', needs: 'npm' });
    await expect(svc.start('demo')).rejects.toMatchObject({ status: 400 });
  });

  it('bu bilgisayarda çalışmayan ya da listede olmayan ajanı kurmaz, listelemez', async () => {
    const other = {
      ...head,
      distribution: { binary: { 'linux-x86_64': { archive: URL_TGZ, cmd: './demo' } } },
    };
    const { svc, n } = await setup([other]);
    expect((await svc.catalog()).agents).toEqual([]);
    await expect(svc.start('demo')).rejects.toMatchObject({ status: 404 });
    await expect(svc.start('yok')).rejects.toMatchObject({ status: 404 });
    expect(n.calls).toEqual([]);
  });

  it('aynı anda yalnızca bir kurulum yürür; aynı sürüme yeniden kurmaz', async () => {
    const archive = tarGz([{ name: 'demo', data: 'x' }]);
    const { svc } = await setup([binaryAgent(URL_TGZ, sha(archive))], { [URL_TGZ]: archive });
    await svc.start('demo');
    await expect(svc.start('demo')).rejects.toMatchObject({ status: 409 });
    await expect(svc.remove('demo')).rejects.toMatchObject({ status: 409 });
    await svc.settled();
    await expect(svc.start('demo')).rejects.toMatchObject({ status: 409 });
  });

  it('aynı anda basılan iki Ekle düğmesinden yalnızca biri kurar', async () => {
    const archive = tarGz([{ name: 'demo', data: 'x' }]);
    const { svc } = await setup([binaryAgent(URL_TGZ, sha(archive))], { [URL_TGZ]: archive });
    const both = await Promise.allSettled([svc.start('demo'), svc.start('demo')]);
    expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(both.find((r) => r.status === 'rejected')).toMatchObject({ reason: { status: 409 } });
    await svc.settled();
  });

  it('üzerinde bot çalışan ajanı kaldırmaz; botlar başka yere geçince kaldırır', async () => {
    const archive = tarGz([{ name: 'demo', data: 'x' }]);
    const { svc } = await setup([binaryAgent(URL_TGZ, sha(archive))], { [URL_TGZ]: archive });
    await finish(svc);
    const bot = await t.bot({ engine: 'acp', model: 'demo' });
    await expect(svc.remove('demo')).rejects.toMatchObject({ status: 409, key: 'acpAgent.inUse' });
    await t.services.bots.update(bot.id, { engine: 'claude', model: 'sonnet' });
    await svc.remove('demo');
    expect(await svc.has('demo')).toBe(false);
  });

  it('günceller: yeni sürüm kaydedildikten sonra eskisini siler; kaldırınca her şey gider', async () => {
    const v1 = tarGz([{ name: 'demo', data: 'bir' }]);
    const v2 = tarGz([{ name: 'demo', data: 'iki' }]);
    const u2 = 'https://example.com/releases/demo-2.0.0.tar.gz';
    let current = binaryAgent(URL_TGZ, sha(v1));
    t = await testServer();
    const n = net({ [URL_TGZ]: v1, [u2]: v2 });
    const reg = {
      read: async () => ({ agents: [parseAgent(current)!], fetchedAt: 1, stale: false }),
      icon: async () => null,
    } as unknown as AcpRegistry;
    const make = () =>
      new AcpAgentService(t.services.ctx, { registry: reg, fetcher: n.fetcher, ...platform, ...tools });
    const svc = make();
    await finish(svc);
    expect((await svc.catalog()).agents[0]).toMatchObject({ addedVersion: '1.0.0', version: '1.0.0' });
    current = binaryAgent(u2, sha(v2), { version: '2.0.0' });
    expect((await svc.catalog()).agents[0]).toMatchObject({ addedVersion: '1.0.0', version: '2.0.0' });
    expect((await finish(svc)).status).toBe('done');
    expect(existsSync(join(svc.dir, 'demo', '1.0.0'))).toBe(false);
    expect(readFileSync(join(svc.dir, 'demo', '2.0.0', 'demo'), 'utf8')).toBe('iki');
    expect((await svc.added()).map((a) => a.version)).toEqual(['2.0.0']);
    // A restart reads the record back.
    const again = make();
    expect(await again.has('demo')).toBe(true);
    await again.remove('demo');
    expect(existsSync(join(svc.dir, 'demo'))).toBe(false);
    expect(await again.resolve('demo')).toBeNull();
    await expect(again.remove('demo')).rejects.toMatchObject({ status: 404 });
  });

  it('kayıt elle değiştirilip komut klasörün dışına gösterirse başlatmaz', async () => {
    const { svc } = await setup([]);
    const { schema } = await import('../src/db');
    await t.services.ctx.db.insert(schema.kv).values({
      key: 'acp.agents',
      value: {
        agents: [
          { id: 'x', name: 'X', version: '1', how: 'binary', command: '../../bin/sh', args: [], env: {} },
        ],
      },
    });
    expect(await svc.resolve('x')).toBeNull();
  });
});

describe('ajan kataloğu yolları', () => {
  let t: TestServer;
  afterEach(() => t.dispose());
  const archive = tarGz([{ name: 'demo', data: '#!/bin/sh\n' }]);
  const agent = (hash: string) => ({
    ...head,
    icon: 'https://cdn.example.com/demo.svg',
    distribution: { binary: { 'darwin-aarch64': { archive: URL_TGZ, cmd: './demo', sha256: hash } } },
  });
  const serve = async (over = {}, hash = sha(archive)) => {
    t = await testServer(over);
    const n = net({ [URL_TGZ]: archive });
    const svc = new AcpAgentService(t.services.ctx, {
      registry: registryOf([agent(hash)]),
      fetcher: n.fetcher,
      ...platform,
      ...tools,
    });
    Object.assign(t.services, { acpAgents: svc });
    return svc;
  };

  it('yalnızca sahip görür, kurar ve kaldırır', async () => {
    const svc = await serve();
    const member = await t.person('ayse');
    expect((await member.api('GET', '/api/acp-registry')).status).toBe(403);
    expect((await member.api('POST', '/api/acp-registry/demo/install')).status).toBe(403);
    expect((await member.api('DELETE', '/api/acp-registry/demo')).status).toBe(403);
    expect((await member.api('GET', '/api/acp-registry/demo/icon')).status).toBe(403);
    expect(await svc.added()).toEqual([]);

    const list = (await t.api<AcpCatalog>('GET', '/api/acp-registry')).body;
    expect(list.agents.map((a) => a.id)).toEqual(['demo']);
    expect((await t.api('POST', '/api/acp-registry/demo/install')).status).toBe(202);
    await svc.settled();
    expect((await t.api<AcpCatalog>('GET', '/api/acp-registry')).body).toMatchObject({
      agents: [{ id: 'demo', addedVersion: '1.0.0' }],
      install: { status: 'done' },
    });
    expect((await t.api('DELETE', '/api/acp-registry/demo')).status).toBe(200);
    expect(
      (await t.api<AcpCatalog>('GET', '/api/acp-registry')).body.agents[0]!.addedVersion,
    ).toBeUndefined();
  });

  it('Codex köprüsünü kaldırınca botları uygulamanın kendi Codex’ine geçirir; Codex yoksa kaldırmaz', async () => {
    t = await testServer();
    const bridge = { ...agent(sha(archive)), id: 'codex-acp', name: 'Codex ACP' };
    const svc = new AcpAgentService(t.services.ctx, {
      registry: registryOf([bridge]),
      fetcher: net({ [URL_TGZ]: archive }).fetcher,
      ...platform,
      ...tools,
    });
    let codexHere = false;
    Object.assign(t.services, { acpAgents: svc });
    Object.assign(t.services.agentTools, {
      state: async (id: string) => (id === 'codex' && codexHere ? { version: '1.0.0' } : null),
    });
    expect((await t.api('POST', '/api/acp-registry/codex-acp/install')).status).toBe(202);
    await svc.settled();
    const bot = await t.bot({ engine: 'acp', model: 'codex-acp' });
    await t.services.bots.update(bot.id, { agentModel: 'gpt-5.2-codex/high' });

    expect((await t.api('DELETE', '/api/acp-registry/codex-acp')).status).toBe(409);
    codexHere = true;
    expect((await t.api('DELETE', '/api/acp-registry/codex-acp')).status).toBe(200);
    expect(await svc.has('codex-acp')).toBe(false);
    expect(await t.services.bots.get(bot.id)).toMatchObject({
      engine: 'acp',
      model: 'codex',
      agentModel: '',
    });
  });

  it('başarısız kurulumun nedenini kullanıcının dilinde verir', async () => {
    const svc = await serve({}, 'c'.repeat(64));
    await t.api('POST', '/api/acp-registry/demo/install');
    await svc.settled();
    const got = (await t.api<AcpCatalog>('GET', '/api/acp-registry')).body;
    expect(got.install).toMatchObject({ status: 'failed' });
    expect(got.install!.error).toContain('sağlama toplamı');
  });

  it('sunucu sahibin bilgisayarında değilse hepsini reddeder', async () => {
    const svc = await serve({ onUserComputer: false });
    expect((await t.api('GET', '/api/acp-registry')).status).toBe(400);
    expect((await t.api('POST', '/api/acp-registry/demo/install')).status).toBe(400);
    expect((await t.api('DELETE', '/api/acp-registry/demo')).status).toBe(400);
    expect((await t.api('GET', '/api/acp-registry/demo/icon')).status).toBe(400);
    expect(await svc.added()).toEqual([]);
  });

  it('kimlik yoluna sızan karakterleri kabul etmez', async () => {
    await serve();
    expect((await t.api('POST', '/api/acp-registry/..%2Fx/install')).status).toBeGreaterThanOrEqual(400);
    expect((await t.api('DELETE', '/api/acp-registry/A..B')).status).toBe(400);
  });

  it('eklenen ajan seçilebilir olur; bilinmeyen kimlik yine reddedilir', async () => {
    const svc = await serve();
    const before = (await t.api<AcpAgentState[]>('GET', '/api/acp-agents')).body;
    expect(before.map((a) => a.id)).toEqual([
      'gemini',
      'antigravity',
      'codex',
      'opencode',
      'kimi',
      'pi',
      'codezal',
    ]);
    expect((await t.api('POST', '/api/bots', { name: 'D', engine: 'acp', model: 'demo' })).status).toBe(400);

    await t.api('POST', '/api/acp-registry/demo/install');
    await svc.settled();
    const after = (await t.api<AcpAgentState[]>('GET', '/api/acp-agents')).body;
    expect(after.at(-1)).toMatchObject({
      id: 'demo',
      name: 'Demo',
      installed: true,
      added: true,
      version: '1.0.0',
    });
    const bot = await t.bot({ engine: 'acp', model: 'demo' });
    expect(bot.model).toBe('demo');
    expect((await t.api('POST', '/api/bots', { name: 'X', engine: 'acp', model: 'demoo' })).status).toBe(400);
    expect((await t.api('POST', '/api/bots', { name: 'X', engine: 'acp', model: '../demo' })).status).toBe(
      400,
    );

    const member = await t.person('ayse');
    const other = await t.bot();
    await t.api('PUT', `/api/bots/${other.id}/access`, { everyone: 'edit', people: {} });
    expect(
      (await member.api('PATCH', `/api/bots/${other.id}`, { engine: 'acp', model: 'demo' })).status,
    ).toBe(403);
    expect(
      (await t.api<Bot>('PATCH', `/api/bots/${other.id}`, { engine: 'acp', model: 'demo' })).status,
    ).toBe(200);
  });

  it('simgeyi sunucu üzerinden verir', async () => {
    await serve();
    Object.assign(t.services.acpAgents.registry, {
      icon: async () => '<svg xmlns="http://www.w3.org/2000/svg"/>',
    });
    expect((await t.api<{ svg: string }>('GET', '/api/acp-registry/demo/icon')).body.svg).toContain('<svg');
    Object.assign(t.services.acpAgents.registry, { icon: async () => null });
    expect((await t.api('GET', '/api/acp-registry/demo/icon')).status).toBe(404);
  });
});

describe('motor eklenen ajanı çözer', () => {
  const req = (model: string): TurnRequest => ({
    turnId: 't1',
    threadId: 'th1',
    botId: 'b1',
    model,
    prompt: 'Selam',
    sessionId: null,
    systemPrompt: '',
    locale: 'tr',
    sandbox: { cwd: '/tmp', additionalDirectories: [], writable: [], internet: true, readOnly: false },
    shell: 'sandbox',
    tools: [],
    canUseTool: async () => ({ behavior: 'allow' }),
    onText: () => {},
    onSession: () => {},
    signal: new AbortController().signal,
  });
  const env = { PATH: '/usr/bin:/bin' };
  const messageOf = (out: Awaited<ReturnType<AcpEngine['run']>>) => (out.ok ? '' : out.message);

  it('eklenmemiş kimliği bilinmeyen sayar', async () => {
    const out = await new AcpEngine({ version: 't', env, added: async () => null }).run(req('demo'));
    expect(out.ok).toBe(false);
    expect(messageOf(out)).toContain('bilinen bir kodlama ajanı değil');
  });

  it('eklenen ajanı kaydındaki komutla başlatır; olmayan komutu adıyla söyler', async () => {
    const out = await new AcpEngine({
      version: 't',
      env,
      added: async (id) =>
        id === 'demo'
          ? { name: 'Demo Ajan', command: '/yok/boyle/bir/komut', args: ['--acp'], env: {} }
          : null,
    }).run(req('demo'));
    expect(out.ok).toBe(false);
    expect(messageOf(out)).toContain('Demo Ajan');
    expect(messageOf(out)).toContain('/yok/boyle/bir/komut');
  });

  it('aynı kimlikli yerleşik ajanın önüne geçer, kaldırılınca yerleşiğe döner', async () => {
    const added = await new AcpEngine({
      version: 't',
      env,
      added: async () => ({ name: 'Ekli Gemini', command: '/yok/gemini', args: [], env: {} }),
    }).run(req('gemini'));
    expect(messageOf(added)).toContain('/yok/gemini');
    const builtIn = await new AcpEngine({
      version: 't',
      env,
      added: async () => null,
      commands: { gemini: { command: '/yok/yerlesik', args: [] } },
    }).run(req('gemini'));
    expect(messageOf(builtIn)).toContain('/yok/yerlesik');
  });

  it('OpenCode’un sorma kurallarını kayıt defterindeki OpenCode kimliklerine de uygular', () => {
    expect(agentEnv({ PATH: '/bin' }, 'opencode-v2').OPENCODE_CONFIG_CONTENT).toContain('ask');
    expect(agentEnv({ PATH: '/bin' }, 'opencode').OPENCODE_CONFIG_CONTENT).toContain('ask');
    expect(agentEnv({ PATH: '/bin' }, 'opencodex')).toEqual({ PATH: '/bin' });
  });
});
