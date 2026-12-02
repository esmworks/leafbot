import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LibraryFile, Thread } from '@leafbot/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { testServer, type TestServer } from './helpers';

describe('the library listing', () => {
  let t: TestServer;
  beforeEach(async () => {
    t = await testServer();
  });
  afterEach(() => t.dispose());

  const files = async (botId: string) =>
    (await t.api<LibraryFile[]>('GET', `/api/bots/${botId}/library`)).body;

  it('tells who made each file and gives a first line of text ones', async () => {
    const bot = await t.bot();
    const thread = (await t.api<Thread>('GET', `/api/bots/${bot.id}/main-thread`)).body;
    const dir = join(t.dataDir, 'workspaces', 'bots', bot.id, 'threads', thread.id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'notlar.md'), '---\ntitle: x\n---\n\n# Haftalık notlar\n\ngövde');
    writeFileSync(join(dir, 'gelen.txt'), 'Müşteri listesi');
    writeFileSync(join(dir, 'foto.png'), Buffer.from([0x89, 0x50, 0, 1]));
    await t.services.threads.addMessage({
      threadId: thread.id,
      role: 'user',
      author: 'user',
      text: 'bak',
      props: {
        files: [{ name: 'gelen.txt', size: 15, path: `bots/${bot.id}/threads/${thread.id}/gelen.txt` }],
      },
    });

    const list = await files(bot.id);
    const by = (name: string) => list.find((f) => f.name === name)!;
    expect(by('gelen.txt')).toMatchObject({ madeBy: 'person', preview: 'Müşteri listesi', pinned: false });
    expect(by('notlar.md')).toMatchObject({ madeBy: 'bot', preview: 'Haftalık notlar' });
    expect(by('foto.png')).toMatchObject({ madeBy: 'bot', preview: null });
  });

  it('puts a pinned file first, for the person who pinned it, and lets it go again', async () => {
    const bot = await t.bot();
    const dir = join(t.dataDir, 'workspaces', 'bots', bot.id, 'files');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'eski.txt'), 'eski');
    await new Promise((r) => setTimeout(r, 20));
    writeFileSync(join(dir, 'yeni.txt'), 'yeni');
    expect((await files(bot.id)).map((f) => f.name)).toEqual(['yeni.txt', 'eski.txt']);

    const path = `bots/${bot.id}/files/eski.txt`;
    expect((await t.api('PUT', `/api/bots/${bot.id}/library/pin`, { path, pinned: true })).status).toBe(200);
    const pinned = await files(bot.id);
    expect(pinned.map((f) => [f.name, f.pinned])).toEqual([
      ['eski.txt', true],
      ['yeni.txt', false],
    ]);

    await t.api('PUT', `/api/bots/${bot.id}/library/pin`, { path, pinned: false });
    expect((await files(bot.id)).map((f) => f.name)).toEqual(['yeni.txt', 'eski.txt']);
  });

  it('tells when a file last changed, so a page on screen can offer its new version', async () => {
    const bot = await t.bot();
    const dir = join(t.dataDir, 'workspaces', 'bots', bot.id, 'files');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'pano.html'), '<p>bir</p>');
    const url = `/api/bots/${bot.id}/library/stat?path=${encodeURIComponent(`bots/${bot.id}/files/pano.html`)}`;
    const first = (await t.api<{ modifiedAt: string; size: number }>('GET', url)).body;
    expect(first.size).toBe(10);
    writeFileSync(join(dir, 'pano.html'), '<p>iki iki</p>');
    const next = (await t.api<{ modifiedAt: string; size: number }>('GET', url)).body;
    expect(next.size).toBe(14);
    expect((await t.api('GET', `/api/bots/${bot.id}/library/stat?path=bots/x/none.html`)).status).toBe(404);
  });

  it('refuses to pin a path that is not a file of the bot', async () => {
    const bot = await t.bot();
    const r = await t.api('PUT', `/api/bots/${bot.id}/library/pin`, {
      path: '../../etc/passwd',
      pinned: true,
    });
    expect(r.status).toBeGreaterThanOrEqual(400);
  });
});
