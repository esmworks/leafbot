import { describe, expect, it } from 'vitest';
import { MAC_KEY_CODES, parseMacElement } from '@leafbot/shared/mac';
import {
  type Cua,
  type CuaResult,
  createLinuxComputer,
  frontWindow,
  linuxKey,
  pngSize,
  roleName,
  screenSizeOf,
  windowsOf,
} from './linux-computer';

/** A PNG header of `width` x `height`: all the helper reads of a picture. */
function png(width: number, height: number): string {
  const b = Buffer.alloc(32);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12);
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  return b.toString('base64');
}

const ok = (structured: unknown, extra: Partial<CuaResult> = {}): CuaResult => ({
  structured,
  text: '',
  images: [],
  isError: false,
  ...extra,
});
const bad = (text: string): CuaResult => ({ structured: null, text, images: [], isError: true });

/** A driver that records its calls and answers from `answers` by tool name. */
function fake(answers: Record<string, (args: Record<string, unknown>) => CuaResult>) {
  const calls: { tool: string; args: Record<string, unknown> }[] = [];
  const cua: Cua = {
    async call(tool, args) {
      calls.push({ tool, args });
      const answer = answers[tool];
      return answer ? answer(args) : bad(`no ${tool}`);
    },
  };
  return { cua, calls };
}

const SCREEN = ok({ width: 1920, height: 1080, scale_factor: 1 });

const computer = (answers: Parameters<typeof fake>[0], session: string | undefined = 'x11') => {
  const f = fake({ get_screen_size: () => SCREEN, ...answers });
  return { ...f, c: createLinuxComputer({ cua: f.cua, session, ancestors: [100], now: () => 0 }) };
};

describe('keys', () => {
  it('names the driver’s keys from a macOS key code', () => {
    expect(linuxKey({ code: MAC_KEY_CODES.return!, modifiers: [] })).toEqual({ key: 'enter', modifiers: [] });
    expect(linuxKey({ code: MAC_KEY_CODES.page_down!, modifiers: ['shift'] })).toEqual({
      key: 'pagedown',
      modifiers: ['shift'],
    });
    expect(linuxKey({ code: MAC_KEY_CODES.minus!, modifiers: [] })?.key).toBe('-');
    expect(linuxKey({ code: MAC_KEY_CODES.c!, modifiers: ['control'] })).toEqual({
      key: 'c',
      modifiers: ['ctrl'],
    });
  });

  it('keeps cmd as Super, as on Windows, and drops fn', () => {
    expect(linuxKey({ code: MAC_KEY_CODES.d!, modifiers: ['command', 'fn', 'option'] })).toEqual({
      key: 'd',
      modifiers: ['super', 'alt'],
    });
  });

  it('refuses a code or modifier it has no twin for', () => {
    expect(linuxKey({ code: 999, modifiers: [] })).toBeNull();
    expect(linuxKey({ code: 0, modifiers: ['hyper'] })).toBeNull();
  });
});

describe('reading the driver’s answers', () => {
  it('reads the screen size from structure, a nested size or text', () => {
    expect(screenSizeOf(ok({ width: 800, height: 600 }))).toEqual({ width: 800, height: 600 });
    expect(screenSizeOf(ok({ size: { width: 800, height: 600 } }))).toEqual({ width: 800, height: 600 });
    expect(screenSizeOf(ok(null, { text: 'main display 1366 x 768 points, scale 1.0' }))).toEqual({
      width: 1366,
      height: 768,
    });
    expect(screenSizeOf(ok({ nothing: true }))).toBeNull();
  });

  it('reads a PNG size from its header', () => {
    expect(pngSize(png(1280, 720))).toEqual({ width: 1280, height: 720 });
    expect(pngSize(Buffer.from('not a picture at all, really').toString('base64'))).toBeNull();
  });

  it('picks the frontmost window by z_index, not by order, and skips Leaf Bot’s own', () => {
    const windows = windowsOf(
      ok({
        windows: [
          { window_id: 1, pid: 10, app_name: 'Files', title: 'Home', z_index: 5, is_on_screen: true },
          { window_id: 2, pid: 100, app_name: 'Leaf Bot', title: 'Leaf Bot', z_index: 9, is_on_screen: true },
          { window_id: 3, pid: 11, app_name: 'Editor', title: 'notes.txt', z_index: 7, is_on_screen: true },
          { window_id: 4, pid: 12, app_name: 'Hidden', title: 'x', z_index: 99, is_on_screen: false },
        ],
      }),
    );
    expect(windows.map((w) => w.windowId)).toEqual([1, 2, 3]);
    expect(frontWindow(windows, new Set([100]))?.windowId).toBe(3);
    expect(frontWindow(windows, new Set([100]), 'files')?.windowId).toBe(1);
    expect(frontWindow(windows, new Set([100]), 'nothing')).toBeNull();
  });

  it('says a role the way the other helpers do', () => {
    expect(roleName('push button')).toBe('PushButton');
    expect(roleName('')).toBe('Element');
  });
});

