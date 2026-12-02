import { createHash } from 'node:crypto';
import { readdirSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Ctx } from '../context';
import { schema } from '../db';
import { chunkText, htmlText } from '../library-chunks';
import { hiddenFromLibrary, READABLE } from '../library';
import { foldText, newId } from '../util';
import type { AiEndpointService, AiService } from './ai-endpoints';
import { keyOf, MIN_SCORE, similarity, type EmbeddingService } from './embeddings';

/** A file larger than this is not read: it would load the machine for one search. */
export const MAX_FILE_BYTES = 5 * 1024 * 1024;
/** Files one folder keeps in the index, newest first; the library itself lists no more than this at a time. */
const MAX_FILES = 1000;
/** Passages one folder keeps in the index. */
const MAX_FOLDER_CHUNKS = 5000;
const MAX_DEPTH = 6;
/** Passages sent to the embedding service in one request, as for notes. */
const BATCH = 16;
/** What a search brings up to date first: a few changed files and a few passages, so it stays quick. */
const SEARCH_FILES_MEANING = 5;
const SEARCH_FILES_WORDS = 40;
const SEARCH_EMBED = 32;
/** What one background pass does, so a large library is taken in over some passes. */
const PASS_FILES = 20;
const PASS_EMBED = 160;
/** A passage whose words match a search this well counts as a hit even before it has an embedding. */
const WORD_HIT = 0.6;
const WORD_BONUS = 0.3;

export interface LibraryHit {
  path: string;
  /** 1-based, among the passages of the file. */
  part: number;
  parts: number;
  text: string;
  score: number;
}

/**
 * `meaning`: ranked by the embedding service; `words`: the service is off; `unreachable`: it is set
 * but did not answer, so the words decided.
 */
export type LibrarySearchMode = 'meaning' | 'words' | 'unreachable';

export interface LibrarySearchResult {
  mode: LibrarySearchMode;
  hits: LibraryHit[];
  /** Changed files not read yet; a search that left some out says so. */
  pending: number;
}

interface Row {
  id: string;
  path: string;
  position: number;
  text: string;
  embedding: number[] | null;
  embeddingKey: string | null;
}

/** The words of a query, the ones a passage can be matched on. */
function wordsOf(query: string): string[] {
  return [...new Set(foldText(query).match(/[\p{L}\p{N}]{2,}/gu) ?? [])];
}

/** How many of the query's words the passage holds, from 0 to 1. */
function wordScore(words: string[], text: string): number {
  if (!words.length) return 0;
  const folded = foldText(text);
  return words.filter((w) => folded.includes(w)).length / words.length;
}

/**
 * Search by meaning over the files in a bot's folders, as `EmbeddingService` does for notes. Files
 * are cut into passages that are kept in the database and embedded in the background, a little at a
 * time; a search first brings a few changed files up to date and then ranks the passages. Without
 * an embedding service, or when it cannot be reached, the same passages are matched by words.
 *
 * Only files the person can see in the library are read: readable text of up to 5 MB. PDFs and
 * office documents are not read, as the server has no way to take their text out.
 */
export class LibrarySearchService {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  /** Files that gave no passages (binary, too large), by signature, so a pass does not read them again. */
  private skipped = new Map<string, string>();

  constructor(
    private ctx: Ctx,
    private ai: AiEndpointService,
    private embeddings: EmbeddingService,
  ) {
    ai.onChange((kind) => {
      if (kind === 'embeddings') this.soon();
    });
  }

  private get root() {
    return resolve(this.ctx.config.dataDir, 'workspaces');
  }

  /**
   * The folders every conversation of a bot shares: its files and its group's. A conversation's own
   * folder is another person's in another conversation, so it is searched only from there.
   */
  folders(bot: { id: string; groupId: string | null }): string[] {
    return [`bots/${bot.id}/files`, ...(bot.groupId ? [`groups/${bot.groupId}/files`] : [])];
  }

  /** The folder of one conversation of a bot, read by that conversation's search alone. */
  private threadFolder(botId: string, threadId: string): string {
    return `bots/${botId}/threads/${threadId}`;
  }

