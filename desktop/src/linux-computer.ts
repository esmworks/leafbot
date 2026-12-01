/**
 * The person's own Linux computer for bots: the helper's requests (the ones of `MacRequest`, see
 * shared/src/mac.ts) turned into calls of the cua-driver, a program that sees the screen, lists a
 * window's accessibility elements and sends input on X11. This module holds only the translation, so
 * it is tested against a fake driver; the process that talks to the real one is `linux-helper.ts`.
 *
 * The driver's own documentation does not spell out every answer's field names, so answers are
 * read loosely: the structured part first, then JSON in the text, and the places a field is known to
 * live.
 */
import {
  MAC_ELEMENTS_MAX,
  MAC_KEY_CODES,
  MAC_TEXT_CHARS,
  MAC_TEXTS_MAX,
  type MacElement,
  type MacRequest,
} from '@leafbot/shared/mac';

/** What one tool call of the driver gives back (an MCP tool result, tidied). */
export interface CuaResult {
  structured: unknown;
  text: string;
  images: { data: string; mimeType: string }[];
  isError: boolean;
}

/** The driver, as the translation uses it. */
export interface Cua {
  call(tool: string, args: Record<string, unknown>): Promise<CuaResult>;
}

/**
 * Every request a helper may get: the ones of `MacRequest`, and `shot`, which the Windows and Linux
 * helpers answer with the picture itself. A new request in `MacRequest` fails to compile here until
 * it is handled.
 */
export type LinuxRequest = MacRequest | { op: 'shot'; width: number; height: number };

/** The answer to one request: `ok` and its fields, or `ok: false` with a code `failureOf` knows. */
export type Answer = Record<string, unknown>;

/** Key names of the driver, by the macOS key code a request carries. */
const KEY_NAMES: Record<string, string> = {
  return: 'enter',
  page_up: 'pageup',
  page_down: 'pagedown',
  minus: '-',
  equal: '=',
  bracketleft: '[',
  bracketright: ']',
  backslash: '\\',
  semicolon: ';',
  apostrophe: "'",
  comma: ',',
  period: '.',
  slash: '/',
  grave: '`',
};

const NAME_BY_CODE = new Map(Object.entries(MAC_KEY_CODES).map(([name, code]) => [code, name]));

/**
 * Modifiers on Linux, as on Windows: a bot's `ctrl` is Control and `alt` is Alt; `cmd` is the Super
 * (Windows) key. Fn does not reach a Linux computer, so it is left out.
 */
const MODIFIER_NAMES: Record<string, string | null> = {
  command: 'super',
  control: 'ctrl',
  option: 'alt',
  shift: 'shift',
  fn: null,
};

/** A key request in the driver's words; null for a code or modifier with no twin. */
export function linuxKey(req: { code: number; modifiers: readonly string[] }): {
  key: string;
  modifiers: string[];
} | null {
  const name = NAME_BY_CODE.get(req.code);
  if (!name) return null;
  const modifiers: string[] = [];
  for (const m of req.modifiers) {
    const mapped = MODIFIER_NAMES[m];
    if (mapped === undefined) return null;
    if (mapped !== null && !modifiers.includes(mapped)) modifiers.push(mapped);
  }
  return { key: KEY_NAMES[name] ?? name, modifiers };
}

/** The JSON a result carries: its structured part, else the text if that is JSON, else null. */
export function payloadOf(r: CuaResult): unknown {
  if (r.structured !== undefined && r.structured !== null) return r.structured;
  try {
    return JSON.parse(r.text);
  } catch {
    return null;
  }
}

