import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PGlite } from '@electric-sql/pglite';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig, type Config } from '../src/config';
import { openDb, type DbHandle } from '../src/db';
import { isBackup, MOVED_FILE, moveRows, openServerDb, ranBefore, type MoveSource } from '../src/db/move';
import { translator } from '../src/i18n';

const t = translator('en');
const clientOf = (h: DbHandle) => (h.db as unknown as { $client: PGlite }).$client;

/** An embedded database standing in for the old PostgreSQL: the same SQL answers the same way. */
function sourceOf(pg: PGlite): MoveSource {
  return {
    isSetUp: async () => true,
    tables: async () =>
      (
        await pg.query<{ table_name: string }>(
          `select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`,
        )
      ).rows.map((r) => r.table_name),
    copyOut: async (query) => {
      const res = await pg.query(`copy (${query}) to '/dev/blob'`);
      // No rows, no blob.
      return res.blob ? Buffer.from(await res.blob.arrayBuffer()) : Buffer.alloc(0);
    },
    one: async (query) => (await pg.query<Record<string, unknown>>(query)).rows[0] ?? {},
    close: async () => {},
  };
}

// A value as the vault seals it: it must arrive exactly as written, never read through the app.
const SEALED = 'yb1:AAAAAAAAAAAAAAAA:AAAAAAAAAAAAAAAAAAAAAA==:c2VhbGVk';

