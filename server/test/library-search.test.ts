import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { schema } from '../src/db';
import { testServer, type TestServer } from './helpers';

/** Words that mean the same thing share one number, so nearness follows meaning, not spelling. */
const CONCEPTS = [
  ['notice', 'termination', 'resign', 'fesih', 'ihbar'],
  ['rent', 'lease', 'kira'],
  ['recipe', 'pasta', 'boil'],
];

function vector(text: string): number[] {
  const words = text.toLocaleLowerCase('tr').split(/[^\p{L}]+/u);
  return [...CONCEPTS.map((c) => words.filter((w) => c.includes(w)).length), 0.05];
}

function fakeEmbeddings() {
  let calls = 0;
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      calls++;
      const { input } = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { input: string[] };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: input.map((t, index) => ({ index, embedding: vector(t) })) }));
    });
  });
  return {
    calls: () => calls,
    async start() {
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
      return `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
    },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

describe('search by meaning over a bot’s files', () => {
  let t: TestServer;
  let svc: ReturnType<typeof fakeEmbeddings>;
  let base: string;
  let files: string;
  let bot: Awaited<ReturnType<TestServer['bot']>>;
  const put = (name: string, text: string) => writeFileSync(join(files, name), text);
  const search = (q: string) => t.services.librarySearch.search(bot, q);

  beforeEach(async () => {
    t = await testServer();
    svc = fakeEmbeddings();
    base = await svc.start();
    bot = await t.bot();
    files = join(t.dataDir, 'workspaces', 'bots', bot.id, 'files');
    mkdirSync(files, { recursive: true });
    put('contract.md', '# Employment contract\n\nThe notice period is two weeks for either side.\n');
    put('lease.txt', 'The monthly rent is due on the first of the month.\n');
    put('dinner.txt', 'Boil the pasta for ten minutes.\n');
    // Not text the server can read: left out, never read.
    writeFileSync(join(files, 'scan.pdf'), '%PDF notice termination');
  });
  afterEach(async () => {
    await t.dispose();
    await svc.close();
  });

  it('goes by words while the embedding service is off, and says so', async () => {
    const hit = await search('notice period');
    expect(hit.mode).toBe('words');
    expect(hit.hits[0]).toMatchObject({ path: join('bots', bot.id, 'files', 'contract.md') });
    // No word in common: nothing without the service.
    expect((await search('termination')).hits).toEqual([]);
  });

  it('finds a passage whose words are not the question’s, follows changes and drops deleted files', async () => {
    await t.api('PUT', '/api/ai-endpoints/embeddings', { baseUrl: base, model: 'bge-m3' });
    const found = await search('termination');
    expect(found.mode).toBe('meaning');
    expect(found.hits.map((h) => h.path)).toEqual([join('bots', bot.id, 'files', 'contract.md')]);
    expect(found.hits[0]!.text).toContain('notice period');
    expect(found.hits[0]!.score).toBeGreaterThan(0.45);
    expect((await t.services.librarySearch.status()).indexed).toBe(3);

    // A changed file is read and embedded again.
    put('contract.md', 'The tenant may not sublet the flat.\n');
    expect((await search('termination')).hits).toEqual([]);
    put('dinner.txt', 'Resign by giving a month of notice.\n');
    expect((await search('termination')).hits.map((h) => h.path)).toEqual([
      join('bots', bot.id, 'files', 'dinner.txt'),
    ]);

    // A deleted file leaves nothing behind.
    rmSync(join(files, 'dinner.txt'));
    expect((await search('termination')).hits).toEqual([]);
    const rows = await t.services.ctx.db.select().from(schema.libraryChunks);
    expect(rows.map((r) => r.path).sort()).toEqual(
      ['contract.md', 'lease.txt'].map((n) => join('bots', bot.id, 'files', n)),
    );
  });

  it('indexes a little at a time in the background', async () => {
    await t.api('PUT', '/api/ai-endpoints/embeddings', { baseUrl: base, model: 'bge-m3' });
    await t.services.librarySearch.pass();
    expect(await t.services.librarySearch.status()).toEqual({ indexed: 3, total: 3, files: 3 });
    const before = svc.calls();
    // Nothing changed: nothing sent again.
    await t.services.librarySearch.pass();
    expect(svc.calls()).toBe(before);
  });

  it('goes by words again when the embedding service cannot be reached', async () => {
    await t.api('PUT', '/api/ai-endpoints/embeddings', { baseUrl: base, model: 'bge-m3' });
    expect((await search('termination')).mode).toBe('meaning');
    await svc.close();
    const down = await search('rent');
    expect(down.mode).toBe('unreachable');
    expect(down.hits.map((h) => h.path)).toEqual([join('bots', bot.id, 'files', 'lease.txt')]);
    svc = fakeEmbeddings();
  });

  it('does not search another bot’s files', async () => {
    const other = await t.bot();
    const theirs = join(t.dataDir, 'workspaces', 'bots', other.id, 'files');
    mkdirSync(theirs, { recursive: true });
    writeFileSync(join(theirs, 'secret.txt'), 'The notice period is a secret.\n');
    expect((await search('notice')).hits.map((h) => h.path)).toEqual([
      join('bots', bot.id, 'files', 'contract.md'),
    ]);
    const rows = await t.services.ctx.db
      .select()
      .from(schema.libraryChunks)
      .where(eq(schema.libraryChunks.folder, `bots/${other.id}/files`));
    expect(rows).toEqual([]);
  });

  it('searches the asking conversation’s folder, never another conversation’s', async () => {
    const threads = join(t.dataDir, 'workspaces', 'bots', bot.id, 'threads');
    mkdirSync(join(threads, 'mine'), { recursive: true });
    mkdirSync(join(threads, 'theirs'), { recursive: true });
    writeFileSync(join(threads, 'mine', 'offer.md'), 'The offer expires on Friday.\n');
    writeFileSync(join(threads, 'theirs', 'salary.md'), 'Her offer is a secret salary.\n');
    const paths = (r: Awaited<ReturnType<typeof search>>) => r.hits.map((h) => h.path);
    const asked = await t.services.librarySearch.search(bot, 'offer', 8, 'mine');
    expect(paths(asked)).toEqual([join('bots', bot.id, 'threads', 'mine', 'offer.md')]);
    expect(paths(await search('offer'))).toEqual([]);
  });

  it('searches the group’s shared folder too', async () => {
    await t.api('PUT', '/api/ai-endpoints/embeddings', { baseUrl: base, model: 'bge-m3' });
    const g = (await t.api<{ id: string }>('POST', '/api/groups', { name: 'Team' })).body;
    const member = await t.bot({ groupId: g.id });
    const shared = join(t.dataDir, 'workspaces', 'groups', g.id, 'files');
    mkdirSync(shared, { recursive: true });
    writeFileSync(join(shared, 'handbook.md'), 'Resign with a month of notice.\n');
    const found = await t.services.librarySearch.search(member, 'termination');
    expect(found.hits.map((h) => h.path)).toEqual([join('groups', g.id, 'files', 'handbook.md')]);
  });
});
