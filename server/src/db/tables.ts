import { is } from 'drizzle-orm';
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core';
import * as schema from './schema';

/** Every table, parents before the tables whose rows point at them. */
export function tablesInOrder(): PgTable[] {
  const tables = (Object.values(schema) as unknown[]).filter((x): x is PgTable => is(x, PgTable));
  const parents = new Map(
    tables.map((t) => [
      t,
      new Set(
        getTableConfig(t)
          .foreignKeys.map((fk) => fk.reference().foreignTable)
          .filter((p) => p !== t),
      ),
    ]),
  );
  const out: PgTable[] = [];
  const placed = new Set<PgTable>();
  while (out.length < tables.length) {
    const next = tables.find((t) => !placed.has(t) && [...parents.get(t)!].every((p) => placed.has(p)));
    if (!next) throw new Error('backup: the tables refer to each other in a circle');
    out.push(next);
    placed.add(next);
  }
  return out;
}
