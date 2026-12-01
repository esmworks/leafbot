import { writeFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import {
  jpegShot,
  portsIn,
  MAC_KEY_CODES,
  MAC_TOUCHES,
  MAC_WATCH_MAX_MS,
  MAC_WATCH_STEPS,
  MAC_WATCH_TEXT,
  MacAimMessage,
  MacRequest,
  parseMacElement,
  parseMacWatchAnswer,
  parseMacWatched,
  watchedKeys,
} from './mac';
import { PersonComputerRequest } from './schemas';

/** A 1x1 PNG. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

describe('the Mac’s picture for a server elsewhere', () => {
  /** Stands in for macOS's tools: a JPEG of `bytes[quality]` bytes for each quality tried. */
  const fake = (bytes: Record<number, number>, tried: number[]) => ({
    capture: (file: string) => writeFile(file, PNG),
    toJpeg: async (_file: string, _size: unknown, out: string, quality: number) => {
      tried.push(quality);
      await writeFile(out, Buffer.alloc(bytes[quality] ?? 0, 1));
    },
  });

  it('sends JPEG, and takes a busy screen again at lower quality to stay under the limit', async () => {
    const tried: number[] = [];
    const small = await jpegShot(fake({ 70: 30, 45: 10 }, tried), 100)({ width: 8, height: 5 });
    expect(small.mimeType).toBe('image/jpeg');
    expect(tried).toEqual([70]);

    tried.length = 0;
    const busy = await jpegShot(fake({ 70: 300, 45: 60 }, tried), 100)({ width: 8, height: 5 });
    expect(Buffer.from(busy.data, 'base64')).toHaveLength(60);
    expect(tried).toEqual([70, 45]);
  });

  it('does not send a picture too large even so: the socket would close on it', async () => {
    await expect(jpegShot(fake({ 70: 300, 45: 300 }, []), 100)({ width: 8, height: 5 })).rejects.toThrow();
  });

  it.runIf(process.platform === 'darwin')('makes a JPEG of the asked size with macOS’s tool', async () => {
    // Only the capture is stood in for, so nothing on the screen is taken; the conversion is real.
    const shot = await jpegShot({ capture: (file) => writeFile(file, PNG) })({ width: 8, height: 5 });
    const jpeg = Buffer.from(shot.data, 'base64');
    expect(shot.mimeType).toBe('image/jpeg');
    expect(jpeg.subarray(0, 2).toString('hex')).toBe('ffd8');
  });
});

describe('what a server may ask of a Mac', () => {
  it('takes the known requests within their limits, and nothing else', () => {
    expect(MacRequest.safeParse({ op: 'click', x: 1, y: 2, button: 'left', count: 1 }).success).toBe(true);
    expect(MacRequest.safeParse({ op: 'click', x: -1, y: 2, button: 'left', count: 1 }).success).toBe(false);
    expect(MacRequest.safeParse({ op: 'key', code: 1, modifiers: ['command'] }).success).toBe(true);
    expect(MacRequest.safeParse({ op: 'key', code: 1, modifiers: ['hyper'] }).success).toBe(false);
    // Where the keyboard was when the person was asked goes along, and is kept for the helper.
    const keyed = MacRequest.safeParse({ op: 'key', code: 36, modifiers: [], focus: 812 });
    expect(keyed.success && keyed.data).toMatchObject({ focus: 812 });
    expect(MacRequest.safeParse({ op: 'type', text: 'ls', focus: 0 }).success).toBe(false);
    expect(MacRequest.safeParse({ op: 'focus' }).success).toBe(true);
    expect(MacRequest.safeParse({ op: 'shell', command: 'ls' }).success).toBe(false);
    expect(MacRequest.safeParse({ op: 'type', text: '' }).success).toBe(false);
  });

  it('opens only the three privacy lists by name, never an address the server gives', () => {
    expect(MacRequest.safeParse({ op: 'request', pane: 'screen' }).success).toBe(true);
    expect(MacRequest.safeParse({ op: 'request', pane: 'accessibility' }).success).toBe(true);
    expect(MacRequest.safeParse({ op: 'request', pane: 'input' }).success).toBe(true);
    expect(PersonComputerRequest.safeParse({ pane: 'input' }).success).toBe(true);
    expect(MacRequest.safeParse({ op: 'request', pane: 'x-apple.systempreferences:other' }).success).toBe(
      false,
    );
    // Without a pane it is the request older servers send.
    expect(MacRequest.parse({ op: 'request' })).toEqual({ op: 'request' });
  });
});

