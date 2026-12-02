import {
  cellText,
  cellValue,
  DEFAULT_TABLE_VIEW,
  findColumn,
  MAX_CELL,
  MAX_COLUMNS,
  MAX_LONG,
  MAX_ROWS,
  MAX_TABLES,
  rowTitle,
  type BotTable,
  type CellValue,
  type RowValues,
  type TableColumn,
  type TableRow,
  type TableShare,
  type TableView,
} from '@leafbot/shared';
import { and, asc, count, eq, inArray } from 'drizzle-orm';
import type { Ctx } from '../context';
import { schema } from '../db';
import { HttpError, isUniqueViolation, newId, notFound } from '../util';
import { csvCell } from './usage';

type TableRowDb = typeof schema.botTables.$inferSelect;
type RowDb = typeof schema.botTableRows.$inferSelect;

const toRow = (r: RowDb): TableRow => ({
  id: r.id,
  values: r.values,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
});

/**
 * Bots' tables. A bot defines a table by name with typed columns, then adds, changes and removes
 * rows; the person sees the same tables in the bot's panel and can correct or export them. Every
 * value is checked against its column's type, so a number column only ever holds numbers.
 */
export class TableService {
  constructor(private ctx: Ctx) {}

  private changed(botId: string) {
    this.ctx.bus.refresh({ scope: 'tables', botId });
  }

  async list(botId: string): Promise<BotTable[]> {
    const rows = await this.ctx.db
      .select()
      .from(schema.botTables)
      .where(eq(schema.botTables.botId, botId))
      .orderBy(asc(schema.botTables.createdAt));
    if (!rows.length) return [];
    const counts = await this.ctx.db
      .select({ tableId: schema.botTableRows.tableId, n: count() })
      .from(schema.botTableRows)
      .where(
        inArray(
          schema.botTableRows.tableId,
          rows.map((r) => r.id),
        ),
      )
      .groupBy(schema.botTableRows.tableId);
    const by = new Map(counts.map((c) => [c.tableId, Number(c.n)]));
    return rows.map((r) => this.toTable(r, by.get(r.id) ?? 0));
  }

  private toTable(r: TableRowDb, rowCount: number): BotTable {
    return {
      id: r.id,
      botId: r.botId,
      name: r.name,
      columns: r.columns,
      view: r.view ?? DEFAULT_TABLE_VIEW,
      rowCount,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    };
  }

  async get(id: string): Promise<BotTable> {
    const [row] = await this.ctx.db
      .select()
      .from(schema.botTables)
      .where(eq(schema.botTables.id, id))
      .limit(1);
    if (!row) throw notFound('table');
    return this.toTable(row, await this.rowCount(id));
  }

  private async rowCount(tableId: string): Promise<number> {
    const [c] = await this.ctx.db
      .select({ n: count() })
      .from(schema.botTableRows)
      .where(eq(schema.botTableRows.tableId, tableId));
    return Number(c?.n ?? 0);
  }

  /** Whether the bot keeps any table at all, or was let into another bot's. */
  async any(botId: string): Promise<boolean> {
    const [row] = await this.ctx.db
      .select({ id: schema.botTables.id })
      .from(schema.botTables)
      .where(eq(schema.botTables.botId, botId))
      .limit(1);
    if (row) return true;
    const [shared] = await this.ctx.db
      .select({ id: schema.botTableShares.tableId })
      .from(schema.botTableShares)
      .where(eq(schema.botTableShares.botId, botId))
      .limit(1);
    return !!shared;
  }

  /** The other bots let into a table. */
  async shares(tableId: string): Promise<TableShare[]> {
    const rows = await this.ctx.db
      .select({ botId: schema.botTableShares.botId, write: schema.botTableShares.write })
      .from(schema.botTableShares)
      .where(eq(schema.botTableShares.tableId, tableId))
      .orderBy(asc(schema.botTableShares.createdAt));
    return rows;
  }