  /** The files of a folder as the library lists them, newest first. */
  private disk(folder: string): Map<string, { full: string; mtime: number; size: number }> {
    const found: { path: string; full: string; mtime: number; size: number }[] = [];
    const walk = (dir: string, depth: number) => {
      if (depth > MAX_DEPTH || found.length >= MAX_FILES * 2) return;
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (e.name.startsWith('.') || e.isSymbolicLink()) continue;
        const full = join(dir, e.name);
        const path = relative(this.root, full);
        if (e.isDirectory()) {
          if (!hiddenFromLibrary(path, { dir: true, size: 0 })) walk(full, depth + 1);
        } else if (e.isFile() && READABLE.test(e.name)) {
          let st;
          try {
            st = statSync(full);
          } catch {
            continue;
          }
          if (st.size > 0 && !hiddenFromLibrary(path, { dir: false, size: st.size })) {
            found.push({ path, full, mtime: st.mtimeMs, size: st.size });
          }
        }
      }
    };
    walk(join(this.root, folder), 0);
    found.sort((a, b) => b.mtime - a.mtime);
    return new Map(found.slice(0, MAX_FILES).map((f) => [f.path, f]));
  }

  /**
   * Brings the passages of a folder in line with its files: cuts up new and changed files (at most
   * `maxFiles` of them, the newest first) and drops what files that are gone left behind. Says how
   * many files it read and how many changed files are still to be read.
   */
  async refresh(folder: string, maxFiles: number): Promise<{ read: number; left: number }> {
    const disk = this.disk(folder);
    const rows = await this.ctx.db
      .select({
        path: schema.libraryChunks.path,
        mtime: schema.libraryChunks.fileMtime,
        size: schema.libraryChunks.fileSize,
        hash: schema.libraryChunks.fileHash,
      })
      .from(schema.libraryChunks)
      .where(eq(schema.libraryChunks.folder, folder));
    const known = new Map<string, { mtime: number; size: number; hash: string; chunks: number }>();
    for (const r of rows) {
      const k = known.get(r.path);
      if (k) k.chunks++;
      else known.set(r.path, { mtime: r.mtime, size: r.size, hash: r.hash, chunks: 1 });
    }
    const gone = [...known.keys()].filter((p) => !disk.has(p));
    if (gone.length) {
      await this.ctx.db
        .delete(schema.libraryChunks)
        .where(and(eq(schema.libraryChunks.folder, folder), inArray(schema.libraryChunks.path, gone)));
    }
    let total = rows.length - gone.reduce((n, p) => n + known.get(p)!.chunks, 0);
    const changed = [...disk.entries()].filter(([path, f]) => {
      const k = known.get(path);
      if (k) return k.mtime !== f.mtime || k.size !== f.size;
      return this.skipped.get(`${folder}\n${path}`) !== `${f.mtime}:${f.size}`;
    });
    for (const [path, f] of changed.slice(0, maxFiles)) {
      const k = known.get(path);
      const sig = `${f.mtime}:${f.size}`;
      let text: string | null = null;
      if (f.size <= MAX_FILE_BYTES) {
        try {
          const raw = (await readFile(f.full)).toString('utf8');
          if (!raw.includes('\0')) text = /\.html?$/i.test(path) ? htmlText(raw) : raw;
        } catch {
          // Gone or unreadable since it was listed: the next pass looks again.
        }
      }
      const hash = text === null ? '' : createHash('sha256').update(text).digest('hex');
      if (k && hash && k.hash === hash) {
        // Only touched: its passages and their embeddings stay.
        await this.ctx.db
          .update(schema.libraryChunks)
          .set({ fileMtime: f.mtime, fileSize: f.size })
          .where(and(eq(schema.libraryChunks.folder, folder), eq(schema.libraryChunks.path, path)));
        continue;
      }
      if (k) {
        await this.ctx.db
          .delete(schema.libraryChunks)
          .where(and(eq(schema.libraryChunks.folder, folder), eq(schema.libraryChunks.path, path)));
        total -= k.chunks;
      }
      const chunks = text === null ? [] : chunkText(text);
      if (!chunks.length || total + chunks.length > MAX_FOLDER_CHUNKS) {
        this.skipped.set(`${folder}\n${path}`, sig);
        continue;
      }
      this.skipped.delete(`${folder}\n${path}`);
      total += chunks.length;
      await this.ctx.db.insert(schema.libraryChunks).values(
        chunks.map((c, position) => ({
          id: newId(),
          folder,
          path,
          position,
          text: c,
          fileMtime: f.mtime,
          fileSize: f.size,
          fileHash: hash,
        })),
      );
    }
    const read = Math.min(changed.length, maxFiles);
    return { read, left: changed.length - read };
  }

  private async rows(folders: string[]): Promise<Row[]> {
    return this.ctx.db
      .select({
        id: schema.libraryChunks.id,
        path: schema.libraryChunks.path,
        position: schema.libraryChunks.position,
        text: schema.libraryChunks.text,
        embedding: schema.libraryChunks.embedding,
        embeddingKey: schema.libraryChunks.embeddingKey,
      })
      .from(schema.libraryChunks)
      .where(inArray(schema.libraryChunks.folder, folders))
      .orderBy(schema.libraryChunks.path, schema.libraryChunks.position);
  }

  /** Embeds up to `max` of these passages that have no embedding of the current model; updates the rows in place. */
  private async embedStale(rows: Row[], s: AiService, max: number): Promise<number> {
    const stale = rows.filter((r) => r.embeddingKey !== keyOf(s.model, r.text)).slice(0, max);
    for (let i = 0; i < stale.length; i += BATCH) {
      const part = stale.slice(i, i + BATCH);
      const vectors = await this.embeddings.embed(
        part.map((r) => r.text),
        s,
      );
      for (const [j, r] of part.entries()) {
        r.embedding = vectors[j]!;
        r.embeddingKey = keyOf(s.model, r.text);
        await this.ctx.db
          .update(schema.libraryChunks)
          .set({ embedding: r.embedding, embeddingKey: r.embeddingKey })
          .where(eq(schema.libraryChunks.id, r.id));
      }
    }
    return stale.length;
  }

  /**
   * The passages that best answer `query` in the bot's files, its group's, and the folder of the
   * conversation that asks (`threadId`), never another conversation's: that one may be another
   * person's, which the asking conversation cannot open either.
   */
  async search(
    bot: { id: string; groupId: string | null },
    query: string,
    limit = 8,
    threadId?: string,
  ): Promise<LibrarySearchResult> {
    const folders = [...this.folders(bot), ...(threadId ? [this.threadFolder(bot.id, threadId)] : [])];
    const s = await this.ai.get('embeddings');
    let pending = 0;
    for (const f of folders)
      pending += (await this.refresh(f, s ? SEARCH_FILES_MEANING : SEARCH_FILES_WORDS)).left;
    const rows = await this.rows(folders);
    const counts = new Map<string, number>();
    for (const r of rows) counts.set(r.path, (counts.get(r.path) ?? 0) + 1);
    const words = wordsOf(query);

    let mode: LibrarySearchMode = s ? 'unreachable' : 'words';
    let sims: Map<string, number> | null = null;
    if (s) {
      try {
        await this.embedStale(rows, s, SEARCH_EMBED);
        const [q] = await this.embeddings.embed([query], s);
        sims = new Map();
        for (const r of rows) {
          if (r.embedding && r.embeddingKey === keyOf(s.model, r.text))
            sims.set(r.id, similarity(q!, r.embedding));
        }
        mode = 'meaning';
        this.soon();
      } catch (err) {
        console.warn(`Search of the library by meaning failed, searching by words: ${String(err)}`);
      }
    }

    const scored = rows
      .map((r) => {
        const w = wordScore(words, r.text);
        const sim = sims?.get(r.id) ?? 0;
        const hit = sims ? sim >= MIN_SCORE || w >= WORD_HIT : w > 0;
        return { r, hit, score: sims ? sim + (w >= WORD_HIT ? w * WORD_BONUS : 0) : w };
      })
      .filter((h) => h.hit)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
    return {
      mode,
      pending,
      hits: scored.map(({ r, score }) => ({
        path: r.path,
        part: r.position + 1,
        parts: counts.get(r.path) ?? 1,
        text: r.text,
        score,
      })),
    };
  }

  /** How many passages are indexed with the current model, of all of them. */
  async status(): Promise<{ indexed: number; total: number; files: number }> {
    const s = await this.ai.get('embeddings');
    const rows = await this.ctx.db
      .select({ text: schema.libraryChunks.text, key: schema.libraryChunks.embeddingKey })
      .from(schema.libraryChunks);
    const [files] = await this.ctx.db
      .select({
        n: sql<number>`count(distinct (${schema.libraryChunks.folder}, ${schema.libraryChunks.path}))::int`,
      })
      .from(schema.libraryChunks);
    return {
      indexed: s ? rows.filter((r) => r.key === keyOf(s.model, r.text)).length : 0,
      total: rows.length,
      files: files?.n ?? 0,
    };
  }

  /** A pass a little later, after a burst of changes has settled. */
  soon(delayMs = 5_000) {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.pass().catch((err) => console.warn(`Indexing of the library failed: ${String(err)}`));
    }, delayMs);
    this.timer.unref();
  }

  stop() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /**
   * One gentle pass over every bot's folders: a few changed files are cut up and a few passages
   * embedded, then it stops; the next pass goes on. Does nothing while the embedding service is off.
   * One at a time.
   */
  pass(): Promise<void> {
    this.running ??= this.passNow().finally(() => (this.running = null));
    return this.running;
  }

  private async passNow(): Promise<void> {
    const s = await this.ai.get('embeddings');
    if (!s) return;
    const bots = await this.ctx.db
      .select({ id: schema.bots.id, groupId: schema.bots.groupId })
      .from(schema.bots);
    const folders = [...new Set(bots.flatMap((b) => this.folders(b)))];
    let files = PASS_FILES;
    let embed = PASS_EMBED;
    const live = new Set(folders);
    // Folders of bots and groups that are gone leave nothing behind.
    const kept = await this.ctx.db
      .selectDistinct({ folder: schema.libraryChunks.folder })
      .from(schema.libraryChunks);
    // A conversation's folder, indexed by its own searches, stays while its bot does.
    const botIds = new Set(bots.map((b) => b.id));
    const threadOf = (f: string) => /^bots\/([^/]+)\/threads\/[^/]+$/.exec(f)?.[1];
    const orphans = kept.map((k) => k.folder).filter((f) => !live.has(f) && !botIds.has(threadOf(f) ?? ''));
    if (orphans.length) {
      await this.ctx.db.delete(schema.libraryChunks).where(inArray(schema.libraryChunks.folder, orphans));
    }
    for (const folder of folders) {
      if (files <= 0 && embed <= 0) break;
      files -= (await this.refresh(folder, Math.max(files, 0))).read;
      if (embed > 0) embed -= await this.embedStale(await this.rows([folder]), s, embed);
    }
  }
}