/** A field of a payload by any of `names`, looking one level down into the common wrappers too. */
function field(payload: unknown, ...names: string[]): unknown {
  if (!payload || typeof payload !== 'object') return undefined;
  const o = payload as Record<string, unknown>;
  for (const n of names) if (o[n] !== undefined) return o[n];
  for (const wrap of ['result', 'data', 'structuredContent']) {
    const inner = o[wrap];
    if (inner && typeof inner === 'object' && !Array.isArray(inner)) {
      const found = field(inner, ...names);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** The size of the main screen in points, from `get_screen_size`'s answer. */
export function screenSizeOf(r: CuaResult): { width: number; height: number } | null {
  const p = payloadOf(r);
  const nested = field(p, 'size', 'screen', 'logical_size');
  for (const source of [p, nested]) {
    const width = num(field(source, 'width', 'logical_width', 'w'));
    const height = num(field(source, 'height', 'logical_height', 'h'));
    if (width && height) return { width: Math.round(width), height: Math.round(height) };
  }
  const m = /(\d{3,5})\s*[x×]\s*(\d{3,5})/.exec(r.text);
  return m ? { width: Number(m[1]), height: Number(m[2]) } : null;
}

/** The width and height of a PNG, read from its header; null for anything else. */
export function pngSize(base64: string): { width: number; height: number } | null {
  const head = Buffer.from(base64.slice(0, 44), 'base64');
  if (head.length < 24 || head.readUInt32BE(0) !== 0x89504e47) return null;
  return { width: head.readUInt32BE(16), height: head.readUInt32BE(20) };
}

/** One window of `list_windows`, as the helper needs it. */
interface CuaWindow {
  windowId: number;
  pid: number;
  app: string;
  title: string;
  z: number;
}

/** The windows a `list_windows` answer holds that are on screen. */
export function windowsOf(r: CuaResult): CuaWindow[] {
  const p = payloadOf(r);
  const list = Array.isArray(p) ? p : field(p, 'windows');
  const windows: CuaWindow[] = [];
  for (const raw of Array.isArray(list) ? list : []) {
    if (!raw || typeof raw !== 'object') continue;
    const w = raw as Record<string, unknown>;
    const windowId = num(w.window_id);
    const pid = num(w.pid);
    if (windowId === null || pid === null || w.is_on_screen === false) continue;
    windows.push({
      windowId,
      pid,
      app: str(w.app_name),
      title: str(w.title),
      z: num(w.z_index) ?? -1,
    });
  }
  return windows;
}

/**
 * The window a listing is about: the frontmost on screen (the highest `z_index`, never the order of
 * the list), or the frontmost of the app named. Leaf Bot's own windows (`own`, the pids of this
 * helper's ancestors) are not the person's work, so they are skipped.
 */
export function frontWindow(
  windows: readonly CuaWindow[],
  own: ReadonlySet<number>,
  app?: string,
): CuaWindow | null {
  const wanted = app?.toLowerCase();
  let best: CuaWindow | null = null;
  for (const w of windows) {
    if (own.has(w.pid)) continue;
    if (wanted && !w.app.toLowerCase().includes(wanted) && !w.title.toLowerCase().includes(wanted)) continue;
    if (!best || w.z > best.z) best = w;
  }
  return best;
}

/** One element of `get_window_state`, as AT-SPI describes it. */
interface CuaElement {
  token: string;
  role: string;
  label: string;
  value: string;
  enabled: boolean;
  actions: string[];
  frame: { x: number; y: number; width: number; height: number } | null;
}

export function elementsOf(r: CuaResult): { elements: CuaElement[]; truncated: boolean } {
  const p = payloadOf(r);
  const list = field(p, 'elements');
  const elements: CuaElement[] = [];
  for (const raw of Array.isArray(list) ? list : []) {
    if (!raw || typeof raw !== 'object') continue;
    const e = raw as Record<string, unknown>;
    const f = e.frame && typeof e.frame === 'object' ? (e.frame as Record<string, unknown>) : null;
    const x = num(f?.x);
    const y = num(f?.y);
    const width = num(f?.w ?? f?.width);
    const height = num(f?.h ?? f?.height);
    elements.push({
      token: str(e.element_token),
      role: str(e.role),
      label: str(e.label),
      value: str(e.value),
      enabled: e.enabled !== false,
      actions: Array.isArray(e.actions) ? e.actions.filter((a): a is string => typeof a === 'string') : [],
      frame: x !== null && y !== null && width !== null && height !== null ? { x, y, width, height } : null,
    });
  }
  return { elements, truncated: field(p, 'truncated') === true };
}

/** The roles that take typed text (AT-SPI names, lower case). */
const EDIT_ROLE = /^(text|entry|text entry|edit|textbox|text box|search box|spin button|terminal)$/;
const SECRET_ROLE = /password/;
/** Roles that only show words: the window's texts, not elements to act on. */
const TEXT_ROLE = /^(label|static|heading|paragraph|caption)$/;

/** `push button` as `PushButton`: the role the way the other helpers say it. */
export function roleName(role: string): string {
  const words = role
    .trim()
    .split(/[\s_-]+/)
    .filter(Boolean);
  return words.map((w) => w[0]!.toUpperCase() + w.slice(1)).join('') || 'Element';
}

/** What the last listing held, by id: what a later press or text needs to know and to ask the driver. */
interface Listed {
  token: string;
  action: MacElement['action'];
  enabled: boolean;
  secure: boolean;
}

/** The words of an error that mean the element token is no longer good. */
const STALE = /stale|expired|unknown (element|token)|invalid (element|token)|no such element/i;

export interface LinuxComputerOptions {
  cua: Cua;
  /** `XDG_SESSION_TYPE` and the like: only an X11 session is driven. */
  session: string | undefined;
  /** The processes this helper runs under: their windows are Leaf Bot's own. */
  ancestors: readonly number[];
  /** Asked to the clock so a test need not wait. */
  now?: () => number;
}

/** How long a screen size is kept: a step asks for it each time, and it rarely changes. */
const SIZE_MS = 5000;

/** The longest one scroll or type of the driver takes at once. */
const SCROLL_MAX = 50;

export function createLinuxComputer(o: LinuxComputerOptions) {
  const { cua } = o;
  const own = new Set(o.ancestors);
  const now = o.now ?? Date.now;
  let size: { width: number; height: number; at: number } | null = null;
  /** The last picture's size in the pixels of the driver's desktop scope, to scale points into. */
  let capture: { width: number; height: number } | null = null;
  let snapshot = 0;
  let listed = new Map<string, Listed>();

  const wayland = () => (o.session ?? '').toLowerCase() === 'wayland';

  const fail = (error: string): Answer => ({ ok: false, error });
  /** The compiler checks that no request is left unhandled; a request from outside is `badRequest`. */
  const unknownOp = (_: never): Answer => fail('badRequest');

  /** A failed call as an answer: the element's token gone is `stale`, the rest is `failed`. */
  const failed = (r: CuaResult): Answer => fail(STALE.test(r.text) ? 'stale' : 'failed');

  async function screenSize() {
    if (size && now() - size.at < SIZE_MS) return size;
    const r = await cua.call('get_screen_size', {});
    const s = r.isError ? null : screenSizeOf(r);
    if (!s) return null;
    size = { ...s, at: now() };
    return size;
  }

  /** A picture of the desktop: of at most `max` pixels on its long edge, or as it is when 0. */
  async function desktop(max: number) {
    const r = await cua.call('get_desktop_state', { max_image_dimension: max });
    const image = r.images[0];
    if (r.isError || !image) return null;
    capture = pngSize(image.data);
    return image;
  }

  /** A point of the screen in the pixels of the last picture, which is where the driver counts. */
  async function place(x: number, y: number): Promise<{ x: number; y: number } | null> {
    const s = await screenSize();
    if (!s) return null;
    if (!capture && !(await desktop(0))) return null;
    const c = capture ?? s;
    return { x: Math.round((x * c.width) / s.width), y: Math.round((y * c.height) / s.height) };
  }

  const DESKTOP = { scope: 'desktop', coordinate_frame: 'desktop', delivery_mode: 'foreground' } as const;

  async function status(): Promise<Answer> {
    if (wayland()) return fail('wayland');
    const s = await screenSize();
    if (!s) return fail('failed');
    // Nothing on Linux asks the person for a permission: the driver sees and types by X11 itself.
    return { ok: true, accessibility: true, screen: true, width: s.width, height: s.height, os: 'linux' };
  }

  async function shot(req: { width: number; height: number }): Promise<Answer> {
    const image = await desktop(Math.max(req.width, req.height));
    if (!image) return fail('failed');
    return {
      ok: true,
      data: image.data,
      mimeType: image.mimeType === 'image/jpeg' ? 'image/jpeg' : 'image/png',
    };
  }

  async function type(text: string): Promise<Answer> {
    // The driver's text goes in as it is; a line break is the Enter key, which it does not type.
    const lines = text.split(/\r\n|\r|\n/);
    for (const [i, line] of lines.entries()) {
      if (i > 0) {
        const r = await cua.call('press_key', { key: 'enter', ...DESKTOP });
        if (r.isError) return failed(r);
      }
      if (line === '') continue;
      const r = await cua.call('type_text', { text: line, ...DESKTOP });
      if (r.isError) return failed(r);
    }
    return { ok: true };
  }

  async function elements(app?: string): Promise<Answer> {
    const listing = await cua.call('list_windows', {});
    if (listing.isError) return fail('failed');
    const window = frontWindow(windowsOf(listing), own, app);
    if (!window) return fail('noWindow');
    const r = await cua.call('get_window_state', {
      pid: window.pid,
      window_id: window.windowId,
      tree_format: 'elements',
      include_screenshot: false,
      max_elements: 1000,
      timeout_ms: 8000,
    });
    if (r.isError) return failed(r);
    const found = elementsOf(r);
    snapshot++;
    const next = new Map<string, Listed>();
    const out: MacElement[] = [];
    const texts: string[] = [];
    let truncated = found.truncated;
    for (const e of found.elements) {
      const role = e.role.toLowerCase().replace(/[_-]+/g, ' ');
      const secure = SECRET_ROLE.test(role);
      if (TEXT_ROLE.test(role) && !e.token) {
        const t = e.label.trim() || e.value.trim();
        if (t) texts.push(t.slice(0, MAC_TEXT_CHARS));
        continue;
      }
      if (!e.token || !e.frame || e.frame.width <= 0 || e.frame.height <= 0) continue;
      const action: MacElement['action'] = secure
        ? null
        : EDIT_ROLE.test(role)
          ? 'edit'
          : e.actions.length > 0
            ? 'press'
            : null;
      // An element with nothing to do on it is no use to a bot, except a password field, which is
      // listed so a bot knows to leave it to the person.
      if (action === null && !secure) continue;
      if (out.length >= MAC_ELEMENTS_MAX) {
        truncated = true;
        break;
      }
      const id = `${snapshot}.${out.length}`;
      next.set(id, { token: e.token, action, enabled: e.enabled, secure });
      out.push({
        id,
        role: roleName(e.role),
        // A password field says nothing of itself that could carry the password.
        label: secure ? '' : e.label.trim().slice(0, MAC_TEXT_CHARS),
        value: secure ? '' : e.value.slice(0, MAC_TEXT_CHARS),
        x: Math.round(e.frame.x),
        y: Math.round(e.frame.y),
        width: Math.round(e.frame.width),
        height: Math.round(e.frame.height),
        enabled: e.enabled,
        action,
      });
    }
    // A new listing forgets the old ids: they are stale from here on.
    listed = next;
    return {
      ok: true,
      app: window.app,
      window: window.title,
      elements: out,
      texts: texts.slice(0, MAC_TEXTS_MAX),
      truncated,
    };
  }

  async function press(id: string): Promise<Answer> {
    const e = listed.get(id);
    if (!e) return fail('stale');
    if (e.secure) return fail('secure');
    // A text field has nothing to press: the bot is told to click its centre and type.
    if (e.action !== 'press') return fail('noAction');
    if (!e.enabled) return fail('disabled');
    const r = await cua.call('click', { element_token: e.token });
    return r.isError ? failed(r) : { ok: true };
  }

  async function setText(id: string, text: string): Promise<Answer> {
    const e = listed.get(id);
    if (!e) return fail('stale');
    if (e.secure) return fail('secure');
    if (e.action !== 'edit') return fail('notEditable');
    if (!e.enabled) return fail('disabled');
    const r = await cua.call('set_value', { element_token: e.token, value: text });
    return r.isError ? failed(r) : { ok: true };
  }

  async function scroll(req: Extract<MacRequest, { op: 'scroll' }>): Promise<Answer> {
    const at = await place(req.x, req.y);
    if (!at) return fail('failed');
    // A positive dy is up and a positive dx is left, as the other helpers count.
    const steps: [string, number][] = [
      [req.dy > 0 ? 'up' : 'down', Math.abs(req.dy)],
      [req.dx > 0 ? 'left' : 'right', Math.abs(req.dx)],
    ];
    for (const [direction, amount] of steps) {
      if (amount === 0) continue;
      const r = await cua.call('scroll', {
        direction,
        by: 'line',
        amount: Math.min(SCROLL_MAX, amount),
        ...at,
        scope: 'desktop',
        delivery_mode: 'foreground',
      });
      if (r.isError) return failed(r);
    }
    return { ok: true };
  }

  async function handle(req: LinuxRequest): Promise<Answer> {
    try {
      switch (req.op) {
        case 'status':
        case 'request':
          return await status();
        case 'shot':
          if (wayland()) return fail('wayland');
          return await shot(req);
        case 'click': {
          if (wayland()) return fail('wayland');
          const at = await place(req.x, req.y);
          if (!at) return fail('failed');
          const r = await cua.call('click', {
            ...at,
            button: req.button,
            count: req.count,
            ...DESKTOP,
          });
          return r.isError ? failed(r) : { ok: true };
        }
        case 'drag': {
          if (wayland()) return fail('wayland');
          const from = await place(req.fromX, req.fromY);
          const to = await place(req.toX, req.toY);
          if (!from || !to) return fail('failed');
          const r = await cua.call('drag', {
            from_x: from.x,
            from_y: from.y,
            to_x: to.x,
            to_y: to.y,
            ...DESKTOP,
          });
          return r.isError ? failed(r) : { ok: true };
        }
        case 'scroll':
          if (wayland()) return fail('wayland');
          return await scroll(req);
        case 'type':
          if (wayland()) return fail('wayland');
          return await type(req.text);
        case 'key': {
          if (wayland()) return fail('wayland');
          const key = linuxKey(req);
          if (!key) return fail('badRequest');
          const r = await cua.call('press_key', {
            key: key.key,
            ...(key.modifiers.length > 0 && { modifiers: key.modifiers }),
            ...DESKTOP,
          });
          return r.isError ? failed(r) : { ok: true };
        }
        case 'elements':
          if (wayland()) return fail('wayland');
          return await elements(req.app);
        case 'press':
          return await press(req.element);
        case 'set_text':
          return await setText(req.element, req.text);
        // Writing down what the person does needs a hook into the whole input stack, which the
        // driver does not offer: a lesson cannot be taught on this system.
        case 'watch_start':
        case 'watch_read':
        case 'watch_stop':
          return fail('failed');
        // These never reach a helper: the desktop app answers them itself (the permission to use
        // the computer is asked there, commands run in its own jobs, the picture is `shot`).
        case 'begin':
        case 'screenshot':
        case 'where':
        case 'run':
        case 'stop':
        case 'jobs':
          return fail('badRequest');
        // The driver cannot say which process has the keyboard: a key asked about on a card goes
        // where the keyboard is, as before.
        case 'focus':
          return fail('badRequest');
        default:
          return unknownOp(req);
      }
    } catch {
      return fail('failed');
    }
  }

  return { handle };
}
