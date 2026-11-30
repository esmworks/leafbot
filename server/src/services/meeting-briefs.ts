import { and, desc, eq } from 'drizzle-orm';
import type { Ctx } from '../context';
import { schema } from '../db';
import { isAbout, ownOrg } from './memory';
import type { Services } from './index';

const domainOf = (email: string) => email.slice(email.lastIndexOf('@') + 1).toLowerCase();

/** How often the calendars are looked at. */
const LOOK_MS = 15 * 60_000;
/** A meeting is briefed once it starts within this long: the brief comes 45 to 60 minutes before. */
export const BRIEF_LEAD_MS = 60 * 60_000;
/** The person's latest messages looked through for the bot they work with. */
const RECENT = 20;

/**
 * Briefs before meetings. Every quarter of an hour Leaf Bot looks, without a model, at the
 * meetings starting within the hour on each person's own Google Calendar. A meeting with someone
 * the person's notes are about (a person by address, an organisation by domain) gets a brief: the
 * bot they last wrote to, among those the calendar is open to, tells them in their conversation
 * what its notes say about those guests and the projects they are tied to. A meeting with nobody
 * the notes know gets nothing, and no model is asked. Each meeting is briefed once.
 */
export class MeetingBriefService {
  private timer: ReturnType<typeof setInterval> | null = null;
  private looking: Promise<void> | null = null;

  constructor(
    private ctx: Ctx,
    private services: Services,
    private clock: () => Date = () => new Date(),
  ) {}

  start() {
    if (!this.ctx.config.routinesEnabled || this.timer) return;
    void this.look();
    this.timer = setInterval(() => void this.look(), LOOK_MS);
    this.timer.unref();
  }

  async stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.looking;
  }

  /** One look at every calendar; a look still running is waited for, not started again. */
  look(): Promise<void> {
    if (this.looking) return this.looking;
    this.looking = this.pass()
      .catch((err) => console.warn(`Meeting briefs failed: ${String(err)}`))
      .finally(() => (this.looking = null));
    return this.looking;
  }

  private async pass(): Promise<void> {
    const now = this.clock();
    const until = new Date(now.getTime() + BRIEF_LEAD_MS);
    for (const calendar of await this.services.connections.calendars()) {
      const botId = await this.botFor(calendar.userId, calendar.bots);
      if (!botId) continue;
      const meetings = await this.services.connections.meetingsOn(calendar.id, now, until);
      for (const meeting of meetings) {
        const guests = meeting.guests.filter((g) => !g.self && !g.declined).map((g) => g.email);
        // The person's own organisation is at every meeting with a colleague: that alone is no reason.
        const own = meeting.guests.filter((g) => g.self).map((g) => domainOf(g.email));
        const view = { botIds: [botId], userId: calendar.userId, common: true };
        const notes = (await this.services.memory.about(guests, view)).filter((n) => !ownOrg(n, own));
        if (!notes.length) continue;
        const known = guests.filter((email) => notes.some((n) => isAbout(n, email)));
        // A repeating meeting is briefed again only once a note about its guests changed.
        const changed = notes.reduce((at, n) => (n.updatedAt > at ? n.updatedAt : at), '');
        await this.services.followUps.brief({
          botId,
          userId: calendar.userId,
          key: meeting.series
            ? `${calendar.id}:${meeting.series}:${changed}`
            : `${calendar.id}:${meeting.id}`,
          title: meeting.title,
          start: meeting.start,
          guests: known,
          others: guests.length - known.length,
          own,
        });
      }
    }
  }

  /**
   * The bot that briefs the person: the one they last wrote to in their own conversation that
   * the calendar is open to (`bots` null: to all) and they may still use. Null when there is none.
   */
  private async botFor(userId: string, bots: string[] | null): Promise<string | null> {
    const recent = await this.ctx.db
      .select({ botId: schema.threads.botId })
      .from(schema.messages)
      .innerJoin(schema.threads, eq(schema.threads.id, schema.messages.threadId))
      .where(
        and(
          eq(schema.threads.userId, userId),
          eq(schema.threads.kind, 'user'),
          eq(schema.messages.role, 'user'),
        ),
      )
      .orderBy(desc(schema.messages.createdAt))
      .limit(RECENT);
    const viewer = await this.services.access.viewerOf(userId);
    const tried = new Set<string>();
    for (const { botId } of recent) {
      if (tried.has(botId)) continue;
      tried.add(botId);
      if (bots && !bots.includes(botId)) continue;
      const bot = await this.services.bots.get(botId).catch(() => null);
      if (!bot || bot.archivedAt) continue;
      if ((await this.services.access.level(viewer, bot.id)) === 'none') continue;
      return bot.id;
    }
    return null;
  }
}
