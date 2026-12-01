import { mkdtempSync, rmSync } from 'node:fs';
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
    const first = await openDb({ url: null, dataDir: dir, memory: false });
    // As on a database the branch build ran on: the column is there, 0143 is not recorded.
    await first.db.execute(
      sql`delete from drizzle.__drizzle_migrations where created_at = (select max(created_at) from drizzle.__drizzle_migrations)`,
    );
    await first.close();

    const again = await openDb({ url: null, dataDir: dir, memory: false });
    const rows = await again.db.execute(
      sql`select column_name from information_schema.columns where table_name = 'bots' and column_name = 'agent_model'`,
    );
    await again.close();
    expect((rows as unknown as { rows: unknown[] }).rows).toHaveLength(1);
  });
});
