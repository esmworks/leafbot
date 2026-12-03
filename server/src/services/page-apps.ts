import { createHash, randomBytes } from 'node:crypto';
import { readdirSync, realpathSync, statSync } from 'node:fs';
import { cp, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import type { PageApp } from '@leafbot/shared';
import { and, asc, desc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import type { Ctx } from '../context';
import { schema } from '../db';
import { isPageFile } from '../page-kit';
import { findLinkedFile } from '../workspace';

type Row = typeof schema.pageApps.$inferSelect;

const toApp = (r: Row): PageApp => ({
  id: r.id,
  botId: r.botId,
  path: r.path,
  name: r.name,
  icon: r.icon,
  threadId: r.threadId,
  archivedAt: r.archivedAt?.toISOString() ?? null,
  createdAt: r.createdAt.toISOString(),
});

/**
 * An app's id. It goes into `leafbot://app/<id>` links and launcher files, so it keeps to letters,
 * digits, `-` and `_`.
 */
export const pageAppId = () => randomBytes(12).toString('base64url');

/** A page in a folder of its own comes with what lies beside it, up to this much. */
const FOLDER_FILES = 200;
const FOLDER_BYTES = 20 * 1024 * 1024;

const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const inside = (path: string, root: string) => path.startsWith(root + sep);

/** The page and the folder it comes with, when it is a folder's `index` and the folder is its own. */
function pageFolder(page: string): string | null {
  if (!/^index\.(html?|jsx|tsx)$/i.test(basename(page))) return null;
  const dir = dirname(page);
  // A bot's own files or a conversation's folder hold more than this page.
  if (basename(dir) === 'files' || basename(dirname(dir)) === 'threads') return null;
  let files = 0;
  let bytes = 0;
  const walk = (d: string): boolean => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name.startsWith('.')) continue;
      const p = join(d, e.name);
      if (e.isDirectory()) {
        if (!walk(p)) return false;
      } else if (e.isFile()) {
        files++;
        bytes += statSync(p).size;
        if (files > FOLDER_FILES || bytes > FOLDER_BYTES) return false;
      }
    }
    return true;
  };
  return walk(dir) ? dir : null;
}

/**
 * Pages people saved as apps. Each app is its person's own: a copy of the page in a folder of its
 * own, with the data it keeps, so it stays when the bot that made it is deleted and changes only
 * when the person or one of their bots changes it. Nobody sees, renames or removes another
 * person's. An app put in the archive leaves the Apps screen until it is brought back or deleted.
 */
export class PageAppService {
  constructor(private ctx: Ctx) {}

  private get workspaces() {
    return resolve(this.ctx.config.dataDir, 'workspaces');
  }

  /** The folder an app's copy lives in. */
  private folder(userId: string, id: string) {
    return join(this.workspaces, 'apps', userId, id);
  }

  /** A person's apps on the Apps screen, or those in their archive; newest first. */
  async list(userId: string, opts: { archived?: boolean } = {}): Promise<PageApp[]> {
    const rows = await this.ctx.db
      .select()
      .from(schema.pageApps)
      .where(
        and(
          eq(schema.pageApps.userId, userId),
          opts.archived ? isNotNull(schema.pageApps.archivedAt) : isNull(schema.pageApps.archivedAt),
        ),
      )
      .orderBy(desc(schema.pageApps.createdAt));
    return rows.map(toApp);
  }

  private async row(userId: string, id: string): Promise<Row | null> {
    const [row] = await this.ctx.db
      .select()
      .from(schema.pageApps)
      .where(and(eq(schema.pageApps.id, id), eq(schema.pageApps.userId, userId)))
      .limit(1);
    return row ?? null;
  }

  /** One of a person's apps, archived or not; null for another person's, or one that is not there. */
  async get(userId: string, id: string): Promise<PageApp | null> {
    const row = await this.row(userId, id);
    return row ? toApp(row) : null;
  }

