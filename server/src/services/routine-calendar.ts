import { and, eq, isNotNull } from 'drizzle-orm';
import { parseFilter, passesFilter, type RoutineCalendarTrigger } from '@leafbot/shared';
import type { CalendarEvent } from '../connections/gcal';
import type { Ctx } from '../context';
import type { T } from '../i18n';
import { schema } from '../db';
import { toRoutine } from './mappers';
import type { Services } from './index';

/** How often the calendars are looked at. */
export const CALENDAR_LOOK_MS = 5 * 60_000;
/**
 * How long after a meeting's moment a run may still start: a server that was off, or a calendar
 * that could not be read for a while, does not start routines for meetings long gone.
 */
export const CALENDAR_LATE_MS = 30 * 60_000;
/** The description handed to a run, cut so one long invitation does not fill its prompt. */
const DESCRIPTION_MAX = 1500;

/**
 * The span of meeting times (starts for `before`, ends for `after`) that call for a run now.
 * `before` runs once a meeting starts within `minutes` and has not begun; `after` once `minutes`
 * have passed since it ended, for at most `CALENDAR_LATE_MS` afterwards. A meeting is never in the
 * window of two looks one look apart for long enough to matter, since each one starts a routine
 * once (see `occurrenceOf`).
 */
export function meetingWindow(
  trigger: Pick<RoutineCalendarTrigger, 'when' | 'minutes'>,
  now: Date,
): { from: Date; to: Date; by: 'start' | 'end' } {
  const lead = trigger.minutes * 60_000;
  if (trigger.when === 'before')
    return {
      // At the start itself (0 minutes) a meeting that began within the last look still counts.
      from: new Date(now.getTime() - (trigger.minutes === 0 ? CALENDAR_LOOK_MS : 0)),
      to: new Date(now.getTime() + lead),
      by: 'start',
    };
  return {
    from: new Date(now.getTime() - lead - CALENDAR_LATE_MS),
    to: new Date(now.getTime() - lead),
    by: 'end',
  };
}

/**
 * Whether a meeting meets a routine's filter, every line of it. `guest` is any guest's address or
 * name: a line on it holds when one of them meets it (`guest~=@acme.example`), and a `guest!=` line
 * when none of them is that one, so `guest!=boss@acme.example` keeps out every meeting the boss is
 * in. A meeting with only the person has no guest to meet a line on `guest`.
 */
export function meetingMeets(filter: string, meeting: CalendarEvent): boolean {
  if (!filter.trim()) return true;
  const others = meeting.guests.filter((g) => !g.self);
  const names = others.flatMap((g) => [g.email, ...(g.name ? [g.name] : [])]);
  const body = (guest: string) =>
    JSON.stringify({
      title: meeting.title,
      guest,
      organizer: meeting.organizer,
      description: meeting.description,
    });
  return filter
    .split('\n')
    .filter((line) => line.trim())
    .every((line) => {
      const [rule] = parseFilter(line);
      if (rule?.path[0] !== 'guest') return passesFilter(line, body(''));
      if (rule.op === 'ne') return names.every((g) => passesFilter(line, body(g)));
      return names.some((g) => passesFilter(line, body(g)));
    });
}

/** What names one firing: a meeting's occurrence and start, so a moved meeting is a new one. */
export const occurrenceOf = (calendarId: string, meeting: CalendarEvent, when: 'before' | 'after') =>
  `calendar:${when}:${calendarId}:${meeting.id}:${meeting.start.toISOString()}`;

/** A time as the routine's person reads it: date and minutes in their time zone. */
function atTime(d: Date, timezone: string): string {
  try {
    return new Intl.DateTimeFormat('sv-SE', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).format(d);
  } catch {
    return d.toISOString();
  }
}

/** The meeting as the run is handed it, in the shape the other events' text has: a line of what, then its parts. */
export function meetingText(
  meeting: CalendarEvent,
  when: 'before' | 'after',
  timezone: string,
  t: T,
): string {
  const start = atTime(meeting.start, timezone);
  const end = meeting.end ? atTime(meeting.end, timezone) : '';
  // The end shows its day only when it is not the start's.
  const span = end ? `${start}–${end.startsWith(start.slice(0, 10)) ? end.slice(11) : end}` : start;
  const guests = meeting.guests
    .filter((g) => !g.self)
    .map((g) => (g.name ? `${g.name} <${g.email}>` : g.email))
    .join(', ');
  const description =
    meeting.description.length > DESCRIPTION_MAX
      ? `${meeting.description.slice(0, DESCRIPTION_MAX)}…`
      : meeting.description;
  return [
    t(when === 'before' ? 'routine.calendarBefore' : 'routine.calendarAfter'),
    `${t('routine.calendarTitle')}: ${meeting.title || '—'}`,
    `${t('routine.calendarWhen')}: ${span} (${timezone})`,
    ...(guests ? [`${t('routine.calendarGuests')}: ${guests}`] : []),
    ...(meeting.organizer ? [`${t('routine.calendarOrganizer')}: ${meeting.organizer}`] : []),
    ...(meeting.link ? [`${t('routine.calendarLink')}: ${meeting.link}`] : []),
    ...(description ? [`${t('routine.calendarDescription')}:`, description] : []),
  ].join('\n');
}

/**
 * Starts routines from the person's calendar. Every five minutes Leaf Bot looks, without a model,
 * at each enabled routine that starts on meetings, on the Google Calendar of the person it works
 * for: only a calendar open to the routine's bot is read, like the meeting briefs'. A meeting that
 * meets the routine's filter and whose moment has come (`meetingWindow`) starts a run once.
 */
export class RoutineCalendarService {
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
    this.timer = setInterval(() => void this.look(), CALENDAR_LOOK_MS);
    this.timer.unref();
  }

  async stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.looking;
  }

  /** One look at every calendar a routine waits on; a look still running is waited for. */
  look(): Promise<void> {
    if (this.looking) return this.looking;
    this.looking = this.pass()
      .catch((err) => console.warn(`Calendar routines failed: ${String(err)}`))
      .finally(() => (this.looking = null));
    return this.looking;
  }

  private async pass(): Promise<void> {
    const rows = await this.ctx.db
      .select()
      .from(schema.routines)
      .where(and(eq(schema.routines.enabled, true), isNotNull(schema.routines.calendarTrigger)));
    if (!rows.length) return;
    const calendars = await this.services.connections.calendars();
    const t = await this.services.settings.translator();
    const now = this.clock();
    for (const row of rows) {
      const trigger = row.calendarTrigger;
      if (!trigger) continue;
      const routine = toRoutine(row);
      const person = await this.services.routines.personOf(routine);
      const { from, to, by } = meetingWindow(trigger, now);
      for (const calendar of calendars) {
        if (calendar.userId !== person) continue;
        if (calendar.bots && !calendar.bots.includes(routine.botId)) continue;
        const meetings = await this.services.connections.meetingsOn(calendar.id, from, to, by);
        for (const meeting of meetings) {
          if (!meetingMeets(trigger.filter, meeting)) continue;
          await this.services.routines.runFromCalendar(
            routine,
            occurrenceOf(calendar.id, meeting, trigger.when),
            meetingText(meeting, trigger.when, routine.timezone, t),
          );
        }
      }
    }
  }
}
