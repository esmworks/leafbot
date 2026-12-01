import { type ChildProcessWithoutNullStreams, execFile, spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { z } from 'zod';
import { ComputerPermission } from './schemas.js';

/**
 * The person's own Mac, used by bots: the helper program that moves the mouse and types, the
 * screen's picture, and the requests a server sends to a desktop app that offers its Mac from
 * afar. The server and the desktop app both use this, so a request means the same on each side.
 */

const run = promisify(execFile);

/** Talks to the helper, or to a Mac across the network: one request at a time, one answer each. */
export interface MacDriver {
  send(req: Record<string, unknown>): Promise<Record<string, unknown>>;
  close(): void;
}

/**
 * The longest one request may take: typing a long text takes a few seconds; a helper that hangs
 * is stopped, so the Mac is not held by a step that never ends.
 */
export const MAC_REQUEST_MS = 30_000;

/** Starts the helper program and keeps it running until closed. */
export function helperDriver(
  path: string,
  timeoutMs = MAC_REQUEST_MS,
  args: string[] = [],
  /** Added to the environment the helper runs in (the Linux helper runs on the app's own Node). */
  env?: Record<string, string>,
): MacDriver {
  let child: ChildProcessWithoutNullStreams | null = null;
  let next = 1;
  const waiting = new Map<number, (r: Record<string, unknown>) => void>();
  let chain: Promise<unknown> = Promise.resolve();

  const start = () => {
    // No console window on Windows, where the helper is a PowerShell script.
    const c = spawn(path, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      ...(env && { env: { ...process.env, ...env } }),
    });
    createInterface({ input: c.stdout }).on('line', (line) => {
      try {
        const r = JSON.parse(line) as Record<string, unknown>;
        const done = waiting.get(Number(r.id));
        waiting.delete(Number(r.id));
        done?.(r);
      } catch {
        // Not an answer: ignored.
      }
    });
    c.stderr.resume();
    const fail = () => {
      for (const done of waiting.values()) done({ ok: false, error: 'failed' });
      waiting.clear();
      if (child === c) child = null;
    };
    c.on('exit', fail);
    c.on('error', fail);
    // Writing to a helper that has just ended fails here, not in the process that started it.
    c.stdin.on('error', fail);
    return c;
  };

  return {
    send(req) {
      const sent = chain.then(
        () =>
          new Promise<Record<string, unknown>>((resolve) => {
            const c = (child ??= start());
            const id = next++;
            const timer = setTimeout(() => {
              waiting.delete(id);
              resolve({ ok: false, error: 'failed' });
              c.kill();
            }, timeoutMs);
            waiting.set(id, (r) => {
              clearTimeout(timer);
              resolve(r);
            });
            c.stdin.write(`${JSON.stringify({ ...req, id })}\n`);
          }),
      );
      chain = sent.catch(() => undefined);
      return sent;
    },
    close() {
      child?.kill();
      child = null;
    },
  };
}

/** Takes a picture of the main screen into `file` (PNG), with the pointer in it. */
async function captureScreen(file: string): Promise<void> {
  await run('/usr/sbin/screencapture', ['-x', '-C', '-m', '-t', 'png', file]);
}

/** Scales a PNG in place to exactly `size`. */
async function scalePng(file: string, size: { width: number; height: number }): Promise<void> {
  await run('/usr/bin/sips', ['-z', String(size.height), String(size.width), file]);
}

/** Scales a PNG to exactly `size` and writes it to `out` as JPEG of `quality` (0–100). */
async function toJpeg(file: string, size: { width: number; height: number }, out: string, quality: number) {
  await run('/usr/bin/sips', [
    '-z',
    String(size.height),
    String(size.width),
    '-s',
    'format',
    'jpeg',
    '-s',
    'formatOptions',
    String(quality),
    file,
    '--out',
    out,
  ]);
}

/** A picture of the screen: base64 data and its type. */
export interface MacPicture {
  data: string;
  mimeType: 'image/png' | 'image/jpeg';
}

/** A picture of the main screen at `size`. */
export type MacShot = (size: { width: number; height: number }) => Promise<MacPicture>;

