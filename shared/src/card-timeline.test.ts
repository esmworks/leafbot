import { describe, expect, it } from 'vitest';
import { cardText, parseCard, type Card } from './card';
import { TIMELINE_LANES, clockMinutes, clockText, timelineLayout, type TimelineEvent } from './card-timeline';

const ok = (input: unknown): Card => {
  const r = parseCard(input);
  if (!r.ok) throw new Error(`refused: ${JSON.stringify(r.error)}`);
  return r.card;
};

const events = [
  {
    label: 'Q4 review',
    start: '14:00',
    end: '15:30',
    caption: 'with Priya',
    detail: 'Q4 plan deck, 12 slides',
  },
  { label: 'Dentist', start: '9:00', end: '10:00' },
  { label: 'Gym', start: '18:00', color: 'yellow' },
];

const day = {
  type: 'Card',
  children: [
    { type: 'Title', value: 'Tuesday, Dec 1' },
    { type: 'Timeline', now: '13:10', events },
  ],
};

describe('clock times', () => {
  it('reads the ways models write a time of day', () => {
    expect(clockMinutes('09:30')).toBe(570);
    expect(clockMinutes('9.05')).toBe(545);
    expect(clockMinutes('2026-12-01T14:00:00+03:00')).toBe(840);
    expect(clockMinutes('24:00')).toBe(1440);
    expect(clockMinutes('24:30')).toBeUndefined();
    expect(clockMinutes('9am')).toBeUndefined();
    expect(clockText(545)).toBe('09:05');
  });
});

describe('Timeline', () => {
  it('keeps events in time order, each with a color, and an end at the start as no end', () => {
    const card = ok({
      type: 'Timeline',
      events: [...events, { label: 'Odd', start: '11:00', end: '11:00' }],
    });
    const read = card.root.children![0]!.events as TimelineEvent[];
    expect(read.map((e) => e.label)).toEqual(['Dentist', 'Odd', 'Q4 review', 'Gym']);
    expect(read[1]).not.toHaveProperty('end');
    expect(read.find((e) => e.label === 'Gym')!.color).toBe('yellow');
    expect(new Set(read.map((e) => e.color)).size).toBe(4);
  });

  it('refuses an event without a label or a start, and a timeline without events', () => {
    expect(parseCard({ type: 'Timeline', events: [{ start: '9:00' }] })).toMatchObject({
      ok: false,
      error: { path: 'root.children[0].events[0]', issue: 'missing', detail: 'label' },
    });
    expect(parseCard({ type: 'Timeline', events: [{ label: 'X', start: 'noon' }] })).toMatchObject({
      ok: false,
      error: { issue: 'missing', detail: 'start' },
    });
    expect(parseCard({ type: 'Timeline', events: [] })).toMatchObject({
      ok: false,
      error: { issue: 'noData' },
    });
  });

  it('reads in text inside a row too', () => {
    const card = ok({
      type: 'Card',
      children: [
        {
          type: 'Row',
          children: [
            { type: 'Text', value: 'Today' },
            { type: 'Timeline', events: [{ label: 'Gym', start: '18:00' }] },
          ],
        },
      ],
    });
    expect(cardText(card)).toBe('Today\n18:00 Gym');
  });

  it('reads as one line per event in text', () => {
    expect(cardText(ok(day))).toBe(
      'Tuesday, Dec 1\n09:00–10:00 Dentist\n14:00–15:30 Q4 review · with Priya\n18:00 Gym',
    );
  });
});

describe('Timeline refusals and colors', () => {
  it('refuses an event that ends before it starts, rather than drawing it as a point', () => {
    expect(
      parseCard({ type: 'Timeline', events: [{ label: 'Night shift', start: '22:00', end: '01:00' }] }),
    ).toMatchObject({
      ok: false,
      error: { path: 'root.children[0].events[0].end', issue: 'endBeforeStart', detail: 'end' },
    });
    expect(
      parseCard({ type: 'Timeline', start: '18:00', end: '08:00', events: [{ label: 'A', start: '9:00' }] }),
    ).toMatchObject({ ok: false, error: { path: 'root.children[0].end', issue: 'endBeforeStart' } });
  });

  it('gives an unnamed event a color no other event named', () => {
    const card = ok({
      type: 'Timeline',
      events: [
        { label: 'A', start: '9:00', color: 'blue' },
        { label: 'B', start: '9:30' },
        { label: 'C', start: '10:00', color: 'orange' },
        { label: 'D', start: '10:30' },
      ],
    });
    const colors = (card.root.children![0]!.events as TimelineEvent[]).map((e) => e.color);
    expect(colors).toEqual(['blue', 'aqua', 'orange', 'yellow']);
  });
});

describe('timelineLayout', () => {
  it('keeps at most four lanes and lists the events past them apart', () => {
    const node = ok({
      type: 'Timeline',
      events: ['A', 'B', 'C', 'D', 'E', 'F'].map((label) => ({ label, start: '09:00', end: '10:00' })),
    }).root.children![0]!;
    const layout = timelineLayout(node);
    expect(layout.lanes).toBe(TIMELINE_LANES);
    expect(layout.events.map((e) => e.label)).toEqual(['A', 'B', 'C', 'D']);
    expect(layout.more.map((e) => [e.label, e.lane])).toEqual([
      ['E', -1],
      ['F', -1],
    ]);
  });

  it('spans the events in whole hours and ticks every two hours across a working day', () => {
    const node = ok(day).root.children![1]!;
    const layout = timelineLayout(node);
    expect([layout.from, layout.to]).toEqual([540, 1140]);
    expect(layout.ticks.map((t) => t.label)).toEqual(['10', '12', '14', '16', '18']);
    expect(layout.now).toBeCloseTo((790 - 540) / 600);
    expect(layout.lanes).toBe(1);
  });

  it('puts overlapping events in lanes, and gives a short one room for a word', () => {
    const node = ok({
      type: 'Timeline',
      start: '08:00',
      end: '12:00',
      events: [
        { label: 'A', start: '09:00', end: '11:00' },
        { label: 'B', start: '10:00', end: '10:05' },
        { label: 'C', start: '11:30' },
      ],
    }).root.children![0]!;
    const layout = timelineLayout(node);
    expect(layout.ticks.map((t) => t.label)).toEqual(['8', '9', '10', '11', '12']);
    expect(layout.events.map((e) => [e.label, e.lane])).toEqual([
      ['A', 0],
      ['B', 1],
      ['C', 0],
    ]);
    expect(layout.events[1]!.width).toBeCloseTo(0.14);
    expect(layout.events.map((e) => e.timed)).toEqual([true, false, false]);
    // A block near the end is pulled back inside the track.
    expect(layout.events[2]!.left + layout.events[2]!.width).toBeLessThanOrEqual(1);
  });

  it('widens a span shorter than two hours', () => {
    const node = ok({ type: 'Timeline', events: [{ label: 'Call', start: '10:00', end: '10:30' }] }).root
      .children![0]!;
    const layout = timelineLayout(node);
    expect(layout.to - layout.from).toBe(120);
  });
});
