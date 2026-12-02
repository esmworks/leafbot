import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { SkillCreate } from '@leafbot/shared';
import { schema } from '../src/db';
import { translator } from '../src/i18n';
import { testServer, type TestServer } from './helpers';

let t: TestServer;
afterEach(() => t?.dispose());

const row = async (server: TestServer, key: string) =>
  (await server.db.db.select().from(schema.skills).where(eq(schema.skills.builtIn, key)))[0];

describe('abonelik bulma ve veri simsarı çıkış becerileri', () => {
  it('her bota hazır gelir; bot skill_read ile okur', async () => {
    t = await testServer({}, { builtInSkills: true });
    const bot = await t.bot();
    const ids = (await t.services.skills.forBot(bot.id)).map((s) => s.name);
    expect(ids).toEqual(expect.arrayContaining(['find-subscriptions', 'data-broker-opt-out']));
    const thread = (await t.api<{ id: string }>('GET', `/api/bots/${bot.id}/main-thread`)).body;
    await t.send(thread.id, '[araç:skill_read {"name":"find-subscriptions"}]');
    await t.services.turns.idle();
    expect((await t.messages(thread.id)).at(-1)!.text).toContain('sends: true');
  });

  it('iptal ve gönderme adımları onay kartına bağlıdır; kişisel bilgi yalnız sohbetten alınır, hiçbir yere yazılmaz', async () => {
    t = await testServer({}, { builtInSkills: true });
    const subs = (await row(t, 'find-subscriptions'))!;
    const broker = (await row(t, 'data-broker-opt-out'))!;
    for (const r of [subs, broker]) {
      expect(r.body).toContain('sends: true');
      // Both are valid skills, so a bot can read and the person can edit them.
      expect(SkillCreate.safeParse({ name: r.name, description: r.description, body: r.body }).success).toBe(
        true,
      );
    }
    // The server's language in a test is Turkish.
    expect(subs.body).toContain('onaylamadan iptal etme');
    expect(broker.body).toContain('notlara ya da belleğe yazma');
    // No payment handling of its own.
    expect(subs.body).toContain('Yeni bir ödeme işlemi yapma');
  });

  it('Türkçe ve İngilizce metni vardır', () => {
    // Needs no server; the one of the test before is already closed.
    t = undefined as unknown as TestServer;
    for (const locale of ['tr', 'en'] as const) {
      const text = translator(locale);
      for (const key of ['skill.findSubscriptions.body', 'skill.brokerOptOut.body'] as const) {
        expect(text(key).length).toBeGreaterThan(500);
        expect(text(key)).toContain('sends: true');
      }
    }
  });
});
