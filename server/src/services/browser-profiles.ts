import { asc, eq } from 'drizzle-orm';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { BrowserProfile, BrowserProfileView, Bot } from '@leafbot/shared';
import type { Ctx } from '../context';
import { schema } from '../db';
import { HttpError, isUniqueViolation, newId, notFound } from '../util';
import { toBot } from './mappers';

/** The most profiles one person keeps: each is a browser's worth of storage. */
export const PROFILE_LIMIT = 20;
/** The longest profile name; it is only a label, never a path. */
export const PROFILE_NAME_MAX = 40;
/** Hues a profile is marked with, from the bot avatar palette. */
const HUES = [14, 38, 120, 168, 202, 236, 262, 292, 318, 348];

/** The start of a profile's folder name, next to the folders of bots in none. */
export const PROFILE_DIR_PREFIX = 'profile-';

/**
 * Where a bot's browser keeps its storage. A bot in a profile uses the profile's own folder, so the
 * two bots on it share sign-ins and site data; a bot in none keeps the folder it always had, named
 * by its id, so its sign-ins stay and removing the bot still finds it. The name is never part of the
 * path: renaming keeps the data, and two profiles named alike cannot collide.
 */
export function browserProfileDir(dataDir: string, botId: string, profileId: string | null): string {
  return join(dataDir, 'browsers', profileId ? `${PROFILE_DIR_PREFIX}${profileId}` : botId);
}

type Row = typeof schema.browserProfiles.$inferSelect;

/**
 * The browsers a person keeps apart for their bots. Each profile is a separate browser storage:
 * one client's sign-ins, one team's, one account's. A bot in no profile has its own, so a profile
 * is made when two bots are to share sign-ins, or one bot is to work for two accounts of one site
 * without them mixing.
 *
 * A profile holds sign-ins, so it never crosses accounts: it belongs to the bot's owner and only
 * they change it. Changing what a bot uses, clearing a profile and deleting one all close the
 * browsers of the bots on it, so a page never keeps cookies of a storage it no longer belongs to.
 */
export class BrowserProfileService {
  constructor(
    private ctx: Ctx,
    private clock: () => Date = () => new Date(),
  ) {}

  private async bot(botId: string): Promise<Bot> {
    const [row] = await this.ctx.db.select().from(schema.bots).where(eq(schema.bots.id, botId));
    if (!row) throw notFound('bot');
    return toBot(row);
  }

  private async owned(profileId: string, userId: string): Promise<Row> {
    const [row] = await this.ctx.db
      .select()
      .from(schema.browserProfiles)
      .where(eq(schema.browserProfiles.id, profileId));
    if (!row || row.userId !== userId) throw notFound('bot');
    return row;
  }

  private async botsOn(profileId: string) {
    return this.ctx.db
      .select({ id: schema.bots.id })
      .from(schema.bots)
      .where(eq(schema.bots.browserProfileId, profileId));
  }

  /** The person's profiles, each with the bots that use it. */
  async list(userId: string): Promise<BrowserProfileView[]> {
    const rows = await this.ctx.db
      .select()
      .from(schema.browserProfiles)
      .where(eq(schema.browserProfiles.userId, userId))
      .orderBy(asc(schema.browserProfiles.name));
    const views: BrowserProfileView[] = [];
    for (const row of rows) {
      const bots = await this.botsOn(row.id);
      views.push({ ...this.view(row), bots: bots.map((b) => b.id) });
    }
    return views;
  }

  private view(row: Row): BrowserProfile {
    return { id: row.id, name: row.name, hue: row.hue };
  }

