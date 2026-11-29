import { existsSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PGlite, Transaction } from '@electric-sql/pglite';
import { pickLocale } from '@leafbot/shared';
import { getTableColumns, getTableName } from 'drizzle-orm';
import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import type { Config } from '../config';
import { translator } from '../i18n';
import { openDb, type DbHandle } from './index';
import { tablesInOrder } from './tables';

/**
 * Moving a server's database out of PostgreSQL into the embedded one in its data folder, once, when
 * the server starts. A server in Docker kept its database in a PostgreSQL container of its own; the
 * embedded database needs no second container and is backed up, put back and moved as part of the
 * data folder. The old database is only read, so it stays as it was for going back.
 *
 * Rows are copied as PostgreSQL writes them out (COPY), not through the app's columns: sealed
 * content needs the vault key to be read, which the server has not loaded yet, and a raw copy keeps
 * every value exactly. Each table is then compared on both sides before the server runs on the copy.
 */

/** Written into the data folder once the move is done, or found unneeded; the server never moves twice. */
export const MOVED_FILE = 'db-moved';
/** What the embedded database and the move keep in the data folder; anything else is an earlier server's. */
const OWN_FILES = new Set(['db', 'db.lock', MOVED_FILE, `${MOVED_FILE}.tmp`]);
/** Rows read and written at a time, so a large table never sits in memory whole. */
const CHUNK = 2000;
/** How long a PostgreSQL that is still starting is waited for. */
const SOURCE_WAIT_MS = 120_000;
/**
 * The same for a data folder no server has used: there is most likely nothing to move, but the
 * PostgreSQL started next to the server (with nothing ordering the two) gets the moment it needs.
 */
const FRESH_SOURCE_WAIT_MS = 20_000;

/** The PostgreSQL the rows come from; a test stands it in with an embedded database. */
export interface MoveSource {
  /** Whether a server ever set this database up. */
  isSetUp(): Promise<boolean>;
  /** The names of the tables in its public schema. */
  tables(): Promise<string[]>;
  /** What `COPY (query) TO STDOUT` writes, in text format. */
  copyOut(query: string): Promise<Buffer>;
  /** The first row a query answers. */
  one(query: string): Promise<Record<string, unknown>>;
  close(): Promise<void>;
}

export interface MoveResult {
  tables: number;
  rows: number;
}

/**
 * The server's database: the one `DATABASE_URL` names, or the embedded one, filled from the
 * PostgreSQL `LEAFBOT_MOVE_DB_FROM` names the first time it is needed.
 */
export async function openServerDb(
  config: Config,
  opts: { lockWaitMs?: number; sourceWaitMs?: number } = {},
): Promise<DbHandle> {
  const dbOpts = {
    url: config.databaseUrl,
    dataDir: config.dataDir,
    memory: config.memoryDb,
    ...(opts.lockWaitMs !== undefined && { lockWaitMs: opts.lockWaitMs }),
  };
  if (config.databaseUrl || config.memoryDb || !config.moveDbFrom) return openDb(dbOpts);
  if (existsSync(join(config.dataDir, MOVED_FILE))) return openDb(dbOpts);
  const t = translator(pickLocale([process.env.LC_ALL, process.env.LC_MESSAGES, process.env.LANG]));
  // PostgreSQL is asked first; only when it cannot be reached does the data folder decide. One no
  // server has used holds nothing to move, so it is not waited for long; one an earlier server used
  // is, and without PostgreSQL the server does not start rather than start empty.
  const fresh = !ranBefore(config.dataDir);
  const waitMs = opts.sourceWaitMs ?? (fresh ? FRESH_SOURCE_WAIT_MS : SOURCE_WAIT_MS);
  let source: MoveSource;
  try {
    source = await reachPostgres(config.moveDbFrom, t, waitMs);
  } catch (e) {
    if (!fresh) throw e;
    const handle = await openDb(dbOpts);
    markMoved(config.dataDir, { fresh: true });
    return handle;
  }
  try {
    if (!(await source.isSetUp())) {
      markMoved(config.dataDir, { empty: true });
      return openDb(dbOpts);
    }
    console.log(t('log.dbMoveStart'));
    // The old database is brought to this version first, as every update did, so both sides have
    // the same tables and columns.
    const old = await openDb({ url: config.moveDbFrom, dataDir: config.dataDir, memory: false });
    await old.close();
    const handle = await openDb(dbOpts);
    try {
      const result = await moveRows(source, pgliteOf(handle), t);
      markMoved(config.dataDir, { from: 'postgres', ...result });
      console.log(t('log.dbMoveDone', { tables: result.tables, rows: result.rows }));
      return handle;
    } catch (e) {
      await handle.close();
      throw e;
    }
  } finally {
    await source.close();
  }
}

/** Whether a server has run on this data folder: it holds something besides the embedded database. */
export function ranBefore(dataDir: string): boolean {
  if (!existsSync(dataDir)) return false;
  return readdirSync(dataDir).some((name) => !OWN_FILES.has(name));
}

function markMoved(dataDir: string, what: Record<string, unknown>) {
  const file = join(dataDir, MOVED_FILE);
  writeFileSync(`${file}.tmp`, `${JSON.stringify({ ...what, at: new Date().toISOString() })}\n`, {
    mode: 0o600,
  });
  renameSync(`${file}.tmp`, file);
}

function pgliteOf(handle: DbHandle): PGlite {
  return (handle.db as unknown as { $client: PGlite }).$client;
}