  /**
   * The app's own page on disk, or null when it has none: one saved before apps had a copy and
   * not yet given one, or one whose copy is gone.
   */
  async page(userId: string, id: string): Promise<string | null> {
    const row = await this.row(userId, id);
    if (!row?.file) return null;
    const root = this.folder(userId, id);
    try {
      const full = realpathSync(join(this.workspaces, row.file));
      const home = realpathSync(root);
      return inside(full, home) && statSync(full).isFile() && isPageFile(full) ? full : null;
    } catch {
      return null;
    }
  }

  /** The app a person made of a page, if they saved it (also when it is in their archive). */
  async find(userId: string, botId: string, path: string): Promise<PageApp | null> {
    const [row] = await this.ctx.db
      .select()
      .from(schema.pageApps)
      .where(
        and(
          eq(schema.pageApps.userId, userId),
          eq(schema.pageApps.botId, botId),
          eq(schema.pageApps.path, path),
        ),
      )
      .limit(1);
    return row ? toApp(row) : null;
  }

  /** Copies a page into the app's folder, in place of what was there; the copy's file and hash. */
  private async take(userId: string, id: string, source: string): Promise<{ file: string; sha: string }> {
    const dir = this.folder(userId, id);
    const from = pageFolder(source);
    // Put together beside the folder, then moved in at once: an open app never reads half of it.
    const next = `${dir}.${randomBytes(6).toString('hex')}.tmp`;
    await mkdir(dirname(dir), { recursive: true, mode: 0o700 });
    try {
      if (from) await cp(from, next, { recursive: true, filter: (p) => !basename(p).startsWith('.') });
      else {
        await mkdir(next, { mode: 0o700 });
        await writeFile(join(next, basename(source)), await readFile(source), { mode: 0o600 });
      }
      await rm(dir, { recursive: true, force: true });
      await rename(next, dir);
    } catch (err) {
      await rm(next, { recursive: true, force: true });
      throw err;
    }
    const page = join(dir, basename(source));
    return { file: relative(this.workspaces, page), sha: sha(await readFile(page)) };
  }

  /**
   * Saves a page as one of the person's apps, as a copy of `source`, the page file on disk. The
   * same page saved again gives the same app, brought back from the archive if it was there.
   */
  async save(
    userId: string,
    page: { botId: string; path: string; name: string; icon?: string | null; threadId?: string | null },
    source: string,
  ): Promise<PageApp> {
    const existing = await this.find(userId, page.botId, page.path);
    if (existing) {
      if (existing.archivedAt) return (await this.restore(userId, existing.id))!;
      return existing;
    }
    const id = pageAppId();
    const copy = await this.take(userId, id, source);
    const [row] = await this.ctx.db
      .insert(schema.pageApps)
      .values({
        id,
        userId,
        botId: page.botId,
        path: page.path,
        name: page.name,
        icon: page.icon ?? null,
        threadId: page.threadId ?? null,
        file: copy.file,
        copySha: copy.sha,
      })
      .onConflictDoNothing()
      .returning();
    // Saved twice at once: the first one stands, and this copy goes.
    if (!row) {
      await rm(this.folder(userId, id), { recursive: true, force: true });
      return (await this.find(userId, page.botId, page.path))!;
    }
    await this.takeData(this.ctx.db, { id, userId, botId: page.botId, path: page.path });
    this.changed(userId);
    return toApp(row);
  }

  /**
   * Takes the page again into an app saved from it, as saving it again does after the bot changed
   * it. Not over a copy changed since it was taken (by `app_update`): that would undo the change.
   */
  async refresh(userId: string, id: string, source: string): Promise<'refreshed' | 'same' | 'edited'> {
    const row = await this.row(userId, id);
    if (!row) return 'same';
    const now = await this.page(userId, id);
    if (now && row.copySha && sha(await readFile(now)) !== row.copySha) return 'edited';
    const incoming = sha(await readFile(source));
    if (now && incoming === row.copySha) return 'same';
    const copy = await this.take(userId, id, source);
    await this.ctx.db
      .update(schema.pageApps)
      .set({ file: copy.file, copySha: copy.sha })
      .where(eq(schema.pageApps.id, id));
    this.changed(userId);
    return 'refreshed';
  }