describe('status', () => {
  it('has no permission to ask for and gives the screen’s size', async () => {
    const { c } = computer({});
    expect(await c.handle({ op: 'status' })).toEqual({
      ok: true,
      accessibility: true,
      screen: true,
      width: 1920,
      height: 1080,
      os: 'linux',
    });
    expect(await c.handle({ op: 'request' })).toMatchObject({ ok: true, os: 'linux' });
  });

  it('answers wayland, driving nothing, under Wayland', async () => {
    const { c, calls } = computer({}, 'wayland');
    expect(await c.handle({ op: 'status' })).toEqual({ ok: false, error: 'wayland' });
    expect(await c.handle({ op: 'click', x: 1, y: 1, button: 'left', count: 1 })).toEqual({
      ok: false,
      error: 'wayland',
    });
    expect(await c.handle({ op: 'elements' })).toEqual({ ok: false, error: 'wayland' });
    expect(calls).toEqual([]);
  });

  it('fails when the driver gives no size', async () => {
    const { c } = computer({ get_screen_size: () => bad('driver ended') });
    expect(await c.handle({ op: 'status' })).toEqual({ ok: false, error: 'failed' });
  });
});

describe('the picture and the pointer', () => {
  const shot = (w: number, h: number) => ok(null, { images: [{ data: png(w, h), mimeType: 'image/png' }] });

  it('asks for a picture no larger than the one wanted and gives it back as PNG', async () => {
    const { c, calls } = computer({ get_desktop_state: () => shot(1280, 720) });
    const r = await c.handle({ op: 'shot', width: 1280, height: 720 });
    expect(r).toMatchObject({ ok: true, mimeType: 'image/png' });
    expect(calls.find((x) => x.tool === 'get_desktop_state')?.args).toEqual({ max_image_dimension: 1280 });
  });

  it('turns a point of the screen into one of the last picture, where the driver counts', async () => {
    const { c, calls } = computer({ get_desktop_state: () => shot(960, 540), click: () => ok({}) });
    await c.handle({ op: 'shot', width: 960, height: 540 });
    expect(await c.handle({ op: 'click', x: 1920, y: 1080, button: 'right', count: 2 })).toEqual({
      ok: true,
    });
    expect(calls.find((x) => x.tool === 'click')?.args).toMatchObject({
      x: 960,
      y: 540,
      button: 'right',
      count: 2,
      scope: 'desktop',
      coordinate_frame: 'desktop',
    });
  });

  it('takes a picture at full size first when a click comes before any picture', async () => {
    const { c, calls } = computer({ get_desktop_state: () => shot(1920, 1080), click: () => ok({}) });
    await c.handle({ op: 'click', x: 10, y: 20, button: 'left', count: 1 });
    expect(calls.find((x) => x.tool === 'get_desktop_state')?.args).toEqual({ max_image_dimension: 0 });
    expect(calls.find((x) => x.tool === 'click')?.args).toMatchObject({ x: 10, y: 20 });
  });

  it('drags between two points', async () => {
    const { c, calls } = computer({ get_desktop_state: () => shot(1920, 1080), drag: () => ok({}) });
    await c.handle({ op: 'drag', fromX: 1, fromY: 2, toX: 30, toY: 40 });
    expect(calls.find((x) => x.tool === 'drag')?.args).toMatchObject({
      from_x: 1,
      from_y: 2,
      to_x: 30,
      to_y: 40,
    });
  });

  it('scrolls up and left for positive steps, and down and right for negative', async () => {
    const { c, calls } = computer({ get_desktop_state: () => shot(1920, 1080), scroll: () => ok({}) });
    await c.handle({ op: 'scroll', x: 5, y: 6, dx: -2, dy: 3 });
    const scrolls = calls.filter((x) => x.tool === 'scroll').map((x) => [x.args.direction, x.args.amount]);
    expect(scrolls).toEqual([
      ['up', 3],
      ['right', 2],
    ]);
  });

  it('types a line break as the Enter key', async () => {
    const { c, calls } = computer({ type_text: () => ok({}), press_key: () => ok({}) });
    await c.handle({ op: 'type', text: 'ab\ncd' });
    expect(
      calls.filter((x) => x.tool !== 'get_screen_size').map((x) => [x.tool, x.args.text ?? x.args.key]),
    ).toEqual([
      ['type_text', 'ab'],
      ['press_key', 'enter'],
      ['type_text', 'cd'],
    ]);
  });

  it('presses a key with its modifiers, and refuses a key it does not know', async () => {
    const { c, calls } = computer({ press_key: () => ok({}) });
    expect(await c.handle({ op: 'key', code: MAC_KEY_CODES.s!, modifiers: ['control'] })).toEqual({
      ok: true,
    });
    expect(calls.find((x) => x.tool === 'press_key')?.args).toMatchObject({ key: 's', modifiers: ['ctrl'] });
    expect(await c.handle({ op: 'key', code: 999, modifiers: [] })).toEqual({
      ok: false,
      error: 'badRequest',
    });
  });

  it('fails a step the driver refuses, and does not know the Mac-only ops', async () => {
    const { c } = computer({ press_key: () => bad('wm_chord_unavailable') });
    expect(await c.handle({ op: 'key', code: MAC_KEY_CODES.tab!, modifiers: ['option'] })).toEqual({
      ok: false,
      error: 'failed',
    });
    expect(await c.handle({ op: 'watch_start' })).toEqual({ ok: false, error: 'failed' });
    expect(await c.handle({ op: 'nope' } as never)).toEqual({ ok: false, error: 'badRequest' });
  });
});

