import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { Connection } from '@leafbot/shared';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { parseCaPem } from '../src/connections/ca';
import { testServer, type TestServer } from './helpers';

const fixture = (name: string) => readFileSync(join(__dirname, 'fixtures', 'tls', name), 'utf8');
const CA = fixture('ca.pem');

/** An MCP server over HTTPS, its certificate signed by a private authority that no system trusts. */
async function tlsMcp() {
  const https: Server = createServer(
    { key: fixture('server.key'), cert: fixture('server.pem') },
    async (req, res) => {
      const server = new McpServer({ name: 'tls-fixture', version: '1.0.0' });
      server.registerTool(
        'ping',
        { description: 'Answers', inputSchema: { q: z.string() }, annotations: { readOnlyHint: true } },
        async ({ q }) => ({ content: [{ type: 'text', text: `pong ${q}` }] }),
      );
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      res.on('close', () => {
        void transport.close();
        void server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(req, res);
    },
  );
  await new Promise<void>((r) => https.listen(0, '127.0.0.1', r));
  return {
    url: `https://127.0.0.1:${(https.address() as AddressInfo).port}/mcp`,
    close: () => new Promise<void>((r) => https.close(() => r())),
  };
}

describe('özel sertifika otoritesi olan MCP sunucusu', () => {
  let t: TestServer;
  let mcp: Awaited<ReturnType<typeof tlsMcp>>;
  beforeAll(async () => {
    t = await testServer();
    mcp = await tlsMcp();
  });
  afterAll(async () => {
    await mcp.close();
    await t.dispose();
  });

  const add = (extra: object = {}) =>
    t.api<Connection>('POST', '/api/connections', {
      name: 'Kurumsal',
      url: mcp.url,
      auth: 'none',
      team: true,
      ...extra,
    });

  it('otorite olmadan sertifikaya güvenilmez; otoriteyle bağlanır ve araçları listeler', async () => {
    const without = await add({ name: 'Otoritesiz' });
    expect(without.body.status).not.toBe('connected');
    const withCa = await add({ name: 'Otoriteli', ca: CA });
    expect(withCa.status).toBe(200);
    expect(withCa.body.status).toBe('connected');
    expect(withCa.body.tools.map((x) => x.name)).toEqual(['ping']);
    expect(withCa.body.ca).toContain('BEGIN CERTIFICATE');
  });

  it('otorite yalnız o bağlantı içindir: süreç genelinde güven değişmez', async () => {
    await add({ name: 'Yalniz bu', ca: CA });
    // Nothing else in the process trusts the authority: a plain request to the same server is refused.
    await expect(fetch(mcp.url)).rejects.toThrow();
  });

  it('sonradan eklenen otorite bağlantıyı düzeltir, boş gönderilince kaldırılır', async () => {
    const c = (await add({ name: 'Sonradan' })).body;
    expect(c.status).not.toBe('connected');
    const fixed = (await t.api<Connection>('PATCH', `/api/connections/${c.id}`, { ca: CA })).body;
    expect(fixed.status).toBe('connected');
    const cleared = (await t.api<Connection>('PATCH', `/api/connections/${c.id}`, { ca: '' })).body;
    expect(cleared.ca).toBeNull();
    expect(cleared.status).not.toBe('connected');
  });

  it('sertifika olmayan metni, özel anahtarı ve bozuk sertifikayı reddeder', async () => {
    for (const ca of [
      'merhaba',
      `${CA}\n${fixture('server.key')}`,
      '-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----',
    ]) {
      const r = await add({ name: 'Kotu', ca });
      expect(r.status).toBe(400);
    }
  });

  it('PEM metnini temizler: yalnız sertifika blokları kalır', () => {
    const out = parseCaPem(`Certificate:\n  Data: ...\n${CA}\nbaşka satır`);
    expect(out.trim()).toBe(CA.trim());
    expect(() => parseCaPem(fixture('server.key'))).toThrow();
  });

  it('otorite, üyenin iç ağ adresi kuralını gevşetmez', async () => {
    const ayse = await t.person('ayse');
    const r = await ayse.api<Connection>('POST', '/api/connections', {
      name: 'Ayse',
      url: mcp.url,
      auth: 'none',
      ca: CA,
    });
    // A member's connection must stay on public addresses; a certificate authority does not change that.
    expect(r.status).toBe(400);
    expect(JSON.stringify(r.body)).not.toContain('Sertifika');
  });
});
