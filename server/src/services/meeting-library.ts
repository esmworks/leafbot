import {
  MAX_ASK_MEETINGS,
  type Bot,
  type LibraryMeeting,
  type MeetingAsk,
  type MeetingAskAnswer,
  type MeetingFolder,
  type MeetingLibrary,
  type MeetingMinutes,
} from '@leafbot/shared';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import type { Ctx } from '../context';
import { schema } from '../db';
import type { Engine } from '../engine/types';
import { translator } from '../i18n';
import type { Viewer } from './access';
import { HttpError, newId, notFound, truncate } from '../util';
import type { Services } from '.';

/** The most saved meetings the library lists at once; the newest come first. */
const MAX_LISTED = 300;
/** The most of all the minutes one question reads, so a long folder cannot make a request too large. */
export const ASK_CHARS = 60_000;
/** The most one meeting's minutes take of that, so one long meeting leaves room for the others. */
const MEETING_CHARS = 8000;
const NAME_CHARS = 80;

/** Keeps the data from closing or opening a tag of its own inside the request. */
const data = (s: string) => s.replace(/</g, '\\u003c');
const attr = (s: string) => data(s).replace(/"/g, "'").replace(/\s+/g, ' ');

/** A saved meeting the person may read, with what the library and a question need of it. */
export interface Visible {
  id: string;
  roomId: string;
  roomTitle: string;
  startedAt: Date;
  minutes: MeetingMinutes;
}

/** The text a search looks in: the room, the title, and every line of the minutes. */
const searchable = (m: Visible) =>
  [
    m.roomTitle,
    m.minutes.title,
    m.minutes.summary,
    ...m.minutes.decisions,
    ...m.minutes.tasks.flatMap((t) => [t.text, t.owner]),
    ...m.minutes.questions,
  ]
    .join('\n')
    .toLocaleLowerCase();

const day = (d: Date) => d.toISOString().slice(0, 10);

/** One meeting's minutes as the request reads them, cut to what one meeting may take. */
function block(m: Visible): string {
  const x = m.minutes;
  const list = (title: string, xs: string[]) =>
    xs.length ? [`${title}:`, ...xs.map((s) => `- ${data(s)}`)] : [];
  const body = [
    ...(x.summary ? [`summary: ${data(x.summary)}`] : []),
    ...list('decisions', x.decisions),
    ...list(
      'tasks',
      x.tasks.map((t) => `${t.text}${t.owner ? ` (${t.owner})` : ''}${t.due ? ` [due ${t.due}]` : ''}`),
    ),
    ...list('questions', x.questions),
  ].join('\n');
  const head = `<meeting id="${attr(m.id)}" title="${attr(x.title)}" room="${attr(m.roomTitle)}" date="${day(m.startedAt)}">`;
  return `${head}\n${truncate(body, MEETING_CHARS)}\n</meeting>`;
}

/**
 * The request for a question across meetings: the newest `MAX_ASK_MEETINGS` of them, each block
 * added while the total stays under `ASK_CHARS` (the first always goes in, cut if it must). What
 * did not fit is counted in `left`, not silently dropped.
 */
export function askPrompt(
  meetings: Visible[],
  question: string,
  chars = ASK_CHARS,
): { user: string; used: Visible[]; left: number } {
  const newest = [...meetings].sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime());
  const used: Visible[] = [];
  const blocks: string[] = [];
  let size = 0;
  for (const m of newest.slice(0, MAX_ASK_MEETINGS)) {
    const b = block(m);
    if (used.length && size + b.length > chars) break;
    used.push(m);
    blocks.push(b.length > chars ? truncate(b, chars) : b);
    size += b.length;
  }
  return {
    user: `<meetings>\n${blocks.join('\n')}\n</meetings>\n<question>${data(question)}</question>`,
    used,
    left: newest.length - used.length,
  };
}

/**
 * A person's library of saved meetings: the minutes of the rooms they may see, kept in folders of
 * their own, and one question asked across a folder. A folder holds no copy of a meeting, only
 * which meetings the person put in it, so deleting a folder (or a room) never deletes minutes.
 */
export class MeetingLibraryService {
  constructor(
    private ctx: Ctx,
    private services: Services,
    private engineFor: (bot: Bot) => Engine,
  ) {}

  /** The saved meetings of the rooms the person may see, newest first. */
  private async visible(viewer: Viewer): Promise<Visible[]> {
    const rows = await this.ctx.db
      .select({
        id: schema.meetings.id,
        roomId: schema.meetings.roomId,
        fromAt: schema.meetings.fromAt,
        minutes: schema.meetings.minutes,
        userId: schema.threads.userId,
        botId: schema.threads.botId,
        kind: schema.threads.kind,
        title: schema.threads.title,
      })
      .from(schema.meetings)
      .innerJoin(schema.threads, eq(schema.threads.id, schema.meetings.roomId))
      .where(eq(schema.meetings.status, 'saved'))
      .orderBy(desc(schema.meetings.fromAt));
    const sees = new Map<string, boolean>();
    const out: Visible[] = [];
    for (const r of rows) {
      if (!r.minutes) continue;
      if (!sees.has(r.roomId)) {
        sees.set(
          r.roomId,
          await this.services.access.seesThread(viewer, {
            id: r.roomId,
            userId: r.userId,
            botId: r.botId,
            kind: r.kind,
          }),
        );
      }
      if (!sees.get(r.roomId)) continue;
      out.push({
        id: r.id,
        roomId: r.roomId,
        roomTitle: r.title,
        startedAt: r.fromAt,
        minutes: r.minutes as MeetingMinutes,
      });
    }
    return out;
  }