describe('elements', () => {
  const windows = ok({
    windows: [
      { window_id: 7, pid: 10, app_name: 'Settings', title: 'Network', z_index: 3, is_on_screen: true },
      { window_id: 8, pid: 100, app_name: 'Leaf Bot', title: 'Leaf Bot', z_index: 4, is_on_screen: true },
    ],
  });
  const frame = (x: number) => ({ x, y: 10, w: 80, h: 20 });
  const state = ok({
    elements: [
      {
        element_token: 's1:1',
        role: 'push button',
        label: 'Apply',
        actions: ['click'],
        enabled: true,
        frame: frame(10),
      },
      {
        element_token: 's1:2',
        role: 'entry',
        label: 'Name',
        value: 'home',
        actions: [],
        enabled: true,
        frame: frame(100),
      },
      {
        element_token: 's1:3',
        role: 'password text',
        label: 'Password',
        value: 'hunter2',
        actions: [],
        enabled: true,
        frame: frame(200),
      },
      {
        element_token: 's1:4',
        role: 'push button',
        label: 'Off',
        actions: ['click'],
        enabled: false,
        frame: frame(300),
      },
      { element_token: 's1:5', role: 'filler', label: '', actions: [], enabled: true, frame: frame(400) },
      {
        element_token: 's1:6',
        role: 'push button',
        label: 'Hidden',
        actions: ['click'],
        enabled: true,
        frame: null,
      },
      { role: 'label', label: 'Wi-Fi is on', actions: [], enabled: true, frame: frame(500) },
    ],
  });

  const listed = () =>
    computer({
      list_windows: () => windows,
      get_window_state: () => state,
      click: () => ok({}),
      set_value: () => ok({}),
    });

  it('lists the front window of someone else, with ids and the shape the server reads', async () => {
    const { c, calls } = listed();
    const r = await c.handle({ op: 'elements' });
    expect(r).toMatchObject({ ok: true, app: 'Settings', window: 'Network', truncated: false });
    expect(calls.find((x) => x.tool === 'get_window_state')?.args).toMatchObject({ pid: 10, window_id: 7 });
    const elements = (r.elements as unknown[]).map(parseMacElement);
    expect(elements.every((e) => e !== null)).toBe(true);
    expect(elements.map((e) => [e!.id, e!.role, e!.label, e!.action, e!.enabled])).toEqual([
      ['1.0', 'PushButton', 'Apply', 'press', true],
      ['1.1', 'Entry', 'Name', 'edit', true],
      ['1.2', 'PasswordText', '', null, true],
      ['1.3', 'PushButton', 'Off', 'press', false],
    ]);
    expect(r.texts).toEqual(['Wi-Fi is on']);
  });

  it('never lists a password’s value or name', async () => {
    const { c } = listed();
    const r = await c.handle({ op: 'elements' });
    expect(JSON.stringify(r)).not.toContain('hunter2');
  });

  it('presses and fills by id with the driver’s tokens', async () => {
    const { c, calls } = listed();
    await c.handle({ op: 'elements' });
    expect(await c.handle({ op: 'press', element: '1.0' })).toEqual({ ok: true });
    expect(calls.find((x) => x.tool === 'click')?.args).toEqual({ element_token: 's1:1' });
    expect(await c.handle({ op: 'set_text', element: '1.1', text: 'work' })).toEqual({ ok: true });
    expect(calls.find((x) => x.tool === 'set_value')?.args).toEqual({ element_token: 's1:2', value: 'work' });
  });

  it('refuses a password field, a field that takes no text, a dimmed element and an element with no action', async () => {
    const { c } = listed();
    await c.handle({ op: 'elements' });
    expect(await c.handle({ op: 'set_text', element: '1.2', text: 'x' })).toEqual({
      ok: false,
      error: 'secure',
    });
    expect(await c.handle({ op: 'press', element: '1.2' })).toEqual({ ok: false, error: 'secure' });
    expect(await c.handle({ op: 'set_text', element: '1.0', text: 'x' })).toEqual({
      ok: false,
      error: 'notEditable',
    });
    expect(await c.handle({ op: 'press', element: '1.3' })).toEqual({ ok: false, error: 'disabled' });
    expect(await c.handle({ op: 'press', element: '1.1' })).toEqual({ ok: false, error: 'noAction' });
  });

  it('makes the ids of an older listing stale', async () => {
    const { c } = listed();
    await c.handle({ op: 'elements' });
    await c.handle({ op: 'elements' });
    expect(await c.handle({ op: 'press', element: '1.0' })).toEqual({ ok: false, error: 'stale' });
    expect(await c.handle({ op: 'press', element: '2.0' })).toEqual({ ok: true });
    expect(await c.handle({ op: 'press', element: '9.9' })).toEqual({ ok: false, error: 'stale' });
  });

  it('says stale when the driver lost the token (its idle session ended)', async () => {
    const f = computer({
      list_windows: () => windows,
      get_window_state: () => state,
      click: () => bad('stale_element_token: snapshot again'),
    });
    await f.c.handle({ op: 'elements' });
    expect(await f.c.handle({ op: 'press', element: '1.0' })).toEqual({ ok: false, error: 'stale' });
  });

  it('says noWindow when only Leaf Bot’s own window is there, or the app has none', async () => {
    const only = computer({
      list_windows: () => ok({ windows: [windowsOfOwn()] }),
    });
    expect(await only.c.handle({ op: 'elements' })).toEqual({ ok: false, error: 'noWindow' });
    const { c } = listed();
    expect(await c.handle({ op: 'elements', app: 'Calculator' })).toEqual({ ok: false, error: 'noWindow' });
  });

  it('marks a listing cut at its limit', async () => {
    const many = ok({
      truncated: true,
      elements: [
        { element_token: 's:1', role: 'push button', label: 'A', actions: ['click'], frame: frame(1) },
      ],
    });
    const { c } = computer({ list_windows: () => windows, get_window_state: () => many });
    expect(await c.handle({ op: 'elements' })).toMatchObject({ ok: true, truncated: true });
  });
});

function windowsOfOwn() {
  return { window_id: 8, pid: 100, app_name: 'Leaf Bot', title: 'Leaf Bot', z_index: 4, is_on_screen: true };
}