/** Takes the picture on this Mac as PNG, with macOS's own tools; `io` stands in for them in tests. */
export function localShot(
  io: {
    capture: (file: string) => Promise<void>;
    scale: (file: string, size: { width: number; height: number }) => Promise<void>;
  } = { capture: captureScreen, scale: scalePng },
): MacShot {
  return async (size) => {
    const dir = await mkdtemp(join(tmpdir(), 'leafbot-screen-'));
    const file = join(dir, 'screen.png');
    try {
      await io.capture(file);
      await io.scale(file, size);
      return { data: (await readFile(file)).toString('base64'), mimeType: 'image/png' };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };
}

/**
 * The most a picture sent across the network may be, as base64. The server's socket takes a
 * message of 1 MB at most and closes the connection on a larger one, so a picture stays well under.
 */
export const MAC_SHOT_MAX = 700_000;

/**
 * Takes the picture for a server elsewhere: JPEG, which the server turns any picture into for the
 * model anyway, a few times smaller than PNG. A busy screen that is still too large is taken again
 * at lower quality; one that is too large even so is not sent.
 */
export function jpegShot(
  stand: {
    capture?: (file: string) => Promise<void>;
    toJpeg?: (
      file: string,
      size: { width: number; height: number },
      out: string,
      quality: number,
    ) => Promise<void>;
  } = {},
  max = MAC_SHOT_MAX,
): MacShot {
  const io = { capture: captureScreen, toJpeg, ...stand };
  return async (size) => {
    const dir = await mkdtemp(join(tmpdir(), 'leafbot-screen-'));
    const file = join(dir, 'screen.png');
    try {
      await io.capture(file);
      for (const quality of [70, 45]) {
        const out = join(dir, `screen-${quality}.jpg`);
        await io.toJpeg(file, size, out, quality);
        const data = (await readFile(out)).toString('base64');
        if (data.length <= max) return { data, mimeType: 'image/jpeg' };
      }
      throw new Error('picture too large');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };
}

/**
 * macOS virtual key codes by name (their place on the keyboard, whatever its layout). Requests
 * carry these; the Windows helper's are made from them (`windowsKey`).
 */
export const MAC_KEY_CODES: Record<string, number> = {
  a: 0,
  s: 1,
  d: 2,
  f: 3,
  h: 4,
  g: 5,
  z: 6,
  x: 7,
  c: 8,
  v: 9,
  b: 11,
  q: 12,
  w: 13,
  e: 14,
  r: 15,
  y: 16,
  t: 17,
  '1': 18,
  '2': 19,
  '3': 20,
  '4': 21,
  '6': 22,
  '5': 23,
  equal: 24,
  '9': 25,
  '7': 26,
  minus: 27,
  '8': 28,
  '0': 29,
  bracketright: 30,
  o: 31,
  u: 32,
  bracketleft: 33,
  i: 34,
  p: 35,
  return: 36,
  l: 37,
  j: 38,
  apostrophe: 39,
  k: 40,
  semicolon: 41,
  backslash: 42,
  comma: 43,
  slash: 44,
  n: 45,
  m: 46,
  period: 47,
  tab: 48,
  space: 49,
  grave: 50,
  backspace: 51,
  escape: 53,
  f1: 122,
  f2: 120,
  f3: 99,
  f4: 118,
  f5: 96,
  f6: 97,
  f7: 98,
  f8: 100,
  f9: 101,
  f10: 109,
  f11: 103,
  f12: 111,
  home: 115,
  page_up: 116,
  delete: 117,
  end: 119,
  page_down: 121,
  left: 123,
  right: 124,
  down: 125,
  up: 126,
};

/** Where a desktop app offering its Mac connects, and the one event requests travel on. */
export const MAC_NAMESPACE = '/mac';
export const MAC_EVENT = 'do';

/**
 * How long the server waits for the person to answer the Mac's own question before a bot first
 * uses it; the Mac stops asking a little earlier, so a late yes never opens a use nobody waits on.
 */
export const MAC_BEGIN_MS = 60_000;
export const MAC_ASK_MS = 55_000;

/** A point on the screen, in points; the largest screens are well under this. */
const coord = z.number().int().min(0).max(20_000);
const shift = z.number().int().min(-30).max(30);

/**
 * An element's id from the helper's last `elements` answer: the snapshot's number, a dot, the
 * element's place in it. It names that snapshot only; a later listing makes every older id stale.
 */
const elementId = z.string().regex(/^\d{1,9}\.\d{1,4}$/);

/** A process on the Mac, as the helper names the one that has the keyboard. */
const pid = z.number().int().min(1).max(2_147_483_647);

/** A job's id: the server makes it, so it stays the same across reconnects. */
const jobId = z.string().regex(/^[\w-]{1,64}$/);

/**
 * Everything a server may ask of a Mac across the network. The desktop app checks each request
 * against this before the helper sees it: nothing else reaches the Mac and no files. Commands
 * (`where`, `run`, `stop`, `jobs`) run only while the person has "Bots may run commands" on in
 * the desktop app's menu, and never through the helper. The limits are those of the bots' tools.
 */
export const MacRequest = z.discriminatedUnion('op', [
  z.object({ op: z.literal('status') }),
  // With `pane`, that permission alone is asked for and its place in System Settings opened: macOS
  // shows its own question only once, so after a no the settings are the way left.
  z.object({ op: z.literal('request'), pane: ComputerPermission.optional() }),
  // `record`: the use asked for writes down what the person does, for a lesson; the Mac asks
  // about that in its own words, since a use to see and click does not cover it.
  z.object({ op: z.literal('begin'), bot: z.string().max(200), record: z.boolean().optional() }),
  z.object({
    op: z.literal('screenshot'),
    width: z.number().int().min(1).max(2000),
    height: z.number().int().min(1).max(2000),
  }),
  z.object({
    op: z.literal('click'),
    x: coord,
    y: coord,
    button: z.enum(['left', 'right', 'middle']),
    count: z.number().int().min(1).max(3),
  }),
  // `focus`: the process that had the keyboard when the person was asked about this step on a
  // card. Answering the card moves the keyboard to Leaf Bot, so the helper gives it back to that
  // process first, and refuses (`focusLost`) when it cannot. An older helper ignores it.
  z.object({ op: z.literal('type'), text: z.string().min(1).max(5000), focus: pid.optional() }),
  z.object({
    op: z.literal('key'),
    code: z.number().int().min(0).max(127),
    modifiers: z.array(z.enum(['command', 'control', 'option', 'shift', 'fn'])).max(5),
    focus: pid.optional(),
  }),
  // Which process has the keyboard now, read before a card is shown (see `focus` above).
  z.object({ op: z.literal('focus') }),
  // The front window's useful elements (or those of the front window of the app named), to press
  // or fill by id instead of by a point in a picture.
  z.object({ op: z.literal('elements'), app: z.string().min(1).max(200).optional() }),
  z.object({ op: z.literal('press'), element: elementId }),
  z.object({ op: z.literal('set_text'), element: elementId, text: z.string().max(5000) }),
  z.object({ op: z.literal('scroll'), x: coord, y: coord, dx: shift, dy: shift }),
  // Writing down what the person does on this computer, to show a bot a task: started, looked at
  // while it goes on, and stopped, which gives the steps. Never what goes into a password field.
  z.object({ op: z.literal('watch_start') }),
  z.object({ op: z.literal('watch_read') }),
  z.object({ op: z.literal('watch_stop') }),
  z.object({ op: z.literal('drag'), fromX: coord, fromY: coord, toX: coord, toY: coord }),
  // The folder a command would run in, as the computer resolves it, before anyone is asked.
  z.object({ op: z.literal('where'), cwd: z.string().max(1000) }),
  z.object({
    op: z.literal('run'),
    id: jobId,
    command: z.string().min(1).max(20_000),
    cwd: z.string().min(1).max(1000),
    bot: z.string().max(200),
    /** How long the answer waits for the command to end; it goes on in the background after. */
    waitMs: z.number().int().min(0).max(25_000),
    /**
     * A server meant to keep running (a dev server, a watch build): no time limit, counted apart
     * from the commands, and the answer comes as soon as it names a port. An older app ignores it.
     */
    keep: z.boolean().optional(),
  }),
  z.object({ op: z.literal('stop'), id: jobId }),
  z.object({ op: z.literal('jobs') }),
]);
export type MacRequest = z.infer<typeof MacRequest>;

/** Requests that see or touch the screen: each needs a use the person allowed on the Mac itself. */
export const MAC_TOUCHES: ReadonlySet<MacRequest['op']> = new Set([
  'screenshot',
  'click',
  'type',
  'key',
  'scroll',
  'drag',
  'elements',
  'press',
  'set_text',
  'focus',
  'watch_start',
  'watch_read',
  'watch_stop',
]);

/**
 * What an `elements` answer holds at most: elements, window texts, and the characters of an
 * element's label or value or of one text. The helper keeps to these; the server trims again, so a
 * helper that says more still costs a bot no more.
 */
export const MAC_ELEMENTS_MAX = 300;
export const MAC_TEXTS_MAX = 60;
export const MAC_TEXT_CHARS = 200;

/** One element of a window, as the helper lists it: its frame is in the screen's points. */
export interface MacElement {
  id: string;
  /** The accessibility role without the platform's prefix: Button, TextField, MenuItem… */
  role: string;
  label: string;
  value: string;
  x: number;
  y: number;
  width: number;
  height: number;
  enabled: boolean;
  /** What can be done to it by id: press it, or put text into it. */
  action: 'press' | 'edit' | null;
}

/** Tidies one element of a helper's answer; null when it is not one. */
export function parseMacElement(raw: unknown): MacElement | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const x = num(r.x);
  const y = num(r.y);
  const width = num(r.width);
  const height = num(r.height);
  if (typeof r.id !== 'string' || !elementId.safeParse(r.id).success) return null;
  if (x === null || y === null || width === null || height === null) return null;
  const text = (v: unknown) => (typeof v === 'string' ? v.slice(0, MAC_TEXT_CHARS) : '');
  return {
    id: r.id,
    role: text(r.role).slice(0, 40) || 'Element',
    label: text(r.label),
    value: text(r.value),
    x,
    y,
    width,
    height,
    enabled: r.enabled !== false,
    action: r.action === 'press' || r.action === 'edit' ? r.action : null,
  };
}

/**
 * What a recording keeps at most. A lesson longer than this is better taught in parts, and the
 * answer stays far under the socket's 1 MB. The helper keeps to these; the server trims again.
 * The recording ends by itself after `MAC_WATCH_MAX_MS`, a little before a use the person allowed
 * ends (`MAC_MAX_MS` in the desktop app), and when nobody has looked at it for `MAC_WATCH_QUIET_MS`,
 * so a page that was closed does not leave a computer being recorded.
 */
export const MAC_WATCH_STEPS = 200;
export const MAC_WATCH_TEXT = 500;
export const MAC_WATCH_MAX_MS = 14 * 60_000;
export const MAC_WATCH_QUIET_MS = 90_000;

/** Which keys, by the name the bots' tools know, a recorded key press carries. */
const macKeyNames = new Map(Object.entries(MAC_KEY_CODES).map(([name, code]) => [code, name]));

/** One step the person did, as a helper records it. Every text is the helper's own; trimmed here. */
export type MacWatched =
  | { kind: 'click'; button: 'left' | 'right' | 'middle'; count: number; place: MacWatchPlace }
  | { kind: 'drag'; place: MacWatchPlace }
  | { kind: 'scroll'; direction: 'up' | 'down' | 'left' | 'right'; place: MacWatchPlace }
  | { kind: 'type'; text: string; secret: boolean; place: MacWatchPlace }
  | { kind: 'key'; keys: string; place: MacWatchPlace };

/** What a step was done to and where: the app, its window, and the element's role and words. */
export interface MacWatchPlace {
  app: string;
  window: string;
  /** The accessibility role without the platform's prefix: Button, TextField, MenuItem… */
  role: string;
  label: string;
}

/** The names of modifiers in the order a shortcut is written, and the words the bots' tools take. */
const SHORTCUT_MODIFIERS: [string, string][] = [
  ['command', 'cmd'],
  ['control', 'ctrl'],
  ['option', 'alt'],
  ['shift', 'shift'],
  ['fn', 'fn'],
];

/** A key press written the way a bot's key tool takes it: `cmd+shift+s`, `return`. Null for a key with no name. */
export function watchedKeys(code: number, modifiers: readonly string[]): string | null {
  const name = macKeyNames.get(code);
  if (!name) return null;
  const held = SHORTCUT_MODIFIERS.filter(([m]) => modifiers.includes(m)).map(([, word]) => word);
  return [...held, name].join('+');
}

/**
 * Tidies one step of a helper's answer; null when it is not one, or a key with no name. A typed
 * text with `secret` set carries no text at all, whatever the helper sent.
 */
export function parseMacWatched(raw: unknown): MacWatched | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const text = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');
  const place: MacWatchPlace = {
    app: text(r.app, 100).trim(),
    window: text(r.window, MAC_TEXT_CHARS).trim(),
    role: text(r.role, 40).trim() || 'Element',
    label: text(r.label, MAC_TEXT_CHARS).trim(),
  };
  switch (r.kind) {
    case 'click': {
      const button = r.button === 'right' || r.button === 'middle' ? r.button : 'left';
      const count = typeof r.count === 'number' && r.count >= 2 ? Math.min(3, Math.floor(r.count)) : 1;
      return { kind: 'click', button, count, place };
    }
    case 'drag':
      return { kind: 'drag', place };
    case 'scroll': {
      const direction = ['up', 'down', 'left', 'right'].find((d) => d === r.direction);
      return direction ? { kind: 'scroll', direction: direction as 'up', place } : null;
    }
    case 'type': {
      const secret = r.secret === true;
      return { kind: 'type', text: secret ? '' : text(r.text, MAC_WATCH_TEXT), secret, place };
    }
    case 'key': {
      const mods = Array.isArray(r.modifiers) ? r.modifiers.map(String) : [];
      const keys = typeof r.code === 'number' ? watchedKeys(r.code, mods) : null;
      return keys ? { kind: 'key', keys, place } : null;
    }
    default:
      return null;
  }
}