describe('the elements of a window', () => {
  it('lists, presses and fills by an id of one listing, within limits', () => {
    expect(MacRequest.safeParse({ op: 'elements' }).success).toBe(true);
    expect(MacRequest.safeParse({ op: 'elements', app: 'Calculator' }).success).toBe(true);
    expect(MacRequest.safeParse({ op: 'elements', app: '' }).success).toBe(false);
    expect(MacRequest.safeParse({ op: 'press', element: '12.34' }).success).toBe(true);
    expect(MacRequest.safeParse({ op: 'press', element: '../etc' }).success).toBe(false);
    expect(MacRequest.safeParse({ op: 'press', element: 12 }).success).toBe(false);
    expect(MacRequest.safeParse({ op: 'set_text', element: '1.2', text: '' }).success).toBe(true);
    expect(MacRequest.safeParse({ op: 'set_text', element: '1.2', text: 'x'.repeat(5001) }).success).toBe(
      false,
    );
    expect(MacRequest.safeParse({ op: 'set_text', text: 'x' }).success).toBe(false);
  });

  it('needs the use the person allowed, as every step that touches the screen does', () => {
    for (const op of ['elements', 'press', 'set_text'] as const) expect(MAC_TOUCHES.has(op)).toBe(true);
  });

  it('keeps what a helper says to its limits and drops what is not an element', () => {
    const full = {
      id: '1.2',
      role: 'Button',
      label: 'OK',
      value: 'v'.repeat(500),
      x: 1,
      y: 2,
      width: 3,
      height: 4,
    };
    expect(parseMacElement(full)).toMatchObject({ id: '1.2', enabled: true, action: null });
    expect(parseMacElement(full)!.value).toHaveLength(200);
    expect(parseMacElement({ ...full, action: 'edit', enabled: false })).toMatchObject({
      action: 'edit',
      enabled: false,
    });
    expect(parseMacElement({ ...full, action: 'rm' })!.action).toBeNull();
    expect(parseMacElement({ ...full, id: 'x' })).toBeNull();
    expect(parseMacElement({ ...full, x: 'left' })).toBeNull();
    expect(parseMacElement(null)).toBeNull();
  });
});

describe('what a server tells the desktop app about its pointer', () => {
  it('takes one or two points and a bot, or the end, and nothing more', () => {
    const point = { x: 1, y: 2 };
    expect(MacAimMessage.safeParse({ type: 'aim', bot: 'B', points: [point] }).success).toBe(true);
    expect(MacAimMessage.safeParse({ type: 'aim', bot: 'B', points: [point, point] }).success).toBe(true);
    expect(MacAimMessage.safeParse({ type: 'end' }).success).toBe(true);
    expect(MacAimMessage.safeParse({ type: 'aim', bot: 'B', points: [] }).success).toBe(false);
    expect(MacAimMessage.safeParse({ type: 'aim', bot: 'B', points: [point, point, point] }).success).toBe(
      false,
    );
    expect(MacAimMessage.safeParse({ type: 'aim', bot: 'x'.repeat(201), points: [point] }).success).toBe(
      false,
    );
    expect(MacAimMessage.safeParse({ type: 'aim', bot: 'B', points: [{ x: 1e9, y: 0 }] }).success).toBe(
      false,
    );
    expect(MacAimMessage.safeParse({ type: 'aim', bot: 'B', points: [{ x: NaN, y: 0 }] }).success).toBe(
      false,
    );
    expect(MacAimMessage.safeParse({ type: 'aim', bot: 'B', points: [point], extra: 1 }).success).toBe(false);
    expect(MacAimMessage.safeParse({ type: 'run', command: 'ls' }).success).toBe(false);
  });
});

