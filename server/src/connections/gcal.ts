import { fetchSignedIn, type ClientTarget } from './client';

/*
 * The person's Google Calendar, read straight from Google with the sign-in of their Google
 * Calendar connection, for what Leaf Bot looks at on its own (the meetings coming up). The bot's
 * own calendar tools still go through the connection.
 */

const CALENDAR_MCP_HOST = 'calendarmcp.googleapis.com';
const API = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';
/** Events read in one look, at most. */
const MAX_EVENTS = 50;

/** Whether a connection's address is Google's own Calendar server. */
export function isCalendarMcp(url: string): boolean {
  try {
    return new URL(url).hostname === CALENDAR_MCP_HOST;
  } catch {
    return false;
  }
}

export interface CalendarGuest {
  email: string;
  /** The calendar's own person. */
  self: boolean;
  declined: boolean;
}

export interface CalendarEvent {
  /** One occurrence's own id: a repeating meeting's weeks are told apart. */
  id: string;
  /** The repeating meeting it is one occurrence of; null for a meeting held once. */
  series: string | null;
  title: string;
  start: Date;
  guests: CalendarGuest[];
}

interface RawEvent {
  id?: string;
  recurringEventId?: string;
  status?: string;
  summary?: string;
  eventType?: string;
  start?: { dateTime?: string; date?: string };
  attendees?: { email?: string; self?: boolean; responseStatus?: string; resource?: boolean }[];
}

/**
 * The meetings that start between `from` and `to`: ones at a time of day, not called off, held
 * with someone else and not declined by the person. Out-of-office, focus time and the like are
 * left out, and so are rooms booked as guests.
 */
export async function calendarMeetings(
  target: ClientTarget,
  from: Date,
  to: Date,
  signal?: AbortSignal,
): Promise<CalendarEvent[]> {
  const query = new URLSearchParams({
    timeMin: from.toISOString(),
    timeMax: to.toISOString(),
    singleEvents: 'true',
    orderBy: 'startTime',
    maxResults: String(MAX_EVENTS),
  });
  // Nobody asked for this read: a refusal must not ask the person to sign in again.
  const res = await fetchSignedIn(target, `${API}?${query}`, signal ? { signal } : {}, { noteScope: false });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 500)}`);
  const body = JSON.parse(text) as { items?: RawEvent[] };
  const out: CalendarEvent[] = [];
  for (const e of body.items ?? []) {
    if (!e.id || e.status === 'cancelled' || !e.start?.dateTime) continue;
    if (e.eventType && e.eventType !== 'default') continue;
    const start = new Date(e.start.dateTime);
    if (Number.isNaN(start.getTime()) || start < from || start > to) continue;
    const guests = (e.attendees ?? [])
      .filter((a) => a.email && !a.resource)
      .map((a) => ({
        email: a.email!.trim().toLowerCase(),
        self: !!a.self,
        declined: a.responseStatus === 'declined',
      }));
    if (guests.some((g) => g.self && g.declined)) continue;
    if (!guests.some((g) => !g.self)) continue;
    out.push({
      id: e.id,
      series: e.recurringEventId ?? null,
      title: (e.summary ?? '').trim(),
      start,
      guests,
    });
  }
  return out;
}
