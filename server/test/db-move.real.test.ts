import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PGlite } from '@electric-sql/pglite';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import type { Config } from '../src/config';
import { openDb, type DbHandle } from '../src/db';
import { MOVED_FILE, openServerDb } from '../src/db/move';

/**
 * The move against a real PostgreSQL, which the other tests stand in for with an embedded database:
 * the network driver's COPY stream, a server whose own time zone is not UTC and the comparison have
 * to agree with PostgreSQL itself. Skipped unless a database is named; it EMPTIES that database.
 *
 *   docker run -d --rm --name leafbot-pg-test -e POSTGRES_PASSWORD=x -p 127.0.0.1:55432:5432 postgres:17-alpine
 *   LEAFBOT_TEST_POSTGRES_URL=postgres://postgres:x@127.0.0.1:55432/postgres \
 *     pnpm vitest run --project server test/db-move.real
 */
const url = process.env.LEAFBOT_TEST_POSTGRES_URL;

// A value as the vault seals it: it must arrive exactly as written, never read through the app.
const SEALED = 'yb1:AAAAAAAAAAAAAAAA:AAAAAAAAAAAAAAAAAAAAAA==:c2VhbGVk';
const ROWS = 4500;

describe.skipIf(!url)('gerçek PostgreSQL’den gömülü veritabanına taşıma', () => {
  const dirs: string[] = [];
  const handles: DbHandle[] = [];
  afterAll(async () => {
    for (const h of handles.splice(0)) await h.close();
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it('önceki sunucunun verisini olduğu gibi taşır, PostgreSQL’i olduğu gibi bırakır', async () => {
    const sql = postgres(url!, { max: 1, onnotice: () => {} });
    try {
      await sql.unsafe(
        `drop schema if exists drizzle cascade; drop schema public cascade; create schema public`,
      );
      // The old server's database, as its migrations left it.
      await (await openDb({ url: url!, dataDir: '', memory: false })).close();
      // Times must come out the same whatever zone the server hands its connections by default.
      const [{ db }] = (await sql`select current_database() as db`) as unknown as [{ db: string }];
      await sql.unsafe(`alter database "${db}" set timezone to 'Europe/Istanbul'`);
      await sql.unsafe(`
        truncate users cascade;
        insert into users (id, role, display_name, created_at) values
          ('u1', 'owner', E'Ali\\tVeli\\nikinci satır \\\\ ters', '2026-03-01 12:00:00+03'),
          ('u2', 'member', null, '2026-03-02 00:00:00.123456+00');
        insert into sessions (id, user_id, user_agent) values ('s1', 'u2', 'Telefon');
        insert into whatsapp_chats (jid, kind, name, threads) values
          ('905551112233@s.whatsapp.net', 'person', '${SEALED}', '{"a": "b", "sayı": 1}');
        insert into whatsapp_messages (chat, external_id, text, at)
          select '905551112233@s.whatsapp.net', 'm' || i, E'mesaj\\n' || i, now() - i * interval '1 second'
          from generate_series(1, ${ROWS}) i;
        create table bots_backup_20261118 (id text);
        insert into bots_backup_20261118 values ('eski');
      `);
    } finally {
      await sql.end();
    }

    const dir = mkdtempSync(join(tmpdir(), 'leafbot-move-real-'));
    dirs.push(dir);
    // A folder an earlier server used: without PostgreSQL it would not start.
    mkdirSync(join(dir, 'workspaces'));
    const config = { dataDir: dir, databaseUrl: null, memoryDb: false, moveDbFrom: url! } as Config;
    const handle = await openServerDb(config, { sourceWaitMs: 10_000 });
    handles.push(handle);

    const marker = JSON.parse(readFileSync(join(dir, MOVED_FILE), 'utf8'));
    expect(marker.from).toBe('postgres');
    expect(marker.rows).toBeGreaterThanOrEqual(ROWS + 4);

    const to = (handle.db as unknown as { $client: PGlite }).$client;
    expect(handle.kind).toBe('pglite');
    await to.exec(`set timezone to 'UTC'`);
    const user = (
      await to.query<{ display_name: string; at: string }>(
        `select display_name, to_char(created_at, 'YYYY-MM-DD HH24:MI:SS') as at from users where id = 'u1'`,
      )
    ).rows[0]!;
    expect(user.display_name).toBe('Ali\tVeli\nikinci satır \\ ters');
    expect(user.at).toBe('2026-03-01 09:00:00');
    const chat = (
      await to.query<{ name: string; threads: unknown }>(`select name, threads from whatsapp_chats`)
    ).rows[0]!;
    expect(chat.name).toBe(SEALED);
    expect(chat.threads).toEqual({ a: 'b', sayı: 1 });
    expect(
      (await to.query<{ n: number }>(`select count(*)::int as n from whatsapp_messages`)).rows[0]!.n,
    ).toBe(ROWS);
    // The counter goes on after the copied rows.
    await to.exec(
      `insert into whatsapp_messages (chat, external_id, text, at) values ('905551112233@s.whatsapp.net', 'yeni', 'yeni', now())`,
    );
    const last = (await to.query<{ seq: number }>(`select max(seq)::int as seq from whatsapp_messages`))
      .rows[0]!;
    expect(last.seq).toBe(ROWS + 1);

    // PostgreSQL is only read: its rows and the hand-made copy are where they were.
    const after = postgres(url!, { max: 1, onnotice: () => {} });
    try {
      const [{ n }] = (await after`select count(*)::int as n from whatsapp_messages`) as unknown as [
        { n: number },
      ];
      expect(n).toBe(ROWS);
      expect(await after`select id from bots_backup_20261118`).toEqual([{ id: 'eski' }]);
    } finally {
      await after.end();
    }
  });
});
