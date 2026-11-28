import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  aimPoints,
  BotCursor,
  botMark,
  CURSOR_IDLE_MS,
  cursorSupported,
  type CursorView,
  displayIndexFor,
  glideMs,
  handleAimMessage,
} from './bot-cursor';

const frame = (id: string, x: number, y: number, width: number, height: number) => ({
  id,
  role: 'Button',
  label: '',
  value: '',
  x,
  y,
  width,
  height,
  enabled: true,
  action: 'press' as const,
});

describe('where a bot’s pointer aims', () => {
  const frames = new Map([['3.1', frame('3.1', 100, 200, 40, 20)]]);

  it('goes to the point of a click or scroll, and both ends of a drag', () => {
    expect(aimPoints({ op: 'click', x: 5, y: 6, button: 'left', count: 1 }, frames)).toEqual([
      { x: 5, y: 6 },
    ]);
    expect(aimPoints({ op: 'scroll', x: 7, y: 8, dx: 0, dy: -3 }, frames)).toEqual([{ x: 7, y: 8 }]);
    expect(aimPoints({ op: 'drag', fromX: 1, fromY: 2, toX: 3, toY: 4 }, frames)).toEqual([
      { x: 1, y: 2 },
      { x: 3, y: 4 },
    ]);
  });

  it('goes to the centre of the element a press or a text is for, and nowhere for an unknown one', () => {
    expect(aimPoints({ op: 'press', element: '3.1' }, frames)).toEqual([{ x: 120, y: 210 }]);
    expect(aimPoints({ op: 'set_text', element: '3.1', text: 'a' }, frames)).toEqual([{ x: 120, y: 210 }]);
    expect(aimPoints({ op: 'press', element: '2.1' }, frames)).toBeNull();
  });

  it('has no place for steps that only look or press keys', () => {
    expect(aimPoints({ op: 'screenshot', width: 1, height: 1 }, frames)).toBeNull();
    expect(aimPoints({ op: 'type', text: 'a' }, frames)).toBeNull();
    expect(aimPoints({ op: 'key', code: 36, modifiers: [] }, frames)).toBeNull();
    expect(aimPoints({ op: 'elements' }, frames)).toBeNull();
  });
});

describe('a bot’s mark', () => {
  it('is the initial of its name on a colour the name always gives', () => {
    expect(botMark('muhasebe').initial).toBe('M');
    expect(botMark('  özge ').initial).toBe('Ö');
    expect(botMark('Muhasebe').color).toBe(botMark('Muhasebe').color);
    expect(botMark('Muhasebe').color).not.toBe(botMark('Satış').color);
    expect(botMark('').initial).toBe('•');
  });
});

describe('glides, displays and systems', () => {
  it('glides quickly for a short way and never slowly; not at all with reduced motion', () => {
    expect(glideMs(0, false)).toBe(120);
    expect(glideMs(500, false)).toBe(320);
    expect(glideMs(10_000, false)).toBe(520);
    expect(glideMs(500, true)).toBe(0);
  });

  it('picks the display that holds the point, or the nearest', () => {
    const displays = [
      { x: 0, y: 0, width: 1000, height: 800 },
      { x: 1000, y: 0, width: 500, height: 800 },
    ];
    expect(displayIndexFor({ x: 10, y: 10 }, displays)).toBe(0);
    expect(displayIndexFor({ x: 1200, y: 400 }, displays)).toBe(1);
    expect(displayIndexFor({ x: 5000, y: 400 }, displays)).toBe(1);
    expect(displayIndexFor({ x: -50, y: 400 }, displays)).toBe(0);
    expect(displayIndexFor({ x: 1, y: 1 }, [])).toBe(0);
  });

  it('draws only where a window can be kept out of the bot’s pictures', () => {
    expect(cursorSupported('darwin', '24.0.0')).toBe(true);
    expect(cursorSupported('win32', '10.0.19041')).toBe(true);
    expect(cursorSupported('win32', '10.0.22631')).toBe(true);
    expect(cursorSupported('win32', '10.0.18363')).toBe(false);
    expect(cursorSupported('win32', 'garbage')).toBe(false);
    expect(cursorSupported('linux', '6.1.0')).toBe(false);
  });
});