  /**
   * Lets another bot into a table, or changes whether it may write; `by` is the person sharing it.
   * A bot's own table needs no sharing.
   */
  async share(tableId: string, botId: string, write: boolean, by: string | null): Promise<TableShare> {
    const table = await this.get(tableId);
    if (table.botId === botId) throw new HttpError(400, 'error.tableShareOwn');
    await this.ctx.db
      .insert(schema.botTableShares)
      .values({ tableId, botId, write, grantedBy: by })
      .onConflictDoUpdate({
        target: [schema.botTableShares.tableId, schema.botTableShares.botId],
        set: { write, grantedBy: by },
      });
    this.changed(table.botId);
    this.changed(botId);
    return { botId, write };
  }

  async unshare(tableId: string, botId: string): Promise<void> {
    const table = await this.get(tableId);
    await this.ctx.db
      .delete(schema.botTableShares)
      .where(and(eq(schema.botTableShares.tableId, tableId), eq(schema.botTableShares.botId, botId)));
    this.changed(table.botId);
    this.changed(botId);
  }

  /** Other bots' tables this bot was let into, each with its owner's name and whether it may write. */
  async sharedWith(botId: string): Promise<(BotTable & { owner: string; write: boolean })[]> {
    const rows = await this.ctx.db
      .select({ table: schema.botTables, owner: schema.bots.name, write: schema.botTableShares.write })
      .from(schema.botTableShares)
      .innerJoin(schema.botTables, eq(schema.botTables.id, schema.botTableShares.tableId))
      .innerJoin(schema.bots, eq(schema.bots.id, schema.botTables.botId))
      .where(eq(schema.botTableShares.botId, botId))
      .orderBy(asc(schema.botTableShares.createdAt));
    const out = [];
    for (const r of rows)
      out.push({ ...this.toTable(r.table, await this.rowCount(r.table.id)), owner: r.owner, write: r.write });
    return out;
  }

  /**
   * The bot's table of this name, ignoring case, with the names of all its tables for when there
   * is none. Only the table found has its rows counted.
   */
  async find(botId: string, name: string): Promise<{ found: BotTable | undefined; names: string[] }> {
    const key = name.trim().toLocaleLowerCase('tr');
    const rows = await this.ctx.db
      .select()
      .from(schema.botTables)
      .where(eq(schema.botTables.botId, botId))
      .orderBy(asc(schema.botTables.createdAt));
    const row = rows.find((r) => r.name.toLocaleLowerCase('tr') === key);
    return {
      found: row ? this.toTable(row, await this.rowCount(row.id)) : undefined,
      names: rows.map((r) => r.name),
    };
  }

  /**
   * Makes the table, or adds the columns it does not have yet to one of that name. Columns are
   * never taken away or retyped here, so rows already written keep their meaning.
   */
  async define(
    botId: string,
    name: string,
    columns: TableColumn[],
  ): Promise<{ table: BotTable; added: string[] }> {
    const unique: TableColumn[] = [];
    for (const c of columns)
      if (!findColumn(unique, c.name))
        unique.push(
          c.type === 'link'
            ? { name: c.name.trim(), type: c.type, table: c.table }
            : { name: c.name.trim(), type: c.type },
        );
    const { found: existing, names } = await this.find(botId, name);
    // Only the columns the table lacks are set up; those it has stay as they are, even when the
    // table a relation of theirs points at has gone since.
    const adding = existing ? unique.filter((c) => !findColumn(existing.columns, c.name)) : unique;
    // A link points at one of the bot's tables by its name as written there, or at the table itself.
    for (const c of adding) {
      if (c.type !== 'link') continue;
      const want = (c.table ?? '').trim().toLocaleLowerCase('tr');
      const target =
        want === name.trim().toLocaleLowerCase('tr')
          ? (existing?.name ?? name.trim())
          : names.find((n) => n.toLocaleLowerCase('tr') === want);
      if (!target)
        throw new HttpError(400, 'error.tableLinkTarget', {
          column: c.name,
          table: c.table ?? '',
          tables: names.join(', ') || '—',
        });
      c.table = target;
    }
    if (existing) {
      const added = adding;
      if (!added.length) return { table: existing, added: [] };
      const next = [...existing.columns, ...added];
      if (next.length > MAX_COLUMNS) throw new HttpError(400, 'error.tableColumns');
      await this.ctx.db
        .update(schema.botTables)
        .set({ columns: next, updatedAt: new Date() })
        .where(eq(schema.botTables.id, existing.id));
      this.changed(botId);
      return { table: { ...existing, columns: next }, added: added.map((c) => c.name) };
    }
    if (!unique.length) throw new HttpError(400, 'error.tableNoColumns');
    if (unique.length > MAX_COLUMNS) throw new HttpError(400, 'error.tableColumns');
    if (names.length >= MAX_TABLES) throw new HttpError(400, 'error.tableCount');
    try {
      const [row] = await this.ctx.db
        .insert(schema.botTables)
        .values({ id: newId(), botId, name: name.trim(), columns: unique })
        .returning();
      this.changed(botId);
      return { table: this.toTable(row!, 0), added: unique.map((c) => c.name) };
    } catch (err) {
      if (isUniqueViolation(err)) throw new HttpError(409, 'error.tableExists');
      throw err;
    }
  }