/** What a `watch_read` or `watch_stop` answer holds, tidied: the steps and whether it still records. */
export interface MacWatchAnswer {
  steps: MacWatched[];
  recording: boolean;
  /** The recording stopped at its limit of steps or of time. */
  full: boolean;
}

export function parseMacWatchAnswer(r: Record<string, unknown>): MacWatchAnswer {
  const steps: MacWatched[] = [];
  for (const raw of Array.isArray(r.steps) ? r.steps : []) {
    const step = parseMacWatched(raw);
    if (step) steps.push(step);
    if (steps.length >= MAC_WATCH_STEPS) break;
  }
  return { steps, recording: r.recording === true, full: r.full === true };
}

/** Requests that run commands: each needs "Bots may run commands" on in the desktop app. */
export const MAC_COMMANDS: ReadonlySet<MacRequest['op']> = new Set(['where', 'run', 'stop', 'jobs']);

/** The events a desktop app sends by itself: a job's progress or end, and the jobs it still knows. */
export const MAC_JOB_EVENT = 'job';
export const MAC_JOBS_EVENT = 'jobs';

/** How many commands run at once on one computer. */
export const MAC_JOBS_MAX = 4;
/** How many servers meant to keep running run at once on one computer, apart from the commands. */
export const MAC_SERVICES_MAX = 3;
/** How long a command may run before the computer stops it; a server meant to keep running has no limit. */
export const MAC_JOB_MAX_MS = 2 * 60 * 60 * 1000;
/** The last part of a job's output an event carries. */
export const MAC_JOB_TAIL = 4000;