describe('writing down what the person does', () => {
  it('takes the three recording requests, with nothing to choose, and each needs the allowed use', () => {
    for (const op of ['watch_start', 'watch_read', 'watch_stop'] as const) {
      expect(MacRequest.safeParse({ op }).success).toBe(true);
      expect(MAC_TOUCHES.has(op)).toBe(true);
    }
    // What is recorded is whatever the person does: a server cannot ask for more, or for a place to send it.
    expect(MacRequest.parse({ op: 'watch_start', url: 'https://example.test' })).toEqual({
      op: 'watch_start',
    });
  });

  it('ends a recording before the use the person allowed ends', () => {
    // The desktop app's use ends after 15 minutes however busy.
    expect(MAC_WATCH_MAX_MS).toBeLessThan(15 * 60_000);
  });

  it('writes a key press the way the bots’ key tool takes it', () => {
    expect(watchedKeys(MAC_KEY_CODES.s!, ['shift', 'command'])).toBe('cmd+shift+s');
    expect(watchedKeys(MAC_KEY_CODES.return!, [])).toBe('return');
    expect(watchedKeys(MAC_KEY_CODES.tab!, ['control', 'option'])).toBe('ctrl+alt+tab');
    expect(watchedKeys(999, [])).toBeNull();
  });

  it('tidies a step, and never keeps text typed into a password field', () => {
    const place = { app: 'TextEdit', window: 'Untitled', role: 'Button', label: 'Save' };
    expect(parseMacWatched({ kind: 'click', button: 'right', count: 2, ...place })).toEqual({
      kind: 'click',
      button: 'right',
      count: 2,
      place,
    });
    expect(parseMacWatched({ kind: 'click', count: 9, ...place })).toMatchObject({
      button: 'left',
      count: 3,
    });
    expect(parseMacWatched({ kind: 'type', secret: true, text: 'hunter2', ...place })).toEqual({
      kind: 'type',
      secret: true,
      text: '',
      place,
    });
    expect(parseMacWatched({ kind: 'type', text: 'x'.repeat(MAC_WATCH_TEXT + 50), ...place })).toMatchObject({
      secret: false,
      text: 'x'.repeat(MAC_WATCH_TEXT),
    });
    expect(parseMacWatched({ kind: 'scroll', direction: 'down', ...place })).toMatchObject({
      direction: 'down',
    });
    expect(parseMacWatched({ kind: 'scroll', direction: 'sideways', ...place })).toBeNull();
    expect(
      parseMacWatched({ kind: 'key', code: MAC_KEY_CODES.s!, modifiers: ['command'], ...place }),
    ).toMatchObject({
      keys: 'cmd+s',
    });
    expect(parseMacWatched({ kind: 'key', code: 999, modifiers: [], ...place })).toBeNull();
    expect(parseMacWatched({ kind: 'shell', ...place })).toBeNull();
    expect(parseMacWatched(null)).toBeNull();
    // A step with no words says only that it was an element.
    expect(parseMacWatched({ kind: 'drag' })).toEqual({
      kind: 'drag',
      place: { app: '', window: '', role: 'Element', label: '' },
    });
  });

  it('keeps an answer to the most steps a lesson holds, and drops what is not a step', () => {
    const steps = Array.from({ length: MAC_WATCH_STEPS + 20 }, () => ({ kind: 'drag', app: 'A' }));
    const r = parseMacWatchAnswer({ steps: [{ kind: 'nope' }, ...steps], recording: true, full: false });
    expect(r.steps).toHaveLength(MAC_WATCH_STEPS);
    expect(r).toMatchObject({ recording: true, full: false });
    expect(parseMacWatchAnswer({})).toEqual({ steps: [], recording: false, full: false });
  });
});

describe('ports in a server’s output', () => {
  it('finds the local ports a dev server names, once each, and none below 1024', () => {
    expect(
      portsIn(
        '\u001b[32m➜\u001b[0m  Local:   http://localhost:5173/\n  Network: http://0.0.0.0:5173\nAPI on 127.0.0.1:8000 and [::1]:4000; db at localhost:543',
      ),
    ).toEqual([5173, 8000, 4000]);
    expect(portsIn('listening at https://example.com:8443')).toEqual([]);
  });
});