  /** Whether the person may see one saved meeting: its room is one they may see. */
  private async sees(viewer: Viewer, meetingId: string): Promise<boolean> {
    const [r] = await this.ctx.db
      .select({
        roomId: schema.meetings.roomId,
        userId: schema.threads.userId,
        botId: schema.threads.botId,
        kind: schema.threads.kind,
      })
      .from(schema.meetings)
      .innerJoin(schema.threads, eq(schema.threads.id, schema.meetings.roomId))
      .where(and(eq(schema.meetings.id, meetingId), eq(schema.meetings.status, 'saved')))
      .limit(1);
    if (!r) return false;
    return this.services.access.seesThread(viewer, {
      id: r.roomId,
      userId: r.userId,
      botId: r.botId,
      kind: r.kind,
    });
  }

  /** One of the person's own folders; another person's is not found. */
  private async folder(viewer: Viewer, id: string) {
    const [row] = await this.ctx.db
      .select()
      .from(schema.meetingFolders)
      .where(and(eq(schema.meetingFolders.id, id), eq(schema.meetingFolders.userId, viewer.userId)))
      .limit(1);
    if (!row) throw notFound('meetingFolder');
    return row;
  }

  /** A name the person has not used for another folder (compared without regard to case). */
  private async checkName(viewer: Viewer, name: string, except?: string): Promise<string> {
    const clean = truncate(name.trim().replace(/\s+/g, ' '), NAME_CHARS);
    if (!clean) throw new HttpError(400, 'error.meetingFolderName');
    const mine = await this.ctx.db
      .select({ id: schema.meetingFolders.id, name: schema.meetingFolders.name })
      .from(schema.meetingFolders)
      .where(eq(schema.meetingFolders.userId, viewer.userId));
    if (mine.some((f) => f.id !== except && f.name.toLocaleLowerCase() === clean.toLocaleLowerCase())) {
      throw new HttpError(409, 'error.meetingFolderExists');
    }
    return clean;
  }

  /** The person's folders by name, each with how many of the meetings they may see it holds. */
  async folders(viewer: Viewer, seen?: Visible[]): Promise<MeetingFolder[]> {
    const mine = await this.ctx.db
      .select()
      .from(schema.meetingFolders)
      .where(eq(schema.meetingFolders.userId, viewer.userId))
      .orderBy(asc(schema.meetingFolders.name));
    if (!mine.length) return [];
    const ids = new Set((seen ?? (await this.visible(viewer))).map((m) => m.id));
    const items = await this.ctx.db
      .select()
      .from(schema.meetingFolderItems)
      .where(
        inArray(
          schema.meetingFolderItems.folderId,
          mine.map((f) => f.id),
        ),
      );
    return mine.map((f) => ({
      id: f.id,
      name: f.name,
      count: items.filter((i) => i.folderId === f.id && ids.has(i.meetingId)).length,
    }));
  }

  async create(viewer: Viewer, name: string): Promise<MeetingFolder> {
    const clean = await this.checkName(viewer, name);
    const id = newId();
    await this.ctx.db.insert(schema.meetingFolders).values({ id, userId: viewer.userId, name: clean });
    return { id, name: clean, count: 0 };
  }

  async rename(viewer: Viewer, id: string, name: string): Promise<MeetingFolder> {
    await this.folder(viewer, id);
    const clean = await this.checkName(viewer, name, id);
    await this.ctx.db
      .update(schema.meetingFolders)
      .set({ name: clean })
      .where(eq(schema.meetingFolders.id, id));
    return (await this.folders(viewer)).find((f) => f.id === id)!;
  }

  /** Deletes the folder and its places, never the meetings in it. */
  async remove(viewer: Viewer, id: string): Promise<void> {
    await this.folder(viewer, id);
    await this.ctx.db.delete(schema.meetingFolders).where(eq(schema.meetingFolders.id, id));
  }

  /** Puts a meeting in exactly these folders of the person's (none takes it out of all of them). */
  async setFolders(viewer: Viewer, meetingId: string, folderIds: string[]): Promise<string[]> {
    if (!(await this.sees(viewer, meetingId))) throw notFound('meeting');
    const wanted = [...new Set(folderIds)];
    for (const id of wanted) await this.folder(viewer, id);
    const mine = await this.ctx.db
      .select({ id: schema.meetingFolders.id })
      .from(schema.meetingFolders)
      .where(eq(schema.meetingFolders.userId, viewer.userId));
    await this.ctx.db.transaction(async (tx) => {
      if (mine.length) {
        await tx.delete(schema.meetingFolderItems).where(
          and(
            eq(schema.meetingFolderItems.meetingId, meetingId),
            inArray(
              schema.meetingFolderItems.folderId,
              mine.map((f) => f.id),
            ),
          ),
        );
      }
      if (wanted.length) {
        await tx
          .insert(schema.meetingFolderItems)
          .values(wanted.map((folderId) => ({ folderId, meetingId })));
      }
    });
    return wanted;
  }

