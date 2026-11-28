import { writeFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { jpegShot, MAC_TOUCHES, MacAimMessage, MacRequest, parseMacElement } from './mac';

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
    expect(MacRequest.safeParse({ op: 'shell', command: 'ls' }).success).toBe(false);
    expect(MacRequest.safeParse({ op: 'type', text: '' }).success).toBe(false);
  });

  it('opens only the two privacy lists by name, never an address the server gives', () => {
    expect(MacRequest.safeParse({ op: 'request', pane: 'screen' }).success).toBe(true);
    expect(MacRequest.safeParse({ op: 'request', pane: 'accessibility' }).success).toBe(true);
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
