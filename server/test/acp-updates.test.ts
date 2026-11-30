import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AcpAgentService, type Timers } from '../src/services/acp-agents';
import { parseAgent, type AcpRegistry } from '../src/services/acp-registry';
import { CHECK_EVERY_MS, dueForCheck, isNewer, maySwitchNow, updatesFor } from '../src/services/acp-updates';
import { tarGz } from './fixtures/archives';
import { testServer, type TestServer } from './helpers';

const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');

describe('güncelleme kararları', () => {
  it('yalnızca daha yeni sürümü yeni sayar; geri dönen kayıt defterine uymaz', () => {
    expect(isNewer('1.0.0', '1.0.1')).toBe(true);
    expect(isNewer('1.9.0', '1.10.0')).toBe(true);
    expect(isNewer('1.0.0', '1.0.0')).toBe(false);
    expect(isNewer('2.0.0', '1.9.9')).toBe(false);
    expect(isNewer('v1.2', '1.2.0')).toBe(false);
    expect(isNewer('1.0.0-beta', '1.0.0')).toBe(true);
    // Not numbers: the registry names the one it wants.
    expect(isNewer('nightly-a', 'nightly-b')).toBe(true);
  });

  it('denetim yalnızca bir aralık geçince, hiç yapılmadıysa ya da saat geri gittiyse zamanı gelir', () => {
    expect(dueForCheck(null, 1000)).toBe(true);
    expect(dueForCheck(1000, 1000 + CHECK_EVERY_MS - 1)).toBe(false);
    expect(dueForCheck(1000, 1000 + CHECK_EVERY_MS)).toBe(true);
    expect(dueForCheck(5000, 1000)).toBe(true);
  });

  it('yalnızca eklenmiş ve kayıt defterinde daha yeni sürümü olan ajanları seçer', () => {
    const added = [
      { id: 'a', version: '1.0.0' },
      { id: 'b', version: '2.0.0' },
      { id: 'c', version: '1.0.0' },
    ];
    const listed = [
      { id: 'a', version: '1.1.0' },
      { id: 'b', version: '2.0.0' },
      { id: 'd', version: '9.0.0' },
    ];
    expect(updatesFor(added, listed)).toEqual([{ id: 'a', from: '1.0.0', to: '1.1.0' }]);
  });

  it('geçişe yalnızca kurulum bitmişse ve ajanda tur çalışmıyorsa izin verir', () => {
    expect(maySwitchNow({ installed: true, turnsRunning: false })).toBe(true);
    expect(maySwitchNow({ installed: true, turnsRunning: true })).toBe(false);
    expect(maySwitchNow({ installed: false, turnsRunning: false })).toBe(false);
  });
});