/** A job's progress or end, as the desktop app reports it. */
export const MacJobEvent = z.object({
  id: jobId,
  running: z.boolean(),
  /** The last of the output, at most `MAC_JOB_TAIL` characters. */
  tail: z.string().max(MAC_JOB_TAIL * 2),
  exitCode: z.number().int().nullable(),
  /** Stopped by a person or by the time limit. */
  stopped: z.boolean().optional(),
  /** The local ports the output named so far. */
  ports: z.array(z.number().int().min(1).max(65_535)).max(10).optional(),
});
export type MacJobEvent = z.infer<typeof MacJobEvent>;

/**
 * The local ports a program's output names as where it listens: `http://localhost:3000`,
 * `127.0.0.1:5173`, `0.0.0.0:8000`, `[::1]:4000`. Ports below 1024 are left out: a dev server does
 * not take them, and a line that names one is more likely talking about something else.
 */
export function portsIn(text: string): number[] {
  const found = new Set<number>();
  const re = /(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):(\d{2,5})\b/gi;
  for (const m of stripAnsi(text).matchAll(re)) {
    const port = Number(m[1]);
    if (port >= 1024 && port <= 65_535) found.add(port);
    if (found.size >= 10) break;
  }
  return [...found];
}

/** The jobs a desktop app knows of, sent each time it connects. */
export const MacJobsSnapshot = z.object({ running: z.array(jobId).max(100) });

