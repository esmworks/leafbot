import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appPolicy, inlineScriptHashes, STRICT_TRANSPORT_SECURITY } from '../src/csp';
import { OAUTH_CALLBACK_PATH } from '../src/services/connections';
import { testServer, type TestServer } from './helpers';

const THEME = "\n      document.documentElement.classList.add('dark');\n    ";
const PAGE = `<!doctype html><html><head><script>${THEME}</script>
<script type="module" crossorigin src="/assets/index.js"></script></head><body></body></html>`;
const sha = (s: string) => `'sha256-${createHash('sha256').update(s).digest('base64')}'`;

describe('içerik güvenlik politikası', () => {
  it('satır içi betiklerin özetini çıkarır; dosyadan yüklenen betiği saymaz', () => {
    expect(inlineScriptHashes(PAGE)).toEqual([sha(THEME)]);
    const policy = appPolicy(PAGE);
    expect(policy).toContain(`script-src 'self' 'wasm-unsafe-eval' ${sha(THEME)}`);
    // WebAssembly for the speech detector, and nothing else: no eval of strings.
    expect(policy).not.toMatch(/(?<!wasm-)'unsafe-eval'/);
    expect(policy).toContain("img-src 'self' data: blob:");
    expect(policy).toContain("object-src 'none'");
    expect(policy).not.toContain('https:');
  });

  describe('Strict-Transport-Security', () => {
    const health = (t: TestServer) =>
      t.app.inject({ method: 'GET', url: '/api/health', headers: { host: 'localhost' } });

    it('is sent when the server is reached over HTTPS, so browsers stay on HTTPS', async () => {
      const t = await testServer({ secureCookies: true });
      try {
        expect((await health(t)).headers['strict-transport-security']).toBe(STRICT_TRANSPORT_SECURITY);
      } finally {
        await t.dispose();
      }
    });

    it('is left out on plain HTTP, where it would mean nothing', async () => {
      const t = await testServer({});
      try {
        expect((await health(t)).headers['strict-transport-security']).toBeUndefined();
      } finally {
        await t.dispose();
      }
    });
  });

  describe('sunucu', () => {
    let t: TestServer;
    let appDir: string;
    beforeEach(async () => {
      appDir = mkdtempSync(join(tmpdir(), 'leafbot-app-'));
      mkdirSync(join(appDir, 'assets'));
      writeFileSync(join(appDir, 'index.html'), PAGE);
      writeFileSync(join(appDir, 'assets', 'index.js'), 'export {};');
      // The speech detector's files, as the app's build writes them.
      mkdirSync(join(appDir, 'vad'));
      for (const name of ['vad.worklet.bundle.min.js', 'ort-wasm-simd-threaded.mjs']) {
        writeFileSync(join(appDir, 'vad', name), 'export {};');
      }
      writeFileSync(join(appDir, 'vad', 'ort-wasm-simd-threaded.wasm'), Buffer.from([0, 0x61, 0x73, 0x6d]));
      writeFileSync(join(appDir, 'vad', 'silero_vad_v5.onnx'), 'model');
      t = await testServer({ appDir });
    });
    afterEach(async () => {
      await t.dispose();
      rmSync(appDir, { recursive: true, force: true });
    });

    const get = (url: string) => t.app.inject({ method: 'GET', url, headers: { host: 'localhost' } });

    it('sayfayı ve uygulama içi adresleri politikayla gönderir', async () => {
      for (const url of ['/', '/index.html', '/bot/abc']) {
        const res = await get(url);
        expect(res.statusCode, url).toBe(200);
        expect(res.headers['content-security-policy'], url).toBe(appPolicy(PAGE));
      }
      expect((await get('/assets/index.js')).headers['content-security-policy']).toBeUndefined();
    });

    it('adı içeriğinden gelen dosyaları kalıcı, sayfayı her seferinde doğrulanacak biçimde önbelleğe verir', async () => {
      expect((await get('/assets/index.js')).headers['cache-control']).toBe(
        'public, max-age=31536000, immutable',
      );
      expect((await get('/')).headers['cache-control']).toBe('no-cache');
      expect((await get('/bot/abc')).headers['cache-control']).toBe('no-cache');
    });

    it('konuşma algılayıcının dosyalarını doğru türle, politikasız ve kısa süreli önbellekle verir', async () => {
      const type = async (name: string) => {
        const res = await get(`/vad/${name}`);
        expect(res.statusCode, name).toBe(200);
        expect(res.headers['content-security-policy'], name).toBeUndefined();
        expect(res.headers['cache-control'], name).toBe('public, max-age=3600');
        return String(res.headers['content-type']);
      };
      // A module script needs a JavaScript type, and the browser streams WebAssembly only by its own.
      expect(await type('ort-wasm-simd-threaded.mjs')).toMatch(/javascript/);
      expect(await type('vad.worklet.bundle.min.js')).toMatch(/javascript/);
      expect(await type('ort-wasm-simd-threaded.wasm')).toBe('application/wasm');
      await type('silero_vad_v5.onnx');
      // A file that is not there stays a 404, not the page.
      expect((await get('/vad/missing.wasm')).statusCode).toBe(404);
    });

    it('bağlantı dönüş sayfası betik çalıştıramaz', async () => {
      const res = await get(OAUTH_CALLBACK_PATH);
      expect(res.headers['content-type']).toContain('text/html');
      expect(res.headers['content-security-policy']).toContain("default-src 'none'");
    });
  });
});