  /**
   * Lays the table out another way. The group column must be one the table has, and a board needs
   * one for its lanes.
   */
  async setView(tableId: string, view: TableView): Promise<BotTable> {
    const table = await this.get(tableId);
    const group = view.group ? findColumn(table.columns, view.group) : undefined;
    if (view.group && !group)
      throw new HttpError(400, 'error.tableNoColumn', {
        column: view.group,
        columns: table.columns.map((c) => c.name).join(', '),
      });
    if (view.kind === 'board' && !group) throw new HttpError(400, 'error.tableBoardGroup');
    const next: TableView = { kind: view.kind, group: group?.name ?? null };
    await this.ctx.db.update(schema.botTables).set({ view: next }).where(eq(schema.botTables.id, tableId));
    this.changed(table.botId);
    return { ...table, view: next };
  }

  /** Every row, oldest first. */
  async rows(tableId: string): Promise<TableRow[]> {
    const rows = await this.ctx.db
      .select()
      .from(schema.botTableRows)
      .where(eq(schema.botTableRows.tableId, tableId))
      .orderBy(asc(schema.botTableRows.createdAt), asc(schema.botTableRows.id));
    return rows.map(toRow);
  }

  /**
   * Rows that match: `where` as cells equal to values written as they would be into the column
   * ("evet", "1.250,5"), `search` as text in any cell (`yes`/`no` the words a yes or no reads as),
   * sorted by a column with empty cells last, then a page of them and how many matched.
   */
  async query(
    table: BotTable,
    q: {
      where?: Record<string, string | number | boolean | null>;
      search?: string;
      sort?: string;
      desc?: boolean;
      offset?: number;
      limit?: number;
    },
    words: { yes: string; no: string } = { yes: 'true', no: 'false' },
  ): Promise<{ rows: TableRow[]; total: number }> {
    let rows = await this.rows(table.id);
    for (const [name, wanted] of Object.entries(q.where ?? {})) {
      const column = this.column(table, name);
      const fit = cellValue(column.type, wanted);
      const key = cellText(fit.ok ? fit.value : wanted).toLocaleLowerCase('tr');
      rows = rows.filter((r) => cellText(r.values[column.name]).toLocaleLowerCase('tr') === key);
    }
    const search = q.search?.trim().toLocaleLowerCase('tr');
    if (search) {
      // As stored or in words, so "evet" finds a yes as "true" does.
      rows = rows.filter((r) =>
        Object.values(r.values).some((v) =>
          [cellText(v), cellText(v, words.yes, words.no)].some((x) =>
            x.toLocaleLowerCase('tr').includes(search),
          ),
        ),
      );
    }
    if (q.sort) {
      const column = this.column(table, q.sort);
      const dir = q.desc ? -1 : 1;
      const collator = new Intl.Collator('tr', { numeric: true, sensitivity: 'base' });
      rows = [...rows].sort((a, b) => {
        const x = a.values[column.name];
        const y = b.values[column.name];
        const xe = x === null || x === undefined || x === '';
        const ye = y === null || y === undefined || y === '';
        if (xe || ye) return xe === ye ? 0 : xe ? 1 : -1;
        if (typeof x === 'number' && typeof y === 'number') return (x - y) * dir;
        if (typeof x === 'boolean' && typeof y === 'boolean') return (Number(x) - Number(y)) * dir;
        return collator.compare(String(x), String(y)) * dir;
      });
    }
    const offset = q.offset ?? 0;
    const page = q.limit === undefined ? rows.slice(offset) : rows.slice(offset, offset + q.limit);
    return { rows: page, total: rows.length };
  }

