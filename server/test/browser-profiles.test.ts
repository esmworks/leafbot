import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { browserProfileDir } from '../src/services/browser-profiles';
import { testServer, type TestServer } from './helpers';

/**
 * A browser profile is a storage of its own, so a profile belongs to one person and only they
 * reach it: another person's profile is not found rather than shared.
 */
describe('tarayıcı profilleri', () => {
  let t: TestServer;
  beforeEach(async () => {
    t = await testServer();
  });
  afterEach(() => t.dispose());

  const profiles = async () =>
    (await t.api<{ id: string; name: string; bots: string[] }[]>('GET', '/api/browser-profiles')).body;

  it('creates a profile, names it, and lets a bot run in it', async () => {
    const bot = await t.bot({ name: 'Araştırma' });
    const made = await t.api<{ id: string }>('POST', '/api/browser-profiles', { name: 'Müşteri A' });
    expect(made.status).toBe(200);
    expect(await profiles()).toEqual([expect.objectContaining({ name: 'Müşteri A', bots: [] })]);

    expect(
      (await t.api('PUT', `/api/bots/${bot.id}/browser-profile`, { profileId: made.body.id })).status,
    ).toBe(200);
    expect((await profiles())[0]!.bots).toEqual([bot.id]);
    // The bot reads back with its profile, and its browser folder follows it.
    const read = await t.api<{ browserProfileId: string | null }>('GET', `/api/bots/${bot.id}`);
    expect(read.body.browserProfileId).toBe(made.body.id);
    expect(browserProfileDir(t.services.ctx.config.dataDir, bot.id, made.body.id)).toContain(
      `profile-${made.body.id}`,
    );

    // Back to a profile of its own: the folder follows the bot again.
    await t.api('PUT', `/api/bots/${bot.id}/browser-profile`, { profileId: null });
    expect(
      (await t.api<{ browserProfileId: string | null }>('GET', `/api/bots/${bot.id}`)).body.browserProfileId,
    ).toBeNull();
    expect(browserProfileDir(t.services.ctx.config.dataDir, bot.id, null)).toBe(
      join(t.services.ctx.config.dataDir, 'browsers', bot.id),
    );
  });

  it('takes one name once, and lets the same two bots share a profile', async () => {
    await t.api('POST', '/api/browser-profiles', { name: 'Ekip' });
    expect((await t.api('POST', '/api/browser-profiles', { name: 'Ekip' })).status).toBe(400);
    const [first, second] = [await t.bot({ name: 'Bir' }), await t.bot({ name: 'İki' })];
    const profile = (await profiles())[0]!;
    for (const bot of [first, second])
      await t.api('PUT', `/api/bots/${bot.id}/browser-profile`, { profileId: profile.id });
    expect((await profiles())[0]!.bots.sort()).toEqual([first.id, second.id].sort());
  });

  it('puts the bots on their own when a profile is deleted, and renames without losing it', async () => {
    const bot = await t.bot({ name: 'Araştırma' });
    const made = await t.api<{ id: string }>('POST', '/api/browser-profiles', { name: 'Müşteri B' });
    await t.api('PUT', `/api/bots/${bot.id}/browser-profile`, { profileId: made.body.id });

    expect(
      (await t.api('PATCH', `/api/browser-profiles/${made.body.id}`, { name: 'Müşteri B (eski)' })).status,
    ).toBe(200);
    expect((await profiles())[0]!.name).toBe('Müşteri B (eski)');

    expect((await t.api('DELETE', `/api/browser-profiles/${made.body.id}`)).status).toBe(200);
    expect(await profiles()).toEqual([]);
    expect(
      (await t.api<{ browserProfileId: string | null }>('GET', `/api/bots/${bot.id}`)).body.browserProfileId,
    ).toBeNull();
  });

  it('puts a bot on a profile only through its own route, which checks whose the profile is', async () => {
    const other = await t.person('baska2');
    const theirs = await other.api<{ id: string }>('POST', '/api/browser-profiles', { name: 'Onun' });
    const bot = await t.bot({ name: 'Benim' });
    // A bot edit that names a profile leaves the profile alone: it is not a field of the bot form.
    await t.api('PATCH', `/api/bots/${bot.id}`, { browserProfileId: theirs.body.id });
    expect(
      (await t.api<{ browserProfileId: string | null }>('GET', `/api/bots/${bot.id}`)).body.browserProfileId,
    ).toBeNull();
  });

  it("keeps another person's profile out of reach", async () => {
    const other = await t.person('baska');
    const mine = await t.api<{ id: string }>('POST', '/api/browser-profiles', { name: 'Benim' });
    expect((await other.api('GET', '/api/browser-profiles')).body).toEqual([]);
    // A bot of the other person cannot be put on my profile.
    const theirs = await t.bot({ name: 'Onun' });
    expect(
      (await other.api('PUT', `/api/bots/${theirs.id}/browser-profile`, { profileId: mine.body.id })).status,
    ).toBe(404);
  });
});