  /** Writes a new version of an app's page (`app_update`), which saving the page again keeps. */
  async write(userId: string, id: string, data: Buffer): Promise<boolean> {
    const page = await this.page(userId, id);
    if (!page) return false;
    const temp = `${page}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      await writeFile(temp, data, { mode: 0o600 });
      await rename(temp, page);
    } catch (err) {
      await rm(temp, { force: true });
      throw err;
    }
    await this.ctx.db
      .update(schema.pageApps)
      .set({ copySha: sha(data) })
      .where(eq(schema.pageApps.id, id));
    return true;
  }

  async rename(userId: string, id: string, name: string): Promise<PageApp | null> {
    const [row] = await this.ctx.db
      .update(schema.pageApps)
      .set({ name })
      .where(and(eq(schema.pageApps.id, id), eq(schema.pageApps.userId, userId)))
      .returning();
    if (row) this.changed(userId);
    return row ? toApp(row) : null;
  }

  /** Gives an app the icon its bot drew, checked already (`appIcon`). */
  async setIcon(userId: string, id: string, icon: string): Promise<PageApp | null> {
    const [row] = await this.ctx.db
      .update(schema.pageApps)
      .set({ icon })
      .where(and(eq(schema.pageApps.id, id), eq(schema.pageApps.userId, userId)))
      .returning();
    if (row) this.changed(userId);
    return row ? toApp(row) : null;
  }

  /** Puts an app in the archive: off the Apps screen, with its page and data kept. */
  async archive(userId: string, id: string): Promise<PageApp | null> {
    return this.setArchived(userId, id, new Date());
  }

  /** Brings an app back from the archive. */
  async restore(userId: string, id: string): Promise<PageApp | null> {
    return this.setArchived(userId, id, null);
  }

  private async setArchived(userId: string, id: string, at: Date | null): Promise<PageApp | null> {
    const [row] = await this.ctx.db
      .update(schema.pageApps)
      .set({ archivedAt: at })
      .where(and(eq(schema.pageApps.id, id), eq(schema.pageApps.userId, userId)))
      .returning();
    if (row) this.changed(userId);
    return row ? toApp(row) : null;
  }

  /**
   * Deletes an app for good: its entry, its copy of the page and what it kept. The page in the
   * conversation it came from stays.
   */
  async remove(userId: string, id: string): Promise<boolean> {
    const rows = await this.ctx.db
      .delete(schema.pageApps)
      .where(and(eq(schema.pageApps.id, id), eq(schema.pageApps.userId, userId)))
      .returning({ id: schema.pageApps.id });
    if (!rows.length) return false;
    await rm(this.folder(userId, id), { recursive: true, force: true });
    this.changed(userId);
    return true;
  }

  /** What the person kept in the page so far, which the app starts with as its own. */
  private async takeData(
    tx: Pick<Ctx['db'], 'select' | 'insert'>,
    app: { id: string; userId: string; botId: string; path: string },
  ) {
    const kept = await tx
      .select()
      .from(schema.pageState)
      .where(
        and(
          eq(schema.pageState.userId, app.userId),
          eq(schema.pageState.botId, app.botId),
          eq(schema.pageState.path, app.path),
        ),
      );
    for (const k of kept) {
      await tx
        .insert(schema.pageAppState)
        .values({ appId: app.id, key: k.key, value: k.value, size: k.size, updatedAt: k.updatedAt })
        .onConflictDoNothing();
    }
  }

  /**
   * Gives each app saved before apps had a copy of their own one: the page as it is now, with the
   * data the person kept in it. Copies only; an app whose page cannot be read stays as it was and
   * is tried again next time.
   */
  async adopt(log: (line: string) => void = () => {}): Promise<number> {
    const rows = await this.ctx.db.select().from(schema.pageApps).where(isNull(schema.pageApps.file));
    let done = 0;
    for (const row of rows) {
      try {
        if (!row.botId) continue;
        const [bot] = await this.ctx.db
          .select({ id: schema.bots.id, groupId: schema.bots.groupId })
          .from(schema.bots)
          .where(eq(schema.bots.id, row.botId))
          .limit(1);
        if (!bot) continue;
        const found = findLinkedFile(this.workspaces, row.path, bot);
        const roots = [join(this.workspaces, 'bots', bot.id)];
        if (bot.groupId) roots.push(join(this.workspaces, 'groups', bot.groupId, 'files'));
        const source = found && realpathSync(found);
        const real = roots.flatMap((r) => {
          try {
            return [realpathSync(r)];
          } catch {
            return [];
          }
        });
        if (!source || !real.some((r) => inside(source, r)) || !isPageFile(source)) continue;
        const copy = await this.take(row.userId, row.id, source);
        await this.ctx.db.transaction(async (tx) => {
          await this.takeData(tx, { id: row.id, userId: row.userId, botId: bot.id, path: row.path });
          await tx
            .update(schema.pageApps)
            .set({ file: copy.file, copySha: copy.sha })
            .where(and(eq(schema.pageApps.id, row.id), isNull(schema.pageApps.file)));
        });
        done++;
      } catch (err) {
        log(`app ${row.id}: not given a copy of its own yet (${(err as Error).message})`);
      }
    }
    return done;
  }

  /**
   * The pages of a bot that keep data for a person (`useStored`, `state.set`), latest change
   * first, for the bot to read what the person did in them.
   */
  async storedPages(
    userId: string,
    botId: string,
  ): Promise<{ path: string; keys: number; bytes: number; updatedAt: Date }[]> {
    const updated = sql<Date>`max(${schema.pageState.updatedAt})`;
    const rows = await this.ctx.db
      .select({
        path: schema.pageState.path,
        keys: sql<number>`count(*)`,
        bytes: sql<number>`coalesce(sum(${schema.pageState.size}), 0)`,
        updatedAt: updated,
      })
      .from(schema.pageState)
      .where(and(eq(schema.pageState.userId, userId), eq(schema.pageState.botId, botId)))
      .groupBy(schema.pageState.path)
      .orderBy(desc(updated));
    return rows.map((r) => ({
      path: r.path,
      keys: Number(r.keys),
      bytes: Number(r.bytes),
      updatedAt: new Date(r.updatedAt),
    }));
  }

  /** What one page keeps for a person, key by key. */
  async stored(
    userId: string,
    botId: string,
    path: string,
  ): Promise<{ key: string; value: unknown; size: number; updatedAt: Date }[]> {
    return this.ctx.db
      .select({
        key: schema.pageState.key,
        value: schema.pageState.value,
        size: schema.pageState.size,
        updatedAt: schema.pageState.updatedAt,
      })
      .from(schema.pageState)
      .where(
        and(
          eq(schema.pageState.userId, userId),
          eq(schema.pageState.botId, botId),
          eq(schema.pageState.path, path),
        ),
      )
      .orderBy(asc(schema.pageState.key));
  }

  /** What an app keeps for its person, key by key. */
  async appStored(appId: string): Promise<{ key: string; value: unknown; size: number; updatedAt: Date }[]> {
    return this.ctx.db
      .select({
        key: schema.pageAppState.key,
        value: schema.pageAppState.value,
        size: schema.pageAppState.size,
        updatedAt: schema.pageAppState.updatedAt,
      })
      .from(schema.pageAppState)
      .where(eq(schema.pageAppState.appId, appId))
      .orderBy(asc(schema.pageAppState.key));
  }

  /**
   * Tells the person's open windows: a bot may save a page among their apps while they look at
   * the list, and they may save, rename or remove one on another device.
   */
  private changed(userId: string) {
    this.ctx.bus.refresh({ scope: 'pageApps', userId });
  }
}