  private column(table: BotTable, name: string): TableColumn {
    const column = findColumn(table.columns, name);
    if (!column)
      throw new HttpError(400, 'error.tableNoColumn', {
        column: name,
        columns: table.columns.map((c) => c.name).join(', '),
      });
    return column;
  }

  /** The table a link column points at; null once that table is gone. */
  private async linked(table: BotTable, column: TableColumn): Promise<BotTable | null> {
    if (column.type !== 'link' || !column.table) return null;
    if (column.table === table.name) return table;
    return (await this.find(table.botId, column.table)).found ?? null;
  }

  /**
   * What the rows these rows point at are called, by link column and row id, for showing a link
   * as a name. A row no longer there is left out.
   */
  async linkTitles(
    table: BotTable,
    rows: readonly TableRow[],
  ): Promise<Record<string, Record<string, string>>> {
    const out: Record<string, Record<string, string>> = {};
    for (const column of table.columns) {
      if (column.type !== 'link') continue;
      const ids = new Set(
        rows.map((r) => r.values[column.name]).filter((v): v is string => typeof v === 'string'),
      );
      if (!ids.size) continue;
      const target = await this.linked(table, column);
      if (!target) continue;
      const titles: Record<string, string> = {};
      for (const r of await this.rows(target.id))
        if (ids.has(r.id)) titles[r.id] = rowTitle(target.columns, r);
      out[column.name] = titles;
    }
    return out;
  }

  /** A link to a row that is not in its table stops the write, as a value that does not fit does. */
  private async checkLinks(table: BotTable, values: Record<string, CellValue>) {
    for (const column of table.columns) {
      const id = values[column.name];
      if (column.type !== 'link' || typeof id !== 'string') continue;
      const target = await this.linked(table, column);
      if (!target || !(await this.rowById(target.id, id)))
        throw new HttpError(400, 'table.badLink', { column: column.name });
    }
  }

  /**
   * Values checked against the table's columns: names matched ignoring case, each value made to
   * fit its type. An unknown column or a value that does not fit stops the whole write.
   */
  private check(table: BotTable, values: RowValues): Record<string, CellValue> {
    const out: Record<string, CellValue> = {};
    for (const [name, raw] of Object.entries(values)) {
      const column = findColumn(table.columns, name);
      if (!column)
        throw new HttpError(400, 'error.tableNoColumn', {
          column: name,
          columns: table.columns.map((c) => c.name).join(', '),
        });
      const v = cellValue(column.type, raw);
      if (!v.ok)
        throw new HttpError(400, v.problem, {
          column: column.name,
          max: column.type === 'longtext' ? MAX_LONG : MAX_CELL,
        });
      out[column.name] = v.value;
    }
    return out;
  }

  /** `by`: the person adding the rows in the app; null for a bot. */
  async addRows(tableId: string, list: RowValues[], by: string | null = null): Promise<TableRow[]> {
    const table = await this.get(tableId);
    if (table.rowCount + list.length > MAX_ROWS) throw new HttpError(400, 'error.tableRows');
    const checked = list.map((v) => this.check(table, v));
    if (!checked.length) return [];
    for (const values of checked) await this.checkLinks(table, values);
    // Rows written together keep their order: each a moment after the one before.
    const now = Date.now();
    const rows = await this.ctx.db
      .insert(schema.botTableRows)
      .values(
        checked.map((values, i) => ({
          id: newId(),
          tableId,
          values,
          writtenBy: by,
          createdAt: new Date(now + i),
        })),
      )
      .returning();
    await this.touch(table);
    return rows.map(toRow);
  }

  /**
   * Changes the given cells of a row; the others stay as they were. `by`: the person changing it in
   * the app; null for a bot. The row stays one person's own only while nobody else writes in it.
   */
  async updateRow(
    tableId: string,
    rowId: string,
    values: RowValues,
    by: string | null = null,
  ): Promise<TableRow> {
    const table = await this.get(tableId);
    const [current] = await this.ctx.db
      .select()
      .from(schema.botTableRows)
      .where(and(eq(schema.botTableRows.id, rowId), eq(schema.botTableRows.tableId, tableId)))
      .limit(1);
    if (!current) throw notFound('tableRow');
    const changed = this.check(table, values);
    await this.checkLinks(table, changed);
    const [row] = await this.ctx.db
      .update(schema.botTableRows)
      .set({
        values: { ...current.values, ...changed },
        writtenBy: by !== null && current.writtenBy === by ? by : null,
        updatedAt: new Date(),
      })
      .where(eq(schema.botTableRows.id, rowId))
      .returning();
    await this.touch(table);
    return toRow(row!);
  }

