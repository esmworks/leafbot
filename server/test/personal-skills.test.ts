import type { Skill } from '@leafbot/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { schema } from '../src/db';
import { OWNER_ID } from '../src/users';
import { newId } from '../src/util';
import { testServer, type Person, type TestServer } from './helpers';

describe('personal and team skills', () => {
  let t: TestServer;
  let ayse: Person;
  let mert: Person;
  let admin: Person;
  let botId: string;
  beforeAll(async () => {
    t = await testServer({ onUserComputer: false });
    ayse = await t.person('ayse');
    mert = await t.person('mert');
    admin = await t.person('yonetici', 'admin');
    const bot = await t.bot({ name: 'Ortak' });
    botId = bot.id;
    await t.api('PUT', `/api/bots/${botId}/access`, { everyone: 'chat', people: {} });
  });
  afterAll(() => t.dispose());

  const names = (list: Skill[]) => list.map((s) => `${s.scope}:${s.name}`).sort();
  const make = (
    p: Pick<Person, 'api'>,
    name: string,
    scope: 'team' | 'personal',
    body = `${name} ${scope}`,
  ) =>
    p.api<Skill>('POST', '/api/skills', { name, description: `${name} for`, body, botIds: [botId], scope });

  it('a skill made before scopes existed is the team’s', async () => {
    const id = newId();
    await t.services.ctx.db
      .insert(schema.skills)
      .values({ id, name: 'old-skill', description: 'old', body: 'old' });
    const [row] = await t.services.ctx.db.select().from(schema.skills).where(eq(schema.skills.id, id));
    expect(row?.scope).toBe('team');
    expect(row?.userId).toBeNull();
    expect((await t.services.skills.get(id)).scope).toBe('team');
  });

  it('a personal skill is seen by its owner alone, an admin included', async () => {
    const mine = await make(ayse, 'weekly-report', 'personal');
    expect(mine.status).toBe(200);
    expect(mine.body.scope).toBe('personal');
    const listed = async (p: Person) => names((await p.api<Skill[]>('GET', '/api/skills')).body);
    expect(await listed(ayse)).toContain('personal:weekly-report');
    expect(await listed(mert)).not.toContain('personal:weekly-report');
    expect(await listed(admin)).not.toContain('personal:weekly-report');
    expect(names(await t.services.skills.list())).not.toContain('personal:weekly-report');
    // To everyone else it does not exist, so it cannot be read, changed, turned off or removed.
    for (const p of [mert, admin]) {
      expect((await p.api('PATCH', `/api/skills/${mine.body.id}`, { body: 'x' })).status).toBe(404);
      expect((await p.api('DELETE', `/api/skills/${mine.body.id}`)).status).toBe(404);
      expect((await p.api('PUT', `/api/skills/${mine.body.id}/bots/${botId}`, { on: false })).status).toBe(
        404,
      );
      expect((await p.api('POST', `/api/skills/${mine.body.id}/share`)).status).toBe(404);
    }
    expect((await ayse.api('PATCH', `/api/skills/${mine.body.id}`, { body: 'changed' })).status).toBe(200);
  });

  it('a personal skill replaces the team skill of its name in its owner’s turns only', async () => {
    const team = await make(t, 'standup', 'team', 'team way');
    expect(team.status).toBe(200);
    const mine = await make(ayse, 'standup', 'personal', 'ayse way');
    expect(mine.status).toBe(200);
    // Another person may keep their own under the same name.
    expect((await make(mert, 'standup', 'personal', 'mert way')).status).toBe(200);
    // One person cannot have two personal skills of a name.
    expect((await make(ayse, 'standup', 'personal')).status).toBe(409);
    const seen = async (person: string | null) =>
      (await t.services.skills.forBot(botId, person)).filter((s) => s.name === 'standup').map((s) => s.body);
    expect(await seen('ayse')).toEqual(['ayse way']);
    expect(await seen('mert')).toEqual(['mert way']);
    expect(await seen('yonetici')).toEqual(['team way']);
    expect(await seen(null)).toEqual(['team way']);
    // Turning the personal one off for the bot brings the team's back for its owner.
    await ayse.api('PUT', `/api/skills/${mine.body.id}/bots/${botId}`, { on: false });
    expect(await seen('ayse')).toEqual(['team way']);
  });

  it('a turn of a routine reads the skills of the person who set it up, a team turn the team’s', async () => {
    await make(ayse, 'routine-only', 'personal');
    const person = await t.services.routines.personOf({ botId, createdByUserId: 'ayse' });
    expect(person).toBe('ayse');
    expect((await t.services.skills.forBot(botId, person)).map((s) => s.name)).toContain('routine-only');
    // One from before people came in works for the bot's owner, who does not see theirs.
    const owner = await t.services.routines.personOf({ botId, createdByUserId: null });
    expect(owner).toBe(OWNER_ID);
    expect((await t.services.skills.forBot(botId, owner)).map((s) => s.name)).not.toContain('routine-only');
    // A conversation with no single person (a team channel) passes none.
    expect((await t.services.skills.forBot(botId, null)).map((s) => s.name)).not.toContain('routine-only');
  });

  it('only the owner may change a personal skill, an admin may change team ones', async () => {
    const mine = await t.services.skills.create(
      { name: 'private-way', description: 'd', body: 'b', scope: 'personal' },
      'ayse',
    );
    expect(await t.services.skills.mayChange(mine.id, { userId: 'ayse', admin: false })).toBe(true);
    expect(await t.services.skills.mayChange(mine.id, { userId: 'yonetici', admin: true })).toBe(false);
    const team = await t.services.skills.create({ name: 'shared-way', description: 'd', body: 'b' }, 'ayse');
    expect(await t.services.skills.mayChange(team.id, { userId: 'yonetici', admin: true })).toBe(true);
    expect(await t.services.skills.mayChange(team.id, { userId: 'mert', admin: false })).toBe(false);
  });

  it('shares a personal skill with the team and copies a team skill for oneself', async () => {
    const mine = await make(ayse, 'quarterly', 'personal', 'my quarterly');
    const shared = await ayse.api<Skill>('POST', `/api/skills/${mine.body.id}/share`);
    expect(shared.status).toBe(200);
    expect(shared.body.scope).toBe('team');
    expect(shared.body.body).toBe('my quarterly');
    // The team copy is turned on only for bots the person may change; they may only chat with this one.
    expect(shared.body.botIds).toEqual([]);
    await t.api('PUT', `/api/skills/${shared.body.id}/bots/${botId}`, { on: true });
    expect((await mert.api('PUT', `/api/skills/${shared.body.id}/bots/${botId}`, { on: false })).status).toBe(
      403,
    );
    expect(names((await mert.api<Skill[]>('GET', '/api/skills')).body)).toContain('team:quarterly');
    // The name is the team's now, so a second share is refused.
    expect((await ayse.api('POST', `/api/skills/${mine.body.id}/share`)).status).toBe(409);
    // A team skill cannot be shared again, and mert makes a version of his own from it.
    expect((await ayse.api('POST', `/api/skills/${shared.body.id}/share`)).status).toBe(409);
    const copy = await mert.api<Skill>('POST', `/api/skills/${shared.body.id}/personal-copy`);
    expect(copy.status).toBe(200);
    expect(copy.body.scope).toBe('personal');
    expect(copy.body.userId).toBe('mert');
    expect((await mert.api('POST', `/api/skills/${shared.body.id}/personal-copy`)).status).toBe(409);
    await mert.api('PATCH', `/api/skills/${copy.body.id}`, { body: 'mert edit' });
    expect((await t.services.skills.get(shared.body.id)).body).toBe('my quarterly');
    expect((await t.services.skills.forBot(botId, 'mert')).find((s) => s.name === 'quarterly')?.body).toBe(
      'mert edit',
    );
  });

  it('removing a person removes their personal skills and leaves the team’s', async () => {
    const gone = await t.person('gidecek');
    await make(gone, 'bye-personal', 'personal');
    await t.services.skills.create({ name: 'bye-team', description: 'd', body: 'b' }, 'gidecek');
    expect((await admin.api('DELETE', '/api/people/gidecek')).status).toBeLessThan(300);
    const all = await t.services.ctx.db.select({ name: schema.skills.name }).from(schema.skills);
    expect(all.map((r) => r.name)).not.toContain('bye-personal');
    expect(all.map((r) => r.name)).toContain('bye-team');
  });

  it('a skill a bot saves is the person’s own once the server has several people', async () => {
    expect(await t.services.skills.defaultScope()).toBe('personal');
  });
});