  /** Which of the person's folders each meeting sits in. */
  private async placed(viewer: Viewer): Promise<Map<string, string[]>> {
    const rows = await this.ctx.db
      .select({
        folderId: schema.meetingFolderItems.folderId,
        meetingId: schema.meetingFolderItems.meetingId,
      })
      .from(schema.meetingFolderItems)
      .innerJoin(schema.meetingFolders, eq(schema.meetingFolders.id, schema.meetingFolderItems.folderId))
      .where(eq(schema.meetingFolders.userId, viewer.userId));
    const by = new Map<string, string[]>();
    for (const r of rows) by.set(r.meetingId, [...(by.get(r.meetingId) ?? []), r.folderId]);
    return by;
  }

  /** The folders, and the meetings the person may see, narrowed by words and by one folder. */
  async library(viewer: Viewer, q = '', folderId?: string): Promise<MeetingLibrary> {
    if (folderId) await this.folder(viewer, folderId);
    const seen = await this.visible(viewer);
    const placed = await this.placed(viewer);
    const words = q.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    const meetings: LibraryMeeting[] = seen
      .filter((m) => !folderId || placed.get(m.id)?.includes(folderId))
      .filter((m) => {
        const text = words.length ? searchable(m) : '';
        return words.every((w) => text.includes(w));
      })
      .slice(0, MAX_LISTED)
      .map((m) => ({
        id: m.id,
        roomId: m.roomId,
        roomTitle: m.roomTitle,
        title: m.minutes.title,
        summary: truncate(m.minutes.summary, 300),
        startedAt: m.startedAt.toISOString(),
        folderIds: placed.get(m.id) ?? [],
      }));
    return { folders: await this.folders(viewer, seen), meetings };
  }

  /** The bot of one of these meetings' rooms that can answer without tools, newest meeting first. */
  private async answerer(rooms: string[]): Promise<Bot | null> {
    const all = await this.services.bots.list();
    for (const roomId of rooms) {
      const ids = (
        await this.ctx.db
          .select({ botId: schema.roomMembers.botId })
          .from(schema.roomMembers)
          .where(eq(schema.roomMembers.roomId, roomId))
          .orderBy(asc(schema.roomMembers.position))
      ).map((m) => m.botId);
      const bot = ids
        .flatMap((id) => all.filter((b) => b.id === id && !b.archivedAt))
        .find((b) => this.engineFor(b).complete);
      if (bot) return bot;
    }
    return null;
  }

  /**
   * One question across a folder (or the meetings named): the minutes go into one request to a
   * model of one of those rooms' bots, spent from that bot's account like the minutes themselves.
   * The answer is not kept.
   */
  async ask(viewer: Viewer, body: MeetingAsk): Promise<MeetingAskAnswer> {
    const seen = await this.visible(viewer);
    let chosen: Visible[];
    if (body.folderId) {
      await this.folder(viewer, body.folderId);
      const placed = await this.placed(viewer);
      chosen = seen.filter((m) => placed.get(m.id)?.includes(body.folderId!));
    } else if (body.meetingIds?.length) {
      const wanted = new Set(body.meetingIds);
      chosen = seen.filter((m) => wanted.has(m.id));
    } else {
      throw new HttpError(400, 'error.meetingAskChoose');
    }
    if (!chosen.length) throw new HttpError(404, 'error.meetingAskNone');

    const { user, used, left } = askPrompt(chosen, body.question);
    const writer = await this.answerer([...new Set(used.map((m) => m.roomId))]);
    if (!writer) throw new HttpError(409, 'error.meetingAskNoEngine');
    if (
      (await this.services.usage.reached(writer)) ||
      (await this.services.usage.reachedByPerson(viewer.userId))
    ) {
      throw new HttpError(429, 'error.meetingAskLimit');
    }
    const settings = await this.services.settings.all(viewer.userId);
    const locale = settings.language ?? (await this.services.settings.locale());
    const model =
      writer.model ||
      (writer.engine === 'claude' ? (await this.services.settings.all()).defaultModel : '') ||
      this.ctx.config.claudeModel;
    let answer: string;
    try {
      const { text, costUsd } = await this.engineFor(writer).complete!({
        model,
        system: translator(locale)('meeting.askSystem'),
        user,
        signal: new AbortController().signal,
        locale,
      });
      await this.services.usage.background(writer.id, 'minutes', costUsd);
      answer = text.trim();
    } catch (err) {
      console.warn('meeting question', err);
      throw new HttpError(502, 'error.meetingAskFailed');
    }
    if (!answer) throw new HttpError(502, 'error.meetingAskFailed');
    return {
      answer,
      used: used.map((m) => ({
        id: m.id,
        title: m.minutes.title,
        roomTitle: m.roomTitle,
        startedAt: m.startedAt.toISOString(),
      })),
      left,
    };
  }
}
