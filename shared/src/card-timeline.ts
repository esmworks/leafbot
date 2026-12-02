/**
 * The day a card's Timeline shows, worked out once so the web and phone renderers place the same
 * blocks: the hours it spans, its ticks, and each event's place as a share of the width and the
 * lane it sits in when events overlap.
 */

import type { CardNode } from './card';
import { CHART_COLOR_ORDER, chartColor, type ChartColor } from './card-chart';

/** An event as kept on a checked card: minutes from midnight, `end` after `start` when given. */
export interface TimelineEvent {
  label: string;
  start: number;
  end?: number;
  caption?: string;
  detail?: string;
  color: ChartColor;
}

const CLOCK = /^(\d{1,2})[:.](\d{2})$/;
const DAY = 24 * 60;

/** A time of day as minutes from midnight: "9:00", "09.30", or the time of an ISO date and time. */
export function clockMinutes(v: unknown): number | undefined {
  if (typeof v !== 'string') return undefined;
  const s = v.trim();
  const iso = /^\d{4}-\d{2}-\d{2}[T ](\d{2}:\d{2})/.exec(s);
  const m = CLOCK.exec(iso ? iso[1]! : s);
  if (!m) return undefined;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (min > 59 || h > 24 || (h === 24 && min > 0)) return undefined;
  return h * 60 + min;
}

/** Minutes from midnight as `HH:MM`. */
export function clockText(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** "09:00–10:30", or "09:00" for an event with no end. */
export function eventTime(e: Pick<TimelineEvent, 'start' | 'end'>): string {
  return e.end === undefined ? clockText(e.start) : `${clockText(e.start)}–${clockText(e.end)}`;
}

/** The events a bot wrote, read: an unnamed color takes the next in the fixed order. */
export function readEvents(
  raw: unknown[],
  read: { label(v: unknown): string | undefined; text(v: unknown): string | undefined },
): { ok: true; events: TimelineEvent[] } | { ok: false; at: number; key: string } {
  const events: TimelineEvent[] = [];
  let next = 0;
  for (let i = 0; i < raw.length; i++) {
    const rec = raw[i];
    if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return { ok: false, at: i, key: 'label' };
    const r = rec as Record<string, unknown>;
    const label = read.label(r.label ?? r.title);
    if (!label?.trim()) return { ok: false, at: i, key: 'label' };
    const start = clockMinutes(r.start);
    if (start === undefined || start >= DAY) return { ok: false, at: i, key: 'start' };
    const end = clockMinutes(r.end);
    const caption = read.text(r.caption);
    const detail = read.text(r.detail);
    events.push({
      label,
      start,
      ...(end !== undefined && end > start && { end }),
      ...(caption && { caption }),
      ...(detail && { detail }),
      color: chartColor(r.color) ?? CHART_COLOR_ORDER[next++ % CHART_COLOR_ORDER.length]!,
    });
  }
  events.sort((a, b) => a.start - b.start);
  return { ok: true, events };
}

/** An event placed: `left` and `width` are shares of the track, 0 to 1. */
export interface PlacedEvent extends TimelineEvent {
  index: number;
  left: number;
  width: number;
  lane: number;
  /** Wide enough to show its time under its label; a narrower one shows the label alone. */
  timed: boolean;
}

export interface TimelineLayout {
  from: number;
  to: number;
  ticks: { at: number; left: number; label: string }[];
  events: PlacedEvent[];
  lanes: number;
  /** Where the time the bot called now falls, when it falls inside the span. */
  now?: number;
}

/** The narrowest block, as a share of the track, so a short event keeps room for a word. */
const MIN_WIDTH = 0.14;
/** A block this wide or wider also has room for its time under the label. */
const TIMED_WIDTH = 0.2;

/**
 * Places a Timeline's events. The span is the one given, else the events' own hours widened to
 * whole hours and at least two of them. Ticks fall on whole hours, every one, two or three as the
 * span needs. Overlapping blocks (counting the room a short one is given) go in lanes below.
 */
export function timelineLayout(node: CardNode): TimelineLayout {
  const events = (Array.isArray(node.events) ? node.events : []) as TimelineEvent[];
  const first = events.length ? Math.min(...events.map((e) => e.start)) : 8 * 60;
  const last = events.length ? Math.max(...events.map((e) => e.end ?? e.start + 30)) : 18 * 60;
  let from = typeof node.start === 'number' ? node.start : Math.floor(first / 60) * 60;
  let to = typeof node.end === 'number' ? node.end : Math.ceil(last / 60) * 60;
  if (to - from < 120) {
    to = Math.min(DAY, from + 120);
    from = Math.max(0, to - 120);
  }
  const span = to - from;
  const share = (m: number) => Math.min(1, Math.max(0, (m - from) / span));
  const step = span <= 6 * 60 ? 60 : span <= 14 * 60 ? 120 : 180;
  const ticks: TimelineLayout['ticks'] = [];
  for (let at = Math.ceil(from / step) * step; at <= to; at += step) {
    ticks.push({ at, left: share(at), label: String(at / 60) });
  }
  const laneEnds: number[] = [];
  const placed: PlacedEvent[] = [];
  events.forEach((e, index) => {
    const left = share(e.start);
    const right = e.end === undefined ? left : share(e.end);
    // Outside the span on both sides: nothing to place.
    if ((e.end ?? e.start) < from || e.start > to) return;
    const width = Math.max(MIN_WIDTH, right - left);
    const at = Math.min(left, 1 - width);
    let lane = laneEnds.findIndex((end) => end <= at + 1e-9);
    if (lane < 0) lane = laneEnds.push(0) - 1;
    laneEnds[lane] = at + width;
    placed.push({ ...e, index, left: at, width, lane, timed: width >= TIMED_WIDTH });
  });
  const now =
    typeof node.now === 'number' && node.now >= from && node.now <= to ? share(node.now) : undefined;
  return {
    from,
    to,
    ticks,
    events: placed,
    lanes: Math.max(1, laneEnds.length),
    ...(now !== undefined && { now }),
  };
}
