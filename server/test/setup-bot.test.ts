import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import type { Bot, Message } from '@leafbot/shared';
import { schema } from '../src/db';
import { testServer, type TestServer } from './helpers';

let t: TestServer;
afterEach(() => t?.dispose());

const builtIn = async (server: TestServer) =>
  (await server.db.db.select().from(schema.skills).where(eq(schema.skills.builtIn, 'server-setup')))[0];

describe('the server setup skill every bot knows', () => {
  it('is added once, to the bots there and to bots made later', async () => {
    t = await testServer({}, { builtInSkills: true });
    const row = await builtIn(t);
    expect(row?.body).toContain('server_connect');
    const bot = await t.bot();
    expect((await t.services.skills.forBot(bot.id)).map((s) => s.id)).toContain(row!.id);
    await t.services.skills.seedBuiltIn('server-setup', { ...row!, reason: 'again' });
    expect((await t.services.skills.list()).filter((s) => s.name === row!.name)).toHaveLength(1);
  });

  it('is named so a bot can read it, in any language', async () => {
    t = await testServer({}, { builtInSkills: true });
    expect((await builtIn(t))!.name).toBe('server-setup');
    const bot = await t.bot();
    const thread = (await t.api<{ id: string }>('GET', `/api/bots/${bot.id}/main-thread`)).body;
    await t.send(thread.id, '[araç:skill_read {"name":"server-setup"}]');
    await t.services.turns.idle();
    expect((await t.messages(thread.id)).at(-1)!.text).toContain('server_connect');
  });

  it('stays deleted once the person deletes it', async () => {
    t = await testServer({}, { builtInSkills: true });
    const row = (await builtIn(t))!;
    await t.services.skills.remove(row.id);
    await t.services.skills.seedBuiltIn('server-setup', { ...row, reason: 'restart' });
    expect(await builtIn(t)).toBeUndefined();
  });

  it('takes a new release’s text, or puts it forward when the person changed the skill', async () => {
    t = await testServer({}, { builtInSkills: true });
    const row = (await builtIn(t))!;
    await t.bot();
    const next = {
      description: row.description,
      body: `${row.body}\n\nMore.`,
      reason: 'new',
    };
    await t.services.skills.seedBuiltIn('server-setup', next);
    expect((await t.services.skills.get(row.id)).body).toBe(next.body);

    await t.services.skills.update(row.id, { body: 'Mine.' });
    await t.services.skills.seedBuiltIn('server-setup', { ...next, body: `${next.body} Even more.` });
    expect((await t.services.skills.get(row.id)).body).toBe('Mine.');
    const changes = await t.services.skills.changes();
    expect(changes.map((c) => c.body)).toEqual([`${next.body} Even more.`]);
    // The same release again puts nothing forward twice.
    await t.services.skills.seedBuiltIn('server-setup', { ...next, body: `${next.body} Even more.` });
    expect(await t.services.skills.changes()).toHaveLength(1);
  });
});

describe('the desktop app’s setup bot', () => {
  const open = (server: TestServer) => server.api<{ bot: Bot; threadId: string }>('POST', '/api/setup-bot');

  it('is made once, greets in its conversation and works only with the server tools', async () => {
    t = await testServer();
    const first = await open(t);
    expect(first.status).toBe(200);
    expect(first.body.bot.toolSelection.only).toBe(true);
    expect(first.body.bot.permissionMode).toBe('ask');
    const again = await open(t);
    expect(again.body.bot.id).toBe(first.body.bot.id);
    const said = (await t.messages(first.body.threadId)).filter((m: Message) => m.role === 'assistant');
    expect(said).toHaveLength(1);

    await t.send(first.body.threadId, 'sunucu kuralım');
    await t.services.turns.idle();
    const request = t.engine.requests.at(-1)!;
    // The greeting asked where to install; the first answer is read with it.
    expect(request.prompt).toContain(said[0]!.text);
    const names = (request.tools ?? []).map((x) => x.name);
    expect(names).toContain('server_connect');
    expect(names).toContain('ask_user');
    const others = names.filter((n) => !n.startsWith('server_'));
    expect(
      others.every((n) =>
        ['this_computer', 'skill_read', 'ask_user', 'show_card', 'plan_update'].includes(n),
      ),
    ).toBe(true);
  });

  it('is made again once the old one is archived', async () => {
    t = await testServer();
    const first = await open(t);
    await t.db.db
      .update(schema.bots)
      .set({ archivedAt: new Date() })
      .where(eq(schema.bots.id, first.body.bot.id));
    const next = await open(t);
    expect(next.body.bot.id).not.toBe(first.body.bot.id);
  });

  it('is each person’s own, as their servers are', async () => {
    t = await testServer();
    const mine = await open(t);
    const admin = await t.person('ayse', 'admin');
    const theirs = await admin.api<{ bot: Bot }>('POST', '/api/setup-bot');
    expect(theirs.status).toBe(200);
    expect(theirs.body.bot.id).not.toBe(mine.body.bot.id);
  });

  it('is only on the desktop app’s own server, for those who look after it', async () => {
    t = await testServer();
    const member = await t.person('ayse', 'member');
    expect((await member.api('POST', '/api/setup-bot')).status).toBe(403);
    const vps = await testServer({ onUserComputer: false });
    try {
      expect((await open(vps)).status).toBe(404);
    } finally {
      await vps.dispose();
    }
  });
});
