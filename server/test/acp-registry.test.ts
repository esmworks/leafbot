import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AcpRegistry,
  parseAgent,
  parseRegistry,
  planFor,
  platformKey,
  REGISTRY_MAX_BYTES,
  REGISTRY_TTL_MS,
} from '../src/services/acp-registry';

const SHA = 'a'.repeat(64);
const base = { id: 'demo', name: 'Demo', version: '1.2.3', description: 'Bir ajan' };

const binary = {
  'darwin-aarch64': { archive: 'https://example.com/d.tar.gz', cmd: './demo', sha256: SHA },
  'linux-x86_64': { archive: 'https://example.com/l.tar.gz', cmd: './demo' },
};

const registry = (agents: unknown[]) => JSON.stringify({ version: '1.0.0', agents, extensions: [] });

describe('ACP kayıt defteri ayrıştırma', () => {
  it('iyi bir ajanı okur, bilinmeyen alanları yok sayar', () => {
    const [a] = parseRegistry(
      registry([
        {
          ...base,
          license: 'MIT',
          license_url: 'https://example.com/LICENSE',
          surprise: { x: 1 },
          distribution: { binary, npx: { package: 'demo@1.2.3', args: ['--acp'], env: { A: 'b' } } },
        },
      ]),
    );
    expect(a).toMatchObject({ id: 'demo', license: 'MIT', licenseUrl: 'https://example.com/LICENSE' });
    expect(a!.binary['darwin-aarch64']!.sha256).toBe(SHA);
    expect(a!.binary['linux-x86_64']!.sha256).toBeUndefined();
    expect(a!.npx).toEqual({ package: 'demo@1.2.3', args: ['--acp'], env: { A: 'b' } });
    expect(a).not.toHaveProperty('surprise');
  });

  it('bozuk ajanı atlar, kalanları tutar', () => {
    const list = parseRegistry(
      registry([
        { ...base, id: '../etc', distribution: { npx: { package: 'demo@1.2.3' } } },
        { ...base, id: 'a', version: '1/../2', distribution: { npx: { package: 'a@1.0.0' } } },
        { ...base, id: 'b', distribution: {} },
        'metin',
        null,
        { ...base, id: 'ok', distribution: { npx: { package: 'ok@1.0.0' } } },
        { ...base, id: 'ok', distribution: { npx: { package: 'ok@9.9.9' } } },
      ]),
    );
    // The first of a repeated id stands.
    expect(list.map((a) => [a.id, a.npx?.package])).toEqual([['ok', 'ok@1.0.0']]);
  });

  it('komut satırına ve yola giren her alanı sıkı doğrular', () => {
    const npm = (pkg: string) => parseAgent({ ...base, distribution: { npx: { package: pkg } } });
    for (const bad of [
      'demo',
      'demo@latest',
      'demo@^1.0.0',
      'demo@1',
      '--registry=x@1.0.0',
      'git+https://x/y@1.0.0',
      'npm:other@1.0.0',
      'a b@1.0.0',
      '../x@1.0.0',
    ])
      expect(npm(bad), bad).toBeNull();
    for (const good of ['demo@1.2.3', '@scope/demo@1.2.3', '@scope/demo@1.2.3-beta.1'])
      expect(npm(good), good).not.toBeNull();

    const uv = (pkg: string) => parseAgent({ ...base, distribution: { uvx: { package: pkg } } });
    expect(uv('fast-agent-acp==0.10.66')).not.toBeNull();
    for (const bad of ['fast-agent-acp', 'fast-agent-acp>=1', '-e .==1', 'https://x/y.whl==1'])
      expect(uv(bad), bad).toBeNull();

    const bin = (b: object) => parseAgent({ ...base, distribution: { binary: { 'linux-x86_64': b } } });
    expect(bin({ archive: 'http://example.com/a.tar.gz', cmd: './x' })).toBeNull();
    expect(bin({ archive: 'https://example.com/a.tar.gz', cmd: '/bin/sh' })).toBeNull();
    expect(bin({ archive: 'https://example.com/a.tar.gz', cmd: '../x' })).toBeNull();
    expect(bin({ archive: 'https://example.com/a.tar.gz', cmd: 'a/../../x' })).toBeNull();
    expect(bin({ archive: 'https://example.com/a.tar.gz', cmd: './x', sha256: 'abc' })).toBeNull();
    expect(bin({ archive: 'https://example.com/a.tar.gz', cmd: './x' })).not.toBeNull();
  });

  it('programın yükleme biçimini değiştirecek ortam değişkenlerini kabul etmez', () => {
    for (const key of ['PATH', 'LD_PRELOAD', 'DYLD_INSERT_LIBRARIES', 'NODE_OPTIONS', 'LEAFBOT_X'])
      expect(
        parseAgent({ ...base, distribution: { npx: { package: 'demo@1.0.0', env: { [key]: 'x' } } } }),
        key,
      ).toBeNull();
  });

  it('bozuk bir bağlantıyı atar, ajanı atmaz', () => {
    const a = parseAgent({
      ...base,
      website: 'javascript:alert(1)',
      repository: 'http://x',
      distribution: { npx: { package: 'demo@1.0.0' } },
    });
    expect(a).not.toBeNull();
    expect(a!.website).toBeUndefined();
    expect(a!.repository).toBeUndefined();
  });

  it('kayıt defteri olmayan dosyayı ve çok büyük olanı reddeder', () => {
    expect(() => parseRegistry('{"agents": 3}')).toThrow();
    expect(() => parseRegistry('bozuk')).toThrow();
    expect(() => parseRegistry(' '.repeat(REGISTRY_MAX_BYTES + 1))).toThrow('too large');
  });
});