describe('veritabanını PostgreSQL’den gömülü veritabanına taşıma', () => {
  const handles: DbHandle[] = [];
  const dirs: string[] = [];
  afterEach(async () => {
    for (const h of handles.splice(0)) await h.close();
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  const memory = async () => {
    const h = await openDb({ url: null, dataDir: '', memory: true });
    handles.push(h);
    // Without what the migrations put in, so each test says what the rows are.
    await clientOf(h).exec(`truncate users cascade`);
    return clientOf(h);
  };

  it('her satırı olduğu gibi taşır: mühürlü metin, JSON, saat, satır sonu, boş değer, oturumlar ve sayaçlar', async () => {
    const from = await memory();
    await from.exec(`set timezone to 'Europe/Istanbul'`);
    await from.exec(`
      insert into users (id, role, display_name, created_at) values
        ('u1', 'owner', E'Ali\\tVeli\\nikinci satır \\\\ ters', '2026-03-01 12:00:00+03'),
        ('u2', 'member', null, '2026-03-02 00:00:00.123456+00');
      insert into sessions (id, user_id, user_agent) values ('s1', 'u2', 'Telefon');
      insert into whatsapp_chats (jid, kind, name, threads) values
        ('905551112233@s.whatsapp.net', 'person', '${SEALED}', '{"a": "b", "sayı": 1}');
      insert into whatsapp_messages (chat, external_id, text, at) values
        ('905551112233@s.whatsapp.net', 'm1', 'bir', now()), ('905551112233@s.whatsapp.net', 'm2', 'iki', now());
    `);
    // The move reads PostgreSQL in UTC, as its connection asks.
    await from.exec(`set timezone to 'UTC'`);
    const to = await memory();
    const result = await moveRows(sourceOf(from), to, t);
    expect(result.rows).toBeGreaterThanOrEqual(6);

    const user = (
      await to.query<{ display_name: string; at: string }>(
        `select display_name, created_at at time zone 'UTC' as at from users where id = 'u1'`,
      )
    ).rows[0]!;
    expect(user.display_name).toBe('Ali\tVeli\nikinci satır \\ ters');
    expect(String(user.at)).toContain('09:00');
    const chat = (
      await to.query<{ name: string; threads: unknown }>(`select name, threads from whatsapp_chats`)
    ).rows[0]!;
    expect(chat.name).toBe(SEALED);
    expect(chat.threads).toEqual({ a: 'b', sayı: 1 });
    expect((await to.query(`select id from sessions`)).rows).toEqual([{ id: 's1' }]);
    // The counter goes on after the copied rows instead of handing out their numbers again.
    await to.exec(
      `insert into whatsapp_messages (chat, external_id, text, at) values ('905551112233@s.whatsapp.net', 'm3', 'üç', now())`,
    );
    const seqs = (await to.query<{ seq: number }>(`select seq from whatsapp_messages order by seq`)).rows;
    expect(seqs.map((r) => Number(r.seq))).toEqual([1, 2, 3]);
  });

  it('hedefte olanı siler, birden çok parçalık tabloyu eksiksiz taşır', async () => {
    const from = await memory();
    await from.exec(`insert into users (id, role) values ('u1', 'owner')`);
    await from.exec(`insert into whatsapp_chats (jid, kind) values ('c', 'group')`);
    await from.exec(
      `insert into whatsapp_messages (chat, external_id, text, at) select 'c', 'm' || i, 'mesaj ' || i, now() from generate_series(1, 4500) i`,
    );
    const to = await memory();
    await to.exec(`insert into users (id, role) values ('eski', 'owner')`);
    await moveRows(sourceOf(from), to, t);
    expect((await to.query(`select id from users`)).rows).toEqual([{ id: 'u1' }]);
    expect(
      (await to.query<{ n: number }>(`select count(*)::int as n from whatsapp_messages`)).rows[0]!.n,
    ).toBe(4500);
  });

  it('bu sürümün bilmediği bir tablo varsa hiçbir şey taşımaz', async () => {
    const from = await memory();
    await from.exec(`create table yarinin_tablosu (id text)`);
    const to = await memory();
    await to.exec(`insert into users (id, role) values ('kalsın', 'owner')`);
    await expect(moveRows(sourceOf(from), to, t)).rejects.toThrow('yarinin_tablosu');
    expect((await to.query(`select id from users`)).rows).toEqual([{ id: 'kalsın' }]);
  });

  it('elle alınmış bir yedek tabloyu PostgreSQL’de bırakır, gerisini taşır', async () => {
    const from = await memory();
    await from.exec(`create table bots_instructions_backup_20261118 (id text)`);
    await from.exec(`insert into users (id, role) values ('u1', 'owner')`);
    const to = await memory();
    await moveRows(sourceOf(from), to, t);
    expect((await to.query(`select id from users`)).rows).toEqual([{ id: 'u1' }]);
  });

  it('yalnız adında yedek sözcüğü geçeni yedek sayar', () => {
    expect(isBackup('bots_instructions_backup_20261118')).toBe(true);
    expect(isBackup('backup_threads')).toBe(true);
    expect(isBackup('users_bak')).toBe(true);
    expect(isBackup('backups')).toBe(false);
    expect(isBackup('bakery')).toBe(false);
  });

  it('kopya kaynakla aynı çıkmazsa taşınmış saymaz', async () => {
    const from = await memory();
    await from.exec(`insert into users (id, role) values ('u1', 'owner')`);
    const source = sourceOf(from);
    // A source whose rows read differently afterwards, as a wrong copy would.
    const lying: MoveSource = { ...source, one: async () => ({ n: '1', h: 'başka' }) };
    await expect(moveRows(lying, await memory(), t)).rejects.toThrow();
  });

  it('taşınacak veritabanı DATABASE_URL olarak da verilmişse gömülü veritabanında çalışır', () => {
    const old = 'postgres://leafbot:x@db:5432/leafbot';
    const moving = loadConfig({ LEAFBOT_DATA_DIR: '/tmp/x', DATABASE_URL: old, LEAFBOT_MOVE_DB_FROM: old });
    expect(moving.databaseUrl).toBeNull();
    expect(moving.moveDbFrom).toBe(old);
    // Another PostgreSQL named on purpose is used as it is.
    const outside = loadConfig({
      LEAFBOT_DATA_DIR: '/tmp/x',
      DATABASE_URL: 'postgres://dış/db',
      LEAFBOT_MOVE_DB_FROM: old,
    });
    expect(outside.databaseUrl).toBe('postgres://dış/db');
    expect(loadConfig({ LEAFBOT_DATA_DIR: '/tmp/x', DATABASE_URL: '' }).databaseUrl).toBeNull();
  });

  describe('sunucu açılırken', () => {
    const configFor = (dataDir: string): Config =>
      ({
        dataDir,
        databaseUrl: null,
        memoryDb: false,
        // Nothing listens here: a test that reaches for it fails.
        moveDbFrom: 'postgres://leafbot:x@127.0.0.1:9/leafbot',
      }) as Config;
    const folder = () => {
      const d = mkdtempSync(join(tmpdir(), 'leafbot-move-'));
      dirs.push(d);
      return d;
    };

    it('hiç kullanılmamış bir veri klasöründe PostgreSQL yanıt vermezse boş açılır, taşındı diye not eder', async () => {
      const dir = folder();
      expect(ranBefore(dir)).toBe(false);
      handles.push(await openServerDb(configFor(dir), { sourceWaitMs: 0 }));
      expect(JSON.parse(readFileSync(join(dir, MOVED_FILE), 'utf8')).fresh).toBe(true);
    });

    it('önceki bir sunucunun klasöründe PostgreSQL yoksa boş açılmaz', async () => {
      const dir = folder();
      mkdirSync(join(dir, 'workspaces'));
      await expect(openServerDb(configFor(dir), { sourceWaitMs: 0 })).rejects.toThrow();
      expect(existsSync(join(dir, MOVED_FILE))).toBe(false);
      expect(existsSync(join(dir, 'db'))).toBe(false);
    });

    it('taşındıktan sonra PostgreSQL’e bir daha bakmaz', async () => {
      const dir = folder();
      mkdirSync(join(dir, 'workspaces'));
      const first = await openServerDb({ ...configFor(dir), moveDbFrom: null }, {});
      await first.close();
      rmSync(join(dir, MOVED_FILE), { force: true });
      // Marked by hand as a finished move would leave it.
      const { writeFileSync } = await import('node:fs');
      writeFileSync(join(dir, MOVED_FILE), '{"from":"postgres"}\n');
      handles.push(await openServerDb(configFor(dir), { sourceWaitMs: 0 }));
    });
  });
});
