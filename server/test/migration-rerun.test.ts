import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { openDb } from '../src/db';

describe('bir dalın önceden eklediği sütun', () => {
  let dir = '';
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('agent_model sütunu zaten olan veritabanı açılır', async () => {
    dir = mkdtempSync(join(tmpdir(), 'leafbot-migration-'));
    const db = await openDb({ url: null, dataDir: dir, memory: false });
    // As on a database the branch build ran on: the column is there when 0143 runs. Its statements
    // are run again here rather than by dropping its record, as the migrator only runs what comes
    // after the newest record, and later migrations keep 0143 from being the newest.
    const file = join(import.meta.dirname, '../drizzle/0143_bot_agent_model.sql');
    for (const statement of readFileSync(file, 'utf8').split('--> statement-breakpoint'))
      if (statement.replace(/--.*$/gm, '').trim()) await db.db.execute(sql.raw(statement));
    const rows = await db.db.execute(
      sql`select column_name from information_schema.columns where table_name = 'bots' and column_name = 'agent_model'`,
    );
    await db.close();
    expect((rows as unknown as { rows: unknown[] }).rows).toHaveLength(1);
  });
});
