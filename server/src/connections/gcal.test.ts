import { describe, expect, it, vi } from 'vitest';

const fetchSignedIn = vi.fn();
vi.mock('./client', () => ({ fetchSignedIn: (...a: unknown[]) => fetchSignedIn(...a) }));

const { calendarMeetings, isCalendarMcp } = await import('./gcal');

const target = {} as never;
const from = new Date('2026-11-30T09:00:00Z');
const to = new Date('2026-11-30T10:00:00Z');
const at = (time: string) => ({ dateTime: `2026-11-30T${time}:00Z` });
const me = { email: 'Me@Example.com', self: true, responseStatus: 'accepted' };
const ali = { email: 'ali@acme.example', responseStatus: 'needsAction' };

describe('calendarMeetings', () => {
  it('keeps meetings with someone else and leaves out the rest', async () => {
    fetchSignedIn.mockReset().mockResolvedValue(
      new Response(
        JSON.stringify({
          items: [
            {
              id: 'a_1',
              recurringEventId: 'a',
              summary: ' Weekly ',
              start: at('09:30'),
              attendees: [me, ali],
            },
            { id: 'b', summary: 'Alone', start: at('09:30'), attendees: [me] },
            { id: 'c', summary: 'No guests', start: at('09:30') },
            { id: 'd', summary: 'All day', start: { date: '2026-11-30' }, attendees: [me, ali] },
            { id: 'e', status: 'cancelled', start: at('09:30'), attendees: [me, ali] },
            {
              id: 'f',
              summary: 'Declined',
              start: at('09:30'),
              attendees: [{ ...me, responseStatus: 'declined' }, ali],
            },
            { id: 'g', eventType: 'focusTime', start: at('09:30'), attendees: [me, ali] },
            {
              id: 'h',
              summary: 'Room only',
              start: at('09:40'),
              attendees: [me, { email: 'room@resource.example', resource: true }],
            },
          ],
        }),
      ),
    );
    const got = await calendarMeetings(target, from, to);
    expect(got).toEqual([
      {
        id: 'a_1',
        series: 'a',
        title: 'Weekly',
        start: new Date('2026-11-30T09:30:00Z'),
        end: null,
        organizer: '',
        description: '',
        link: '',
        guests: [
          { email: 'me@example.com', self: true, declined: false },
          { email: 'ali@acme.example', self: false, declined: false },
        ],
      },
    ]);
    const [, url, , opts] = fetchSignedIn.mock.calls[0]!;
    const asked = new URL(url as string);
    expect(asked.origin + asked.pathname).toBe(
      'https://www.googleapis.com/calendar/v3/calendars/primary/events',
    );
    expect(asked.searchParams.get('singleEvents')).toBe('true');
    expect(asked.searchParams.get('timeMin')).toBe(from.toISOString());
    expect(opts).toEqual({ noteScope: false });
  });

  it('reads the end, organiser, description and video link, and can select by end', async () => {
    const meeting = {
      id: 'm',
      summary: 'Review',
      start: at('08:00'),
      end: at('09:30'),
      description: ' Agenda ',
      hangoutLink: 'https://meet.example/abc',
      organizer: { email: 'boss@acme.example', displayName: 'Boss' },
      attendees: [me, { ...ali, displayName: 'Ali' }],
    };
    fetchSignedIn
      .mockReset()
      .mockImplementation(async () => new Response(JSON.stringify({ items: [meeting] })));
    expect(await calendarMeetings(target, from, to)).toEqual([]);
    const [got] = await calendarMeetings(target, from, to, undefined, 'end');
    expect(got).toMatchObject({
      end: new Date('2026-11-30T09:30:00Z'),
      organizer: 'Boss',
      description: 'Agenda',
      link: 'https://meet.example/abc',
    });
    expect(got!.guests[1]).toMatchObject({ email: 'ali@acme.example', name: 'Ali' });
  });

  it('fails on a refusal rather than read it as an empty day', async () => {
    fetchSignedIn.mockReset().mockResolvedValue(new Response('no', { status: 403 }));
    await expect(calendarMeetings(target, from, to)).rejects.toThrow('HTTP 403');
  });

  it("knows Google's Calendar server by its address", () => {
    expect(isCalendarMcp('https://calendarmcp.googleapis.com/mcp/v1')).toBe(true);
    expect(isCalendarMcp('https://gmailmcp.googleapis.com/mcp/v1')).toBe(false);
    expect(isCalendarMcp('not a url')).toBe(false);
  });
});