describe('platform seçimi', () => {
  const agent = parseAgent({
    ...base,
    distribution: { binary, npx: { package: 'demo@1.2.3' }, uvx: { package: 'demo==1.2.3' } },
  })!;
  const both = { npm: true, uv: true };

  it('Node ve işlemci adlarını kayıt defterininkine çevirir', () => {
    expect(platformKey('darwin', 'arm64')).toBe('darwin-aarch64');
    expect(platformKey('linux', 'x64')).toBe('linux-x86_64');
    expect(platformKey('win32', 'x64')).toBe('windows-x86_64');
    expect(platformKey('freebsd', 'x64')).toBeNull();
    expect(platformKey('linux', 'ia32')).toBeNull();
  });

  it('önce bu platformun programını seçer', () => {
    expect(planFor(agent, 'darwin-aarch64', both)).toMatchObject({
      how: 'binary',
      platform: 'darwin-aarch64',
    });
  });

  it('programı olmayan platformda npm, sonra uv paketine düşer', () => {
    expect(planFor(agent, 'linux-aarch64', both)?.how).toBe('npx');
    expect(planFor(agent, 'linux-aarch64', { npm: false, uv: true })?.how).toBe('uvx');
  });

  it('aracı olmayan yol son çaredir ve eksik aracı söyler', () => {
    expect(planFor(agent, 'linux-aarch64', { npm: false, uv: false })).toMatchObject({
      how: 'npx',
      needs: 'npm',
    });
  });

  it('Windows’ta paketleri sunmaz', () => {
    expect(planFor(agent, 'windows-x86_64', both, true)).toBeNull();
    expect(planFor(agent, 'darwin-aarch64', both, true)?.how).toBe('binary');
  });

  it('bu bilgisayar için yolu olmayan ajan için null döner', () => {
    const only = parseAgent({
      ...base,
      distribution: { binary: { 'darwin-aarch64': binary['darwin-aarch64'] } },
    })!;
    expect(planFor(only, 'linux-x86_64', both)).toBeNull();
    expect(planFor(only, null, both)).toBeNull();
  });
});