/** Colours and cursor moves a terminal program writes, which mean nothing in a card. */
export function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007]*(\u0007|\u001b\\)|\u001b[@-Z\\-_]/g, '');
}

/**
 * Places that hold keys and passwords: a command that names one, or runs in one, is asked about
 * each time and never let through by a rule. Matched on the text only, so a script that reaches
 * one by itself is not caught: it is a second look, not a wall.
 */
const SECRET_PLACES: [RegExp, string][] = [
  [/(^|[\s/~"'=:])\.ssh(\/|\b)/i, '.ssh'],
  [/(^|[\s/~"'=:])\.aws(\/|\b)/i, '.aws'],
  [/(^|[\s/~"'=:])\.gnupg(\/|\b)/i, '.gnupg'],
  [/(^|[\s/~"'=:])\.kube(\/|\b)/i, '.kube'],
  [/(^|[\s/~"'=:])\.docker(\/|\b)/i, '.docker'],
  [/(^|[\s/~"'=:])\.config\/(gcloud|gh)(\/|\b)/i, '.config'],
  [/(^|[\s/~"'=:])\.(netrc|npmrc|pypirc|pgpass|git-credentials)\b/i, 'credentials'],
  [/(^|[\s/~"'=:])\.env(\.[\w-]+)?\b/i, '.env'],
  [/\bKeychains?\b|\bsecurity\s+(find|dump)-/i, 'Keychain'],
  [/\bid_(rsa|ed25519|ecdsa|dsa)\b|\.pem\b|\.p12\b|\.pfx\b/i, 'key file'],
  [/\bcredentials(\.json)?\b|\bsecrets?\.(json|ya?ml|toml)\b/i, 'credentials'],
];

/** The secret place a command or folder names, or null for none. */
export function secretPlace(...texts: string[]): string | null {
  for (const text of texts) for (const [re, name] of SECRET_PLACES) if (re.test(text)) return name;
  return null;
}

/** A point on the screen, in the helper's coordinates. */
export interface AimPoint {
  x: number;
  y: number;
}

/**
 * Where a request is about to land on the screen: the point of a click or scroll, both ends of a
 * drag, the centre of the element a press or a text goes to (from the last listing, `frames`). Null
 * for a step that has no place: keys, typed text, pictures. The pointer a bot shows aims by this,
 * whether the desktop app gets the request itself or its own server tells it.
 */
export function aimPoints(req: MacRequest, frames: ReadonlyMap<string, MacElement>): AimPoint[] | null {
  switch (req.op) {
    case 'click':
    case 'scroll':
      return [{ x: req.x, y: req.y }];
    case 'drag':
      return [
        { x: req.fromX, y: req.fromY },
        { x: req.toX, y: req.toY },
      ];
    case 'press':
    case 'set_text': {
      const e = frames.get(req.element);
      return e ? [{ x: e.x + e.width / 2, y: e.y + e.height / 2 }] : null;
    }
    default:
      return null;
  }
}

/**
 * What a server started by the desktop app tells it over their private channel, so the bot's
 * pointer shows on the person's screen for the server's own computer use: where a step lands, and
 * that the use is over. It comes from another process, so the desktop app checks it with this and
 * nothing outside it is acted on.
 */
const aimNumber = z.number().min(-100_000).max(100_000);
export const MacAimMessage = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('aim'),
      bot: z.string().max(200),
      points: z
        .array(z.object({ x: aimNumber, y: aimNumber }).strict())
        .min(1)
        .max(2),
    })
    .strict(),
  z.object({ type: z.literal('end') }).strict(),
]);
export type MacAimMessage = z.infer<typeof MacAimMessage>;

/** The channel's messages carry this tag, so one that is not the pointer's is ignored. */
export const MAC_AIM_CHANNEL = 'leafbot:cursor';