describe('ajanların kendiliğinden güncellenmesi', () => {
  let t: TestServer;
  afterEach(() => t.dispose());

  const v1 = tarGz([{ name: 'demo', data: 'bir' }]);
  const v2 = tarGz([{ name: 'demo', data: 'iki' }]);
  const U1 = 'https://example.com/releases/demo-1.0.0.tar.gz';
  const U2 = 'https://example.com/releases/demo-2.0.0.tar.gz';
  const agent = (version: string, url: string, body: Buffer) => ({
    id: 'demo',
    name: 'Demo',
    version,
    description: 'Bir ajan',
    distribution: { binary: { 'darwin-aarch64': { archive: url, cmd: './demo', sha256: sha(body) } } },
  });

  /** A service on a registry the test changes, a clock it moves and timers it runs by hand. */
  const setup = async (over: { online?: boolean; busy?: () => boolean } = {}) => {
    t = await testServer({ onUserComputer: true });
    const state = { current: agent('1.0.0', U1, v1), unreachable: false, reads: 0 };
    const files: Record<string, Buffer> = { [U1]: v1, [U2]: v2 };
    const registry = {
      read: async () => {
        state.reads++;
        return { agents: [parseAgent(state.current)!], fetchedAt: 1, stale: state.unreachable };
      },
      icon: async () => null,
    } as unknown as AcpRegistry;
    const clock = { now: 1_000_000 };
    const timers = { every: [] as (() => void)[], after: [] as (() => void)[] };
    const fake: Timers = {
      every: (fn) => {
        timers.every.push(fn);
        return () => {};
      },
      after: (fn) => {
        timers.after.push(fn);
        return () => {};
      },
    };
    const busy = { value: false };
    const fetcher = (async (u: string) =>
      files[String(u)]
        ? new Response(files[String(u)])
        : new Response('yok', { status: 404 })) as typeof fetch;
    const svc = new AcpAgentService(t.services.ctx, {
      registry,
      fetcher,
      platform: 'darwin',
      arch: 'arm64',
      has: async () => true,
      env: async () => ({ PATH: '/usr/bin:/bin' }),
      now: () => clock.now,
      timers: fake,
      busy: async () => (over.busy ? over.busy() : busy.value),
      online: () => over.online ?? true,
    });
    return { svc, state, files, clock, timers, busy };
  };

  // The agent is added by hand first, as the owner does on the page.
  const first = async (svc: AcpAgentService) => {
    await svc.start('demo');
    await svc.settled();
  };

  it('başlangıçta ve her saat bakar; yeni sürümü kurar, boştayken geçer ve eskisini siler', async () => {
    const { svc, state, clock, timers } = await setup();
    await first(svc);
    state.current = agent('2.0.0', U2, v2);
    svc.watch();
    await svc.settled();
    expect((await svc.added()).map((a) => a.version)).toEqual(['2.0.0']);
    expect(existsSync(join(svc.dir, 'demo', '1.0.0'))).toBe(false);
    expect(readFileSync(join(svc.dir, 'demo', '2.0.0', 'demo'), 'utf8')).toBe('iki');
    expect((await svc.updateStates()).demo).toMatchObject({ updated: { version: '2.0.0' } });
    // The hour's timer looks again; the registry is as before, so nothing changes.
    expect(timers.every).toHaveLength(1);
    const reads = state.reads;
    clock.now += CHECK_EVERY_MS;
    timers.every[0]!();
    await svc.settled();
    expect(state.reads).toBe(reads + 1);
    expect((await svc.added()).map((a) => a.version)).toEqual(['2.0.0']);
  });

  it('ajanda tur çalışırken eski sürümde kalır; tur bitince geçer', async () => {
    const { svc, state, busy } = await setup();
    await first(svc);
    busy.value = true;
    state.current = agent('2.0.0', U2, v2);
    expect(await svc.check(true)).toBe('started');
    await svc.settled();
    // Installed beside the old one, not yet the agent's version.
    expect((await svc.added()).map((a) => a.version)).toEqual(['1.0.0']);
    expect(existsSync(join(svc.dir, 'demo', '1.0.0'))).toBe(true);
    expect(existsSync(join(svc.dir, 'demo', '2.0.0', 'demo'))).toBe(true);
    expect((await svc.updateStates()).demo).toMatchObject({ waiting: '2.0.0' });
    busy.value = false;
    await svc.settleSwitches();
    expect((await svc.added()).map((a) => a.version)).toEqual(['2.0.0']);
    expect(existsSync(join(svc.dir, 'demo', '1.0.0'))).toBe(false);
    expect((await svc.updateStates()).demo!.waiting).toBeUndefined();
  });

  it('tur bitmeden gelen geçiş denemesi yeniden denenir: zamanlayıcı kurulur, boşalınca geçer', async () => {
    const { svc, state, timers, busy } = await setup();
    await first(svc);
    busy.value = true;
    state.current = agent('2.0.0', U2, v2);
    svc.watch();
    await svc.settled();
    expect((await svc.added()).map((a) => a.version)).toEqual(['1.0.0']);
    expect(timers.after).toHaveLength(1);
    // The turn ends; the retry finds the agent idle and switches.
    busy.value = false;
    timers.after[0]!();
    await svc.settleSwitches();
    expect((await svc.added()).map((a) => a.version)).toEqual(['2.0.0']);
    expect(existsSync(join(svc.dir, 'demo', '1.0.0'))).toBe(false);
  });

  it('kayıt defterine erişim kapalıysa hiçbir şey yapmaz', async () => {
    const { svc, state } = await setup({ online: false });
    await first(svc);
    state.current = agent('2.0.0', U2, v2);
    const reads = state.reads;
    expect(await svc.check(true)).toBe('off');
    svc.watch();
    await svc.settled();
    expect(state.reads).toBe(reads);
    expect((await svc.added()).map((a) => a.version)).toEqual(['1.0.0']);
  });

  it('başarısız kurulumu ve ulaşılamayan kayıt defterini ajan başına kaydeder; eski sürüm çalışır kalır', async () => {
    const { svc, state, files } = await setup();
    await first(svc);
    // The new version's download is missing.
    state.current = agent('2.0.0', U2, v2);
    delete files[U2];
    await svc.check(true);
    await svc.settled();
    expect((await svc.updateStates()).demo!.error).toMatchObject({ key: 'acpAgent.download' });
    expect((await svc.added()).map((a) => a.version)).toEqual(['1.0.0']);
    expect(existsSync(join(svc.dir, 'demo', '2.0.0'))).toBe(false);
    // The registry cannot be reached: the kept copy is no news.
    state.unreachable = true;
    await svc.check(true);
    await svc.settled();
    expect((await svc.updateStates()).demo!.error).toMatchObject({ key: 'acpAgent.registryDown' });
  });

  it('kurulum sürerken yeni bir bakış başlamaz; saat dolmadan zamanlayıcı bakmaz', async () => {
    const { svc, clock } = await setup();
    await first(svc);
    expect(await svc.check(true)).toBe('started');
    expect(await svc.check(true)).toBe('busy');
    await svc.settled();
    // Not due yet.
    clock.now += 1000;
    expect(await svc.check()).toBe('idle');
    clock.now += CHECK_EVERY_MS;
    expect(await svc.check()).toBe('started');
    await svc.settled();
  });

  it('"Güncellemeleri denetle" yalnızca sahibe açık; ne bulduğu katalogda görünür', async () => {
    const { svc, state } = await setup();
    Object.assign(t.services, { acpAgents: svc });
    await first(svc);
    const member = await t.person('ayse');
    expect((await member.api('POST', '/api/acp-agents/check-updates')).status).toBe(403);
    state.current = agent('2.0.0', U2, v2);
    expect((await t.api('POST', '/api/acp-agents/check-updates')).status).toBe(202);
    await svc.settled();
    const listed = (
      await t.api<{
        agents: { addedVersion?: string; update?: { updatedTo?: string; checkedAt: string } }[];
      }>('GET', '/api/acp-registry')
    ).body.agents[0]!;
    expect(listed.addedVersion).toBe('2.0.0');
    expect(listed.update).toMatchObject({ updatedTo: '2.0.0' });
  });

  it('kayıt defteri kapalı sunucuda düğme nedenini söyler', async () => {
    const { svc } = await setup({ online: false });
    Object.assign(t.services, { acpAgents: svc });
    const r = await t.api<{ error: string }>('POST', '/api/acp-agents/check-updates');
    expect(r.status).toBe(400);
  });
});