async function reachPostgres(
  url: string,
  t: ReturnType<typeof translator>,
  waitMs: number,
): Promise<MoveSource> {
  const { default: postgres } = await import('postgres');
  // In UTC on both sides, so times are written and compared the same way.
  const sql = postgres(url, { max: 1, onnotice: () => {}, connection: { TimeZone: 'UTC' } });
  const until = Date.now() + waitMs;
  for (;;) {
    try {
      await sql`select 1`;
      break;
    } catch {
      if (Date.now() > until) {
        await sql.end({ timeout: 1 }).catch(() => {});
        throw new Error(t('error.dbMoveNoSource'));
      }
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  return {
    isSetUp: async () => {
      const [row] = await sql`select to_regclass('drizzle.__drizzle_migrations') is not null as set_up`;
      return !!row?.set_up;
    },
    tables: async () =>
      (
        await sql`select table_name from information_schema.tables
          where table_schema = 'public' and table_type = 'BASE TABLE'`
      ).map((r) => String(r.table_name)),
    copyOut: async (query) => {
      const chunks: Buffer[] = [];
      for await (const chunk of await sql.unsafe(`copy (${query}) to stdout`).readable()) {
        chunks.push(chunk as Buffer);
      }
      return Buffer.concat(chunks);
    },
    one: async (query) => ((await sql.unsafe(query)) as Record<string, unknown>[])[0] ?? {},
    close: () => sql.end({ timeout: 5 }),
  };
}

/** A table named as a backup copy: `backup` or `bak` as one of its words. */
export const isBackup = (name: string) => /(^|_)(backup|bak)(_|$)/i.test(name);

const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** The columns rows are read in a stable order by: the primary key, or where each row lies. */
function orderOf(table: PgTable): string {
  const config = getTableConfig(table);
  const own = config.columns.filter((c) => c.primary).map((c) => c.name);
  const composite = config.primaryKeys[0]?.columns.map((c) => c.name) ?? [];
  const keys = own.length ? own : composite;
  return keys.length ? keys.map(quote).join(', ') : 'ctid';
}

/** A table's rows in a form both sides agree on: how many, and a hash of every row, in any order. */
const fingerprint = (name: string, cols: string) =>
  `select count(*)::text as n, coalesce(md5(string_agg(h, '' order by h collate "C")), '') as h
   from (select md5(r::text) as h from (select ${cols} from ${quote(name)}) r) x`;

/**
 * Every row of the source into the embedded database, which has the same tables (both were
 * brought to this version), replacing what is there, in one transaction; then every table is
 * compared on both sides. Returns how many tables and rows were copied.
 */
export async function moveRows(
  source: MoveSource,
  target: PGlite,
  t: ReturnType<typeof translator>,
): Promise<MoveResult> {
  const tables = tablesInOrder();
  const known = new Set(tables.map((table) => getTableName(table)));
  const others = (await source.tables()).filter((name) => !known.has(name));
  // A table this version does not know would be left behind; nothing is moved then. A copy someone
  // made by hand before a change (`bots_backup_20261118`) is no version's table and was never read
  // by the server: it stays in PostgreSQL, which is left as it was, and the log names it.
  const unknown = others.filter((name) => !isBackup(name));
  if (unknown.length) throw new Error(t('error.dbMoveUnknownTables', { tables: unknown.join(', ') }));
  const backups = others.filter(isBackup);
  if (backups.length) console.warn(t('log.dbMoveBackupsLeft', { tables: backups.join(', ') }));
  const columns = (table: PgTable) =>
    Object.values(getTableColumns(table))
      .map((c) => quote(c.name))
      .join(', ');
  let rows = 0;
  await target.exec(`set timezone to 'UTC'`);
  await target.transaction(async (tx: Transaction) => {
    // Rows go in as they were, with the links between tables as the source had them: the checks
    // and triggers of the copy are off for this transaction only.
    await tx.exec(`set local session_replication_role = replica`);
    await tx.exec(`truncate ${tables.map((table) => quote(getTableName(table))).join(', ')}`);
    for (const table of tables) {
      const name = getTableName(table);
      const cols = columns(table);
      const order = orderOf(table);
      for (let offset = 0; ; offset += CHUNK) {
        const data = await source.copyOut(
          `select ${cols} from ${quote(name)} order by ${order} limit ${CHUNK} offset ${offset}`,
        );
        if (!data.length) break;
        await tx.query(`copy ${quote(name)} (${cols}) from '/dev/blob'`, [], {
          blob: new Blob([new Uint8Array(data)]),
        });
        const lines = data
          .subarray(0, data.length - 1)
          .toString('utf8')
          .split('\n').length;
        rows += lines;
        if (lines < CHUNK) break;
      }
    }
    // Counters (serial columns) go on after the highest value copied.
    const serials = await tx.query<{ table_name: string; column_name: string }>(
      `select table_name, column_name from information_schema.columns
       where table_schema = 'public' and column_default like 'nextval(%'`,
    );
    for (const { table_name: name, column_name: col } of serials.rows) {
      await tx.query(
        `select setval(pg_get_serial_sequence($1, $2), coalesce((select max(${quote(col)}) from ${quote(name)}), 0) + 1, false)`,
        [quote(name), col],
      );
    }
  });
  for (const table of tables) {
    const name = getTableName(table);
    const query = fingerprint(name, columns(table));
    const [from, to] = [
      await source.one(query),
      (await target.query<Record<string, unknown>>(query)).rows[0] ?? {},
    ];
    if (String(from.n) !== String(to.n) || String(from.h) !== String(to.h)) {
      throw new Error(t('error.dbMoveMismatch', { table: name }));
    }
  }
  return { tables: tables.length, rows };
}