  /** Who alone wrote each of these rows in the app, by row id; rows anyone else wrote in are left out. */
  async writers(rowIds: string[]): Promise<Map<string, string>> {
    if (!rowIds.length) return new Map();
    const rows = await this.ctx.db
      .select({ id: schema.botTableRows.id, by: schema.botTableRows.writtenBy })
      .from(schema.botTableRows)
      .where(inArray(schema.botTableRows.id, rowIds));
    return new Map(rows.flatMap((r) => (r.by ? [[r.id, r.by] as const] : [])));
  }

  /** One row, or null when there is none. */
  async rowById(tableId: string, rowId: string): Promise<TableRow | null> {
    const [row] = await this.ctx.db
      .select()
      .from(schema.botTableRows)
      .where(and(eq(schema.botTableRows.id, rowId), eq(schema.botTableRows.tableId, tableId)))
      .limit(1);
    return row ? toRow(row) : null;
  }

  /**
   * A row's cells set back exactly as they were, with the time they were last changed; for taking
   * a turn back, which must leave the row looking as it did before that turn.
   */
  async putRowBack(tableId: string, rowId: string, values: Record<string, CellValue>, updatedAt: string) {
    const table = await this.get(tableId);
    await this.ctx.db
      .update(schema.botTableRows)
      .set({ values, writtenBy: null, updatedAt: new Date(updatedAt) })
      .where(and(eq(schema.botTableRows.id, rowId), eq(schema.botTableRows.tableId, tableId)));
    await this.touch(table);
  }

  /** A deleted row written again under its own id and dates. */
  async reinsertRow(
    tableId: string,
    row: { id: string; values: Record<string, CellValue>; createdAt: string; updatedAt: string },
  ) {
    const table = await this.get(tableId);
    if (table.rowCount >= MAX_ROWS) throw new HttpError(400, 'error.tableRows');
    await this.ctx.db.insert(schema.botTableRows).values({
      id: row.id,
      tableId,
      values: row.values,
      createdAt: new Date(row.createdAt),
      updatedAt: new Date(row.updatedAt),
    });
    await this.touch(table);
  }

  async deleteRows(tableId: string, ids: string[]): Promise<number> {
    const table = await this.get(tableId);
    if (!ids.length) return 0;
    const gone = await this.ctx.db
      .delete(schema.botTableRows)
      .where(and(eq(schema.botTableRows.tableId, tableId), inArray(schema.botTableRows.id, ids)))
      .returning({ id: schema.botTableRows.id });
    await this.touch(table);
    return gone.length;
  }

  /**
   * The table as a CSV file: a header of column names, then one line per row. Numbers stay plain
   * so a spreadsheet reads them as numbers; the byte-order mark makes it read Turkish letters.
   */
  async csv(tableId: string, yes: string, no: string): Promise<{ name: string; text: string }> {
    const table = await this.get(tableId);
    const lines = [table.columns.map((c) => csvCell(c.name)).join(',')];
    for (const r of await this.rows(tableId)) {
      lines.push(
        table.columns
          .map((c) => {
            const v = r.values[c.name];
            return typeof v === 'number' ? String(v) : csvCell(cellText(v, yes, no));
          })
          .join(','),
      );
    }
    return { name: table.name, text: `\uFEFF${lines.join('\r\n')}\r\n` };
  }

  async remove(tableId: string) {
    const table = await this.get(tableId);
    await this.ctx.db.delete(schema.botTables).where(eq(schema.botTables.id, tableId));
    this.changed(table.botId);
  }

  private async touch(table: BotTable) {
    await this.ctx.db
      .update(schema.botTables)
      .set({ updatedAt: new Date() })
      .where(eq(schema.botTables.id, table.id));
    this.changed(table.botId);
  }
}