describe('the pointer through a bot’s steps', () => {
  let calls: string[];
  let view: CursorView;
  let reduced: boolean;
  let cursor: BotCursor;
  beforeEach(() => {
    vi.useFakeTimers();
    calls = [];
    reduced = false;
    view = {
      show: (at, mark) => calls.push(`show ${at.x},${at.y} ${mark.initial}`),
      glide: (to, ms) => calls.push(`glide ${to.x},${to.y} ${ms}`),
      hide: () => calls.push('hide'),
    };
    cursor = new BotCursor(view, { reducedMotion: () => reduced });
  });
  afterEach(() => vi.useRealTimers());

  it('appears at the first target, glides to the next, and the step waits for it', async () => {
    let landed = false;
    void cursor.aim([{ x: 10, y: 10 }], 'Muhasebe').then(() => (landed = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toEqual(['show 10,10 M']);
    await vi.advanceTimersByTimeAsync(100);
    expect(landed).toBe(true);

    landed = false;
    void cursor.aim([{ x: 110, y: 10 }], 'Muhasebe').then(() => (landed = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.at(-1)).toBe('glide 110,10 160');
    await vi.advanceTimersByTimeAsync(100);
    expect(landed).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(landed).toBe(true);
  });

  it('follows a drag from its start to its end', async () => {
    const done = cursor.aim(
      [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
      ],
      'B',
    );
    await vi.advanceTimersByTimeAsync(1000);
    await done;
    expect(calls).toEqual(['show 0,0 B', 'glide 100,0 160']);
  });

  it('does not wait with reduced motion: it is simply there', async () => {
    reduced = true;
    await cursor.aim([{ x: 0, y: 0 }], 'B');
    await cursor.aim([{ x: 900, y: 0 }], 'B');
    expect(calls).toEqual(['show 0,0 B', 'glide 900,0 0']);
  });

  it('hides when the use ends, and once only', async () => {
    await vi.advanceTimersByTimeAsync(0);
    const done = cursor.aim([{ x: 1, y: 1 }], 'B');
    await vi.advanceTimersByTimeAsync(200);
    await done;
    expect(cursor.visible).toBe(true);
    cursor.end();
    cursor.end();
    expect(cursor.visible).toBe(false);
    expect(calls).toEqual(['show 1,1 B', 'hide']);
  });

  it('hides by itself once the bot has been quiet, and stays while it keeps going', async () => {
    const first = cursor.aim([{ x: 1, y: 1 }], 'B');
    await vi.advanceTimersByTimeAsync(200);
    await first;
    await vi.advanceTimersByTimeAsync(CURSOR_IDLE_MS - 500);
    expect(cursor.visible).toBe(true);
    const second = cursor.aim([{ x: 2, y: 2 }], 'B');
    await vi.advanceTimersByTimeAsync(300);
    await second;
    await vi.advanceTimersByTimeAsync(CURSOR_IDLE_MS - 500);
    expect(cursor.visible).toBe(true);
    await vi.advanceTimersByTimeAsync(600);
    expect(cursor.visible).toBe(false);
    expect(calls.at(-1)).toBe('hide');
  });

  it('never holds a step back because the pointer failed to draw', async () => {
    const broken = new BotCursor({
      show: () => {
        throw new Error('no window');
      },
      glide: () => undefined,
      hide: () => {
        throw new Error('no window');
      },
    });
    const done = broken.aim([{ x: 1, y: 1 }], 'B');
    await vi.advanceTimersByTimeAsync(200);
    await expect(done).resolves.toBeUndefined();
    expect(() => broken.end()).not.toThrow();
  });
});

describe('messages from this computer’s own server', () => {
  const make = () => {
    const calls: unknown[] = [];
    return {
      calls,
      cursor: {
        aim: async (points: unknown, bot: string) => void calls.push(['aim', points, bot]),
        end: () => void calls.push(['end']),
      },
    };
  };
  const tag = { channel: 'leafbot:cursor' };

  it('aims for a valid message and hides for the end', () => {
    const { calls, cursor } = make();
    handleAimMessage({ ...tag, message: { type: 'aim', bot: 'Muhasebe', points: [{ x: 1, y: 2 }] } }, cursor);
    handleAimMessage({ ...tag, message: { type: 'end' } }, cursor);
    expect(calls).toEqual([['aim', [{ x: 1, y: 2 }], 'Muhasebe'], ['end']]);
  });

  it('ignores whatever is not a valid message of the pointer’s channel', () => {
    const { calls, cursor } = make();
    handleAimMessage(null, cursor);
    handleAimMessage('end', cursor);
    handleAimMessage({ message: { type: 'end' } }, cursor);
    handleAimMessage({ channel: 'other', message: { type: 'end' } }, cursor);
    handleAimMessage({ ...tag, message: { type: 'aim', bot: 'B', points: [{ x: 1e12, y: 0 }] } }, cursor);
    handleAimMessage({ ...tag, message: { type: 'aim', bot: 'B', points: [] } }, cursor);
    expect(calls).toEqual([]);
  });
});
