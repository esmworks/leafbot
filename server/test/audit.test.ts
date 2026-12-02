import type { AuditPage, Routine } from '@leafbot/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { schema } from '../src/db';
import { testServer, type TestServer } from './helpers';

describe('denetim kaydı', () => {
  let t: TestServer;
  beforeAll(async () => {
    t = await testServer();
  });
  afterAll(() => t.dispose());

  const audit = async (q = '') => (await t.api<AuditPage>('GET', `/api/audit${q}`)).body;
  const actions = async (q = '') => (await audit(q)).entries.map((e) => e.action);

  it('üye listeyi okuyamaz, yönetici okur', async () => {
    const ayse = await t.person('ayse');
    const yonetici = await t.person('yonetici', 'admin');
    expect((await ayse.api('GET', '/api/audit')).status).toBe(403);
    expect((await yonetici.api('GET', '/api/audit')).status).toBe(200);
  });

  it('rutinin oluşturulması, değişmesi, durdurulması ve silinmesi yazılır; değer ve metin yazılmaz', async () => {
    const bot = await t.bot();
    const r = (
      await t.api<Routine>('POST', '/api/routines', {
        botId: bot.id,
        name: 'Sabah',
        prompt: 'GIZLI-ISTEM-METNI',
        schedule: { type: 'weekly', days: [0], time: '18:00' },
      })
    ).body;
    await t.api('PATCH', `/api/routines/${r.id}`, { prompt: 'BASKA-GIZLI-METIN' });
    await t.api('PATCH', `/api/routines/${r.id}`, { enabled: false });
    await t.api('DELETE', `/api/routines/${r.id}`);
    const page = await audit('?kind=routine');
    expect(page.entries.map((e) => e.action)).toEqual([
      'routine.deleted',
      'routine.paused',
      'routine.changed',
      'routine.created',
    ]);
    expect(page.entries[0]!.targetName).toBe('Sabah');
    expect(page.entries[2]!.fields).toEqual(['prompt']);
    expect(page.entries[0]!.actorId).toBe('owner');
    expect(JSON.stringify(page)).not.toContain('GIZLI');
    const rows = await t.db.db.select().from(schema.auditLog);
    expect(JSON.stringify(rows)).not.toContain('GIZLI');
  });

  it('bot paylaşımı, bot ve konuşma silme yazılır', async () => {
    const bot = await t.bot();
    const ayse = await t.person('paylasilan');
    await t.api('PUT', `/api/bots/${bot.id}/access`, { everyone: 'none', people: { [ayse.id]: 'chat' } });
    const thread = (await t.api<{ id: string }>('POST', `/api/bots/${bot.id}/threads`, {})).body;
    await t.api('DELETE', `/api/threads/${thread.id}`);
    await t.api('POST', `/api/bots/${bot.id}/archive`);
    await t.api('DELETE', `/api/bots/${bot.id}`);
    const all = await actions();
    expect(all).toEqual(expect.arrayContaining(['bot.sharing', 'thread.deleted', 'bot.deleted']));
    const sharing = (await audit('?kind=bot')).entries.find((e) => e.action === 'bot.sharing')!;
    expect(sharing.fields).toEqual(['people']);
  });

  it('bağlantı silme yazılır, adıyla', async () => {
    await t.db.db.insert(schema.connections).values({
      id: 'bag-1',
      userId: null,
      slug: 'bag-1',
      name: 'Takvim',
      url: 'https://example.com/mcp',
      auth: 'none',
      status: 'connected',
      allBots: true,
    });
    expect((await t.api('DELETE', '/api/connections/bag-1')).status).toBe(200);
    const [e] = (await audit('?kind=connection')).entries;
    expect(e).toMatchObject({ action: 'connection.deleted', targetName: 'Takvim' });
  });

  it('rol değişimi ve kişi silme yazılır; ayarlarda yalnız alan adı yazılır, değer yazılmaz', async () => {
    const kisi = await t.person('rolcu');
    await t.api('PATCH', `/api/people/${kisi.id}`, { role: 'admin' });
    await t.api('PATCH', '/api/settings', { defaultModel: 'GIZLI-MODEL-ADI' });
    await t.api('DELETE', `/api/people/${kisi.id}`);
    const all = await audit();
    expect(all.entries.map((e) => e.action)).toEqual(
      expect.arrayContaining(['person.role', 'settings.changed', 'person.removed']),
    );
    expect(all.entries.find((e) => e.action === 'settings.changed')!.fields).toEqual(['defaultModel']);
    expect(all.entries.find((e) => e.action === 'person.role')!.fields).toEqual(['member > admin']);
    expect(JSON.stringify(all)).not.toContain('GIZLI');
  });

  it('kişiye ve türe göre süzer, sayfalar; eski not ve bot geçmişi satırlarını göstermez', async () => {
    await t.db.db.insert(schema.auditLog).values({
      id: 'eski-1',
      actor: 'user:owner',
      action: 'update',
      targetType: 'memory',
      targetId: 'x',
      after: { text: 'ANI-METNI' },
      owner: 'user:owner',
    });
    expect(JSON.stringify(await audit())).not.toContain('ANI-METNI');
    const settings = await audit('?kind=settings');
    expect(settings.entries.every((e) => e.kind === 'settings')).toBe(true);
    expect((await audit('?person=yok-boyle-biri')).entries).toEqual([]);
    const first = await audit('?kind=routine');
    // Page through one by one: the cursor must not skip or repeat lines.
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 20; i++) {
      const page: AuditPage = (
        await t.api<AuditPage>('GET', `/api/audit?kind=routine&limit=1${cursor ? `&cursor=${cursor}` : ''}`)
      ).body;
      seen.push(...page.entries.map((e) => e.id));
      if (!page.next) break;
      cursor = page.next;
    }
    expect(seen).toEqual(first.entries.map((e) => e.id));
    expect(new Set(seen).size).toBe(seen.length);
  });
});