describe('kayıt defterinin saklanması', () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
  const make = (
    answer: () => Response | Promise<Response>,
    url: string | null = 'https://cdn.example.com/registry.json',
  ) => {
    const dir = mkdtempSync(join(tmpdir(), 'leafbot-reg-'));
    dirs.push(dir);
    const clock = { now: 1_000_000 };
    const calls: string[] = [];
    const fetcher = (async (u: string) => {
      calls.push(String(u));
      return answer();
    }) as unknown as typeof fetch;
    const reg = () => new AcpRegistry({ dir, url, fetcher, now: () => clock.now });
    return { dir, clock, calls, reg };
  };
  const good = registry([{ ...base, distribution: { npx: { package: 'demo@1.2.3' } } }]);

  it('okur, kopyasını saklar ve taze kopyayla yeniden sormaz', async () => {
    const m = make(() => new Response(good));
    expect((await m.reg().read()).agents.map((a) => a.id)).toEqual(['demo']);
    // A new instance (a restart) uses the copy on disk.
    expect((await m.reg().read()).stale).toBe(false);
    expect(m.calls).toHaveLength(1);
    m.clock.now += REGISTRY_TTL_MS + 1;
    await m.reg().read();
    expect(m.calls).toHaveLength(2);
  });

  it('internet yokken saklanan kopyayla çalışır ve bunu söyler', async () => {
    let up = true;
    const m = make(() => (up ? new Response(good) : Promise.reject(new Error('çevrimdışı'))));
    await m.reg().read();
    up = false;
    m.clock.now += REGISTRY_TTL_MS + 1;
    const read = await m.reg().read();
    expect(read.stale).toBe(true);
    expect(read.agents).toHaveLength(1);
  });

  it('kopya da ulaşım da yoksa hata verir', async () => {
    const m = make(() => Promise.reject(new Error('çevrimdışı')));
    await expect(m.reg().read()).rejects.toMatchObject({ status: 502 });
    await expect(
      make(() => new Response('x'), null)
        .reg()
        .read(),
    ).rejects.toMatchObject({ status: 502 });
  });

  it('çok büyük ya da bozuk yanıtı kabul etmez; eski kopya kalır', async () => {
    let body = good;
    const m = make(() => new Response(body));
    await m.reg().read();
    m.clock.now += REGISTRY_TTL_MS + 1;
    body = 'x'.repeat(REGISTRY_MAX_BYTES + 10);
    expect((await m.reg().read()).stale).toBe(true);
    body = '{bozuk';
    expect((await m.reg().read()).stale).toBe(true);
  });

  it('yönlendirmeyi yalnızca HTTPS’e izler', async () => {
    const m = make(
      () => new Response(null, { status: 302, headers: { location: 'http://evil.example/registry.json' } }),
    );
    await expect(m.reg().read()).rejects.toMatchObject({ status: 502 });
    expect(m.calls).toEqual(['https://cdn.example.com/registry.json']);
  });

  it('simgeyi kayıt defterinin kendi sunucusundan alır, saklar; başka sunucudan ya da SVG olmayanı atar', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"></svg>';
    const withIcon = (icon: string) =>
      registry([{ ...base, icon, distribution: { npx: { package: 'demo@1.2.3' } } }]);
    const run = async (icon: string, iconBody: string) => {
      const calls: string[] = [];
      const m = make(() => new Response(withIcon(icon)));
      const fetcher = (async (u: string) => {
        calls.push(String(u));
        return new Response(String(u).endsWith('.json') ? withIcon(icon) : iconBody);
      }) as unknown as typeof fetch;
      const reg = new AcpRegistry({ dir: m.dir, url: 'https://cdn.example.com/registry.json', fetcher });
      return { got: await reg.icon('demo'), calls, again: reg };
    };
    const own = await run('https://cdn.example.com/demo.svg', svg);
    expect(own.got).toBe(svg);
    // The second ask is answered from disk.
    await own.again.icon('demo');
    expect(own.calls).toEqual(['https://cdn.example.com/registry.json', 'https://cdn.example.com/demo.svg']);

    const foreign = await run('https://other.example.com/demo.svg', svg);
    expect(foreign.got).toBeNull();
    expect(foreign.calls).toEqual(['https://cdn.example.com/registry.json']);

    expect((await run('https://cdn.example.com/demo.svg', '<html><script>x</script></html>')).got).toBeNull();
  });
});