  /** A new, empty profile: no sign-ins, so the person signs in once in it. */
  async create(userId: string, name: string): Promise<BrowserProfile> {
    const trimmed = name.trim().slice(0, PROFILE_NAME_MAX);
    if (!trimmed) throw new HttpError(400, 'error.browserProfileName');
    const have = await this.ctx.db
      .select()
      .from(schema.browserProfiles)
      .where(eq(schema.browserProfiles.userId, userId));
    if (have.length >= PROFILE_LIMIT) throw new HttpError(400, 'error.browserProfileLimit');
    if (have.some((r) => r.name.toLocaleLowerCase('tr') === trimmed.toLocaleLowerCase('tr')))
      throw new HttpError(400, 'error.browserProfileNameTaken');
    const hue = HUES.find((h) => !have.some((r) => r.hue === h)) ?? HUES[have.length % HUES.length]!;
    try {
      const [row] = await this.ctx.db
        .insert(schema.browserProfiles)
        .values({ id: newId(), userId, name: trimmed, hue, createdAt: this.clock(), updatedAt: this.clock() })
        .returning();
      return this.view(row!);
    } catch (err) {
      if (isUniqueViolation(err)) throw new HttpError(400, 'error.browserProfileNameTaken');
      throw err;
    }
  }

  async rename(userId: string, profileId: string, name: string): Promise<BrowserProfile> {
    await this.owned(profileId, userId);
    const trimmed = name.trim().slice(0, PROFILE_NAME_MAX);
    if (!trimmed) throw new HttpError(400, 'error.browserProfileName');
    const siblings = await this.ctx.db
      .select()
      .from(schema.browserProfiles)
      .where(eq(schema.browserProfiles.userId, userId));
    if (
      siblings.some(
        (r) => r.id !== profileId && r.name.toLocaleLowerCase('tr') === trimmed.toLocaleLowerCase('tr'),
      )
    )
      throw new HttpError(400, 'error.browserProfileNameTaken');
    const [row] = await this.ctx.db
      .update(schema.browserProfiles)
      .set({ name: trimmed, updatedAt: this.clock() })
      .where(eq(schema.browserProfiles.id, profileId))
      .returning();
    return this.view(row!);
  }

  /**
   * Closes every browser on the profile, puts the bots on their own again, and deletes the
   * profile's storage: sign-ins of a profile that is gone must not stay on disk.
   */
  async remove(userId: string, profileId: string): Promise<void> {
    await this.owned(profileId, userId);
    for (const bot of await this.botsOn(profileId)) {
      await this.ctx.db
        .update(schema.bots)
        .set({ browserProfileId: null, updatedAt: this.clock() })
        .where(eq(schema.bots.id, bot.id));
      await this.ctx.browser.close(bot.id).catch(() => undefined);
    }
    await this.ctx.db.delete(schema.browserProfiles).where(eq(schema.browserProfiles.id, profileId));
    await rm(browserProfileDir(this.ctx.config.dataDir, '', profileId), { recursive: true, force: true });
  }

  /**
   * Empties the storage of the profile: its sign-ins and site data. Every browser on it is closed
   * first, and the files go, so nothing of the old storage can come back with a page.
   */
  async clear(userId: string, profileId: string): Promise<void> {
    await this.owned(profileId, userId);
    for (const bot of await this.botsOn(profileId))
      await this.ctx.browser.close(bot.id).catch(() => undefined);
    await rm(browserProfileDir(this.ctx.config.dataDir, '', profileId), { recursive: true, force: true });
  }

  /** What a bot runs in: null for a profile of its own. */
  async assign(botId: string, profileId: string | null): Promise<Bot> {
    const bot = await this.bot(botId);
    if (profileId !== null && bot.browserProfileId !== profileId)
      await this.owned(profileId, bot.ownerUserId ?? '');
    if (bot.browserProfileId === profileId) return bot;
    const [saved] = await this.ctx.db
      .update(schema.bots)
      .set({ browserProfileId: profileId, updatedAt: this.clock() })
      .where(eq(schema.bots.id, botId))
      .returning();
    // The open browser belongs to the storage of the profile before; it starts again in the new one.
    await this.ctx.browser.close(botId).catch(() => undefined);
    return toBot(saved!);
  }
}
