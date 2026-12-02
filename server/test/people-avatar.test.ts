import type { PersonInfo } from '@leafbot/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OWNER_ID } from '../src/users';
import { testServer, type Person, type TestServer } from './helpers';

// A one-pixel PNG: small, and a picture the server accepts.
const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const png = `data:image/png;base64,${PNG}`;

describe('kişinin kendi fotoğrafı', () => {
  let t: TestServer;
  let admin: Person;
  let ayse: Person;
  let can: Person;
  beforeAll(async () => {
    t = await testServer();
    admin = await t.person('yonetici', 'admin');
    ayse = await t.person('ayse');
    can = await t.person('can');
  });
  afterAll(() => t.dispose());

  const seenBy = async (who: Person, id: string) =>
    (await who.api<PersonInfo[]>('GET', '/api/people')).body.find((p) => p.id === id)?.avatar;

  it('kişi kendi fotoğrafını koyar; kişi listesini gören herkes görür, kaldırınca gider', async () => {
    expect((await ayse.api('PUT', `/api/people/${ayse.id}/avatar`, { image: png })).status).toBe(200);
    expect(await seenBy(can, ayse.id)).toBe(png);
    expect(await seenBy(ayse, ayse.id)).toBe(png);
    expect((await ayse.api('DELETE', `/api/people/${ayse.id}/avatar`)).status).toBe(200);
    expect(await seenBy(can, ayse.id)).toBeNull();
  });

  it('başkasının fotoğrafını üye değiştiremez ve kaldıramaz; yönetici kaldırabilir', async () => {
    await ayse.api('PUT', `/api/people/${ayse.id}/avatar`, { image: png });
    expect((await can.api('PUT', `/api/people/${ayse.id}/avatar`, { image: png })).status).toBe(403);
    expect((await can.api('DELETE', `/api/people/${ayse.id}/avatar`)).status).toBe(403);
    expect(await seenBy(can, ayse.id)).toBe(png);
    expect((await admin.api('DELETE', `/api/people/${ayse.id}/avatar`)).status).toBe(200);
    expect(await seenBy(can, ayse.id)).toBeNull();
  });

  it('sahibin fotoğrafını yönetici değiştiremez, sahip değiştirir; olmayan kişi 404', async () => {
    expect((await admin.api('PUT', `/api/people/${OWNER_ID}/avatar`, { image: png })).status).toBe(403);
    expect((await t.api('PUT', `/api/people/${OWNER_ID}/avatar`, { image: png })).status).toBe(200);
    expect(await seenBy(can, OWNER_ID)).toBe(png);
    expect((await admin.api('PUT', '/api/people/yok-boyle-biri/avatar', { image: png })).status).toBe(404);
  });

  it('resim olmayanı, vektörü, başka türde bayt taşıyanı ve büyüğünü kabul etmez', async () => {
    const put = (image: string) => ayse.api('PUT', `/api/people/${ayse.id}/avatar`, { image });
    expect((await put('data:image/svg+xml;base64,PHN2Zy8+')).status).toBe(400);
    expect((await put('merhaba')).status).toBe(400);
    // Says JPEG, holds a PNG.
    expect((await put(`data:image/jpeg;base64,${PNG}`)).status).toBe(400);
    // Says PNG, holds text.
    expect((await put(`data:image/png;base64,${Buffer.from('düz yazı').toString('base64')}`)).status).toBe(
      400,
    );
    expect((await put(`data:image/png;base64,${'A'.repeat(70_000)}`)).status).toBe(400);
    expect((await ayse.api('PUT', `/api/people/${ayse.id}/avatar`, { image: png, extra: 1 })).status).toBe(
      400,
    );
    expect(await seenBy(can, ayse.id)).toBeNull();
  });
});
