import type { ComputerPermission } from '@leafbot/shared';
import {
  aimPoints,
  helperDriver,
  localShot,
  MAC_AIM_CHANNEL,
  type MacAimMessage,
  type MacRequest,
  MAC_ELEMENTS_MAX,
  MAC_KEY_CODES,
  MAC_TEXT_CHARS,
  MAC_TEXTS_MAX,
  MAC_WATCH_MAX_MS,
  MAC_WATCH_QUIET_MS,
  type MacElement,
  type MacDriver,
  type MacPicture,
  type MacShot,
  parseMacElement,
  parseMacWatchAnswer,
  type MacWatchAnswer,
} from '@leafbot/shared/mac';
import { startHelper } from '@leafbot/shared/windows';

export { helperDriver };

/**
 * Why the person's computer could not be used. `offline`: a computer offered from afar is not
 * connected now, or went away during a step; `refused`: the person did not allow the use on the
 * computer itself; `blocked`: Windows kept the step from the window in front, which runs as
 * administrator, or from its sign-in or UAC screen. For elements: `stale`, the id is from an older
 * listing (or its element has gone); `noWindow`, no window to list; `noAction`, the element has no
 * action to press; `disabled`, it is switched off; `notEditable`, it takes no text; `secure`, it is a
 * password field, which stays the person's. `focusLost`: a key or text the person approved on a card
 * was not sent, since the keyboard could not be given back to where it was when they were asked
 * (Leaf Bot itself, or a search such as Spotlight that closed). `ownWindow`: the step would have
 * reached one of Leaf Bot's own windows (its chat, its cards, the strip at the top, its menu) or its
 * page in a browser (on macOS), where a bot could answer a card or speak for the person, so nothing was sent. For writing down what the person does: `inputMonitoring`,
 * macOS has not allowed it under Privacy & Security → Input Monitoring. `wayland`: Linux under Wayland, which the
 * driver does not drive (only X11).
 */
export type PersonComputerCode =
  | 'accessibility'
  | 'screen'
  | 'busy'
  | 'offline'
  | 'refused'
  | 'blocked'
  | 'stale'
  | 'noWindow'
  | 'noAction'
  | 'disabled'
  | 'notEditable'
  | 'secure'
  | 'focusLost'
  | 'ownWindow'
  | 'inputMonitoring'
  | 'wayland'
  | 'failed';

export class PersonComputerError extends Error {
  constructor(
    readonly code: PersonComputerCode,
    message: string = code,
  ) {
    super(message);
    this.name = 'PersonComputerError';
  }
}

/** The error a failed answer from the helper or a Mac across the network stands for. */
export function failureOf(r: Record<string, unknown>): PersonComputerError {
  const known: PersonComputerCode[] = [
    'accessibility',
    'offline',
    'refused',
    'blocked',
    'stale',
    'noWindow',
    'noAction',
    'disabled',
    'notEditable',
    'secure',
    'focusLost',
    'ownWindow',
    'inputMonitoring',
    'wayland',
  ];
  const code = known.find((c) => c === r.error) ?? 'failed';
  return new PersonComputerError(code, String(r.error ?? 'failed'));
}

/** What the system lets the app do, and the main screen's size in points (pixels on Windows). */
export interface PersonComputerStatus {
  /** The macOS helper does not say; the Windows and Linux ones do. */
  os: 'macos' | 'windows' | 'linux';
  /** Allowed under Privacy & Security → Accessibility: may move the mouse and type. */
  accessibility: boolean;
  /** Allowed under Privacy & Security → Screen Recording: may see other apps' windows. */
  screen: boolean;
  /** Allowed under Privacy & Security → Input Monitoring; not said by a helper that predates it, or on Windows. */
  input?: boolean;
  width: number;
  height: number;
}

/**
 * The largest picture of the screen a bot gets. Models place clicks best on pictures about this
 * size, and the bot's coordinates are in it: they are scaled back to the screen's points.
 */
const SHOT_MAX = { width: 1280, height: 800 };

/** The size the screen's picture is scaled to, keeping its shape. */
export function shotSize(screen: { width: number; height: number }): { width: number; height: number } {
  const scale = Math.min(1, SHOT_MAX.width / screen.width, SHOT_MAX.height / screen.height);
  return { width: Math.round(screen.width * scale), height: Math.round(screen.height * scale) };
}

/** A point in the bot's picture, as a point on the screen. */
export function toScreen(
  p: { x: number; y: number },
  screen: { width: number; height: number },
): { x: number; y: number } {
  const shot = shotSize(screen);
  const clamp = (v: number, max: number) => Math.max(0, Math.min(max - 1, v));
  return {
    x: clamp(Math.round((p.x * screen.width) / shot.width), screen.width),
    y: clamp(Math.round((p.y * screen.height) / shot.height), screen.height),
  };
}

/** A point on the screen, as a point in the bot's picture: the way back of `toScreen`. */
export function toPicture(
  p: { x: number; y: number },
  screen: { width: number; height: number },
): { x: number; y: number } {
  const shot = shotSize(screen);
  return {
    x: Math.round((p.x * shot.width) / screen.width),
    y: Math.round((p.y * shot.height) / screen.height),
  };
}

/** An element of the front window, with its centre in the bot's picture, where a click would land. */
export interface PersonElement extends MacElement {
  centre: { x: number; y: number };
}

/** The window's elements and the texts it shows, as a bot gets them. */
export interface PersonElements {
  app: string;
  window: string;
  elements: PersonElement[];
  texts: string[];
  /** The listing stopped at its limits: more is on the screen than it holds. */
  truncated: boolean;
}

/** Other names bots use for the same keys (xdotool's among them). */
const KEY_ALIASES: Record<string, string> = {
  enter: 'return',
  kp_enter: 'return',
  esc: 'escape',
  backspace: 'backspace',
  back_space: 'backspace',
  forward_delete: 'delete',
  del: 'delete',
  prior: 'page_up',
  pageup: 'page_up',
  next: 'page_down',
  pagedown: 'page_down',
  '-': 'minus',
  '=': 'equal',
  ',': 'comma',
  '.': 'period',
  '/': 'slash',
  ';': 'semicolon',
  "'": 'apostrophe',
  '[': 'bracketleft',
  ']': 'bracketright',
  '\\': 'backslash',
  '`': 'grave',
  arrowleft: 'left',
  arrowright: 'right',
  arrowup: 'up',
  arrowdown: 'down',
};

const MODIFIERS: Record<string, string> = {
  cmd: 'command',
  command: 'command',
  super: 'command',
  meta: 'command',
  win: 'command',
  ctrl: 'control',
  control: 'control',
  alt: 'option',
  option: 'option',
  opt: 'option',
  shift: 'shift',
  fn: 'fn',
};

export interface KeyPress {
  code: number;
  modifiers: string[];
}

/**
 * Key presses from names such as `cmd+s`, `Return` or `ctrl+alt+Delete Tab` (one press per
 * space-separated combination). Null when a name is not a key this knows.
 */
export function keyPresses(keys: string): KeyPress[] | null {
  const presses: KeyPress[] = [];
  for (const combo of keys.trim().split(/\s+/).filter(Boolean)) {
    const parts = combo
      .split('+')
      .filter(Boolean)
      .map((p) => p.toLowerCase());
    const modifiers: string[] = [];
    let code: number | undefined;
    for (const [i, part] of parts.entries()) {
      const modifier = MODIFIERS[part];
      if (modifier && i < parts.length - 1) {
        if (!modifiers.includes(modifier)) modifiers.push(modifier);
        continue;
      }
      if (i < parts.length - 1) return null;
      code = MAC_KEY_CODES[KEY_ALIASES[part] ?? part];
    }
    if (code === undefined) return null;
    presses.push({ code, modifiers });
  }
  return presses.length ? presses : null;
}

/** Whether pressing `keys` could submit, run or send something: Return, or any shortcut. */
export function keysSubmit(presses: KeyPress[]): boolean {
  return presses.some((p) => p.modifiers.some((m) => m !== 'shift') || p.code === MAC_KEY_CODES.return);
}

/**
 * Whether a step on the person's Mac could run or send something: a key that submits or a
 * shortcut, or typed text with a line break (which presses Return). Such a step is asked about
 * each time, beyond the yes that let the bot use the Mac in this turn.
 */
export function submitsOnMac(tool: string, input: Record<string, unknown>): boolean {
  if (tool.endsWith('person_computer_key')) {
    const presses = typeof input.keys === 'string' ? keyPresses(input.keys) : null;
    return !presses || keysSubmit(presses);
  }
  if (tool.endsWith('person_computer_type'))
    return typeof input.text !== 'string' || /[\r\n]/.test(input.text);
  return false;
}

/** What a bot does on the screen, in the coordinates of its last picture. */
export type PersonAction =
  | { type: 'click'; x: number; y: number; button: 'left' | 'right' | 'middle'; count: number }
  | { type: 'type'; text: string }
  | { type: 'key'; presses: KeyPress[] }
  | { type: 'scroll'; x: number; y: number; direction: 'up' | 'down' | 'left' | 'right'; amount: number }
  | { type: 'drag'; from: { x: number; y: number }; to: { x: number; y: number } };

/** Talks to the helper, or to a Mac across the network. */
export type PersonComputerDriver = MacDriver & {
  /**
   * Asks the Mac itself for a use by `bot` before a step sees or touches the screen, for a Mac
   * offered from afar; the Mac answers at once while a use it allowed goes on. Absent for the
   * server's own Mac, where the bot's card is the one question. `record`: the use is for writing
   * down what the person does, which the Mac asks about on its own.
   */
  begin?(bot: string, record?: boolean): Promise<Record<string, unknown>>;
};

/** How long a step waits for the bot's pointer to get to where it lands. */
const AIM_WAIT_MS = 400;
/** After this long without a step the pointer is told the use is over. */
const AIM_QUIET_MS = 5000;

/** How long a bot keeps the person's computer to itself after its last step. */
const HOLD_MS = 2 * 60_000;

/**
 * The person's own Mac, for the bots they allowed to use it. Only one bot at a time: it has one
 * mouse and one keyboard, so another bot waits until the first has not touched it for a while.
 * Coordinates are in the bot's picture of the screen (see `shotSize`).
 */
export class PersonComputer {
  private holder: { botId: string; until: number } | null = null;
  private running = 0;
  private lastUsedAt: number | null = null;
  /** The bot whose lesson is being recorded, and from when. */
  private watching: { botId: string; since: number; readAt: number } | null = null;
  /** The elements of the last listing, by id: where a pressed one is, for a click when it has no action. */
  private listed = new Map<string, PersonElement>();

  private botName = '';
  private quiet: ReturnType<typeof setTimeout> | null = null;

  /**
   * `tell`, when given, hears where each step lands before it does (the server started by the
   * desktop app passes its channel to the app, which draws the bot's pointer); a step then waits
   * `aimWaitMs` for the pointer to get there.
   */
  constructor(
    private driver: PersonComputerDriver,
    private shoot: MacShot = localShot(),
    private tell?: (message: MacAimMessage) => void,
    private aimWaitMs = AIM_WAIT_MS,
  ) {}

  /** The helper of the computer the server runs on: the macOS program or the Windows script. */
  static start(helper: string): PersonComputer {
    const { driver, shot } = startHelper(helper, 'png');
    const send = process.send?.bind(process);
    return new PersonComputer(
      driver,
      shot,
      send
        ? (message) => void send({ channel: MAC_AIM_CHANNEL, message }, undefined, undefined, () => {})
        : undefined,
    );
  }

  private say(message: MacAimMessage) {
    try {
      this.tell?.(message);
    } catch {
      // A pointer that cannot be told is no reason to hold a step back.
    }
  }

  private async call(req: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (this.tell) {
      const points = aimPoints(req as MacRequest, this.listed);
      if (points) {
        this.say({ type: 'aim', bot: this.botName, points });
        await new Promise((r) => setTimeout(r, this.aimWaitMs));
      }
    }
    const r = await this.driver.send(req);
    if (r.ok === true) return r;
    throw failureOf(r);
  }

  async status(): Promise<PersonComputerStatus> {
    return toStatus(await this.call({ op: 'status' }));
  }

  /**
   * Asks macOS for its permissions: with `pane`, that one alone, and System Settings opens where it
   * is turned on; without, both of macOS's own questions.
   */
  async request(pane?: ComputerPermission): Promise<PersonComputerStatus> {
    return toStatus(await this.call(pane ? { op: 'request', pane } : { op: 'request' }));
  }

  /**
   * Runs `fn` for `botId`, refused while another bot used the computer moments ago. A Mac offered
   * from afar is asked first, on its own screen, whether `botName` may use it.
   */
  async use<R>(botId: string, fn: () => Promise<R>, now = Date.now(), botName = ''): Promise<R> {
    // While the person is being recorded, a bot's own steps would be written into the lesson.
    if (this.watching && !this.watchExpired(now)) throw new PersonComputerError('busy');
    return this.enter(botId, fn, now, botName);
  }

  private async enter<R>(
    botId: string,
    fn: () => Promise<R>,
    now: number,
    botName: string,
    record = false,
  ): Promise<R> {
    if (this.holder && this.holder.botId !== botId && this.holder.until > now) {
      throw new PersonComputerError('busy');
    }
    this.holder = { botId, until: now + HOLD_MS };
    this.botName = botName;
    if (this.quiet) clearTimeout(this.quiet);
    this.running++;
    try {
      if (this.driver.begin) {
        const r = await this.driver.begin(botName, record);
        if (r.ok !== true) throw failureOf(r);
      }
      return await fn();
    } finally {
      this.running--;
      this.lastUsedAt = Date.now();
      if (this.tell && this.running === 0) {
        this.quiet = setTimeout(() => this.say({ type: 'end' }), AIM_QUIET_MS);
        this.quiet.unref?.();
      }
      this.holder = { botId, until: Date.now() + HOLD_MS };
    }
  }

  /**
   * Milliseconds since a bot last used the computer (0 while one is at it), or null if none has
   * since the server started. The desktop app reads it to keep the screen on while a bot looks at it.
   */
  idleMs(now = Date.now()): number | null {
    if (this.running > 0) return 0;
    return this.lastUsedAt === null ? null : Math.max(0, now - this.lastUsedAt);
  }

  private watchExpired(now: number): boolean {
    // The helper ends a recording by itself at its limit; a page that never came back for it must
    // not keep the computer from the bots for good.
    // Nor a page that was closed mid-lesson: the helper stops recording once nobody reads it for
    // `MAC_WATCH_QUIET_MS`, and the bots get the computer back soon after rather than at the limit.
    return (
      !!this.watching &&
      (now - this.watching.since > MAC_WATCH_MAX_MS + 30_000 ||
        now - this.watching.readAt > MAC_WATCH_QUIET_MS + 15_000)
    );
  }

  /** Whether `botId`'s lesson is being recorded now. */
  isWatching(botId: string, now = Date.now()): boolean {
    return this.watching?.botId === botId && !this.watchExpired(now);
  }

  /**
   * Starts writing down what the person does, for the lesson of `botId`. Refused while another bot
   * holds the computer, and the computer stays the person's own until `stopWatch`: no bot steps
   * meanwhile. A Mac that has not allowed Input Monitoring answers `inputMonitoring`.
   */
  async startWatch(botId: string, botName = ''): Promise<void> {
    if (this.watching && !this.watchExpired(Date.now())) throw new PersonComputerError('busy');
    await this.enter(
      botId,
      async () => {
        const s = await this.status();
        if (!s.accessibility) throw new PersonComputerError('accessibility');
        if (s.input === false) throw new PersonComputerError('inputMonitoring');
        await this.call({ op: 'watch_start' });
      },
      Date.now(),
      botName,
      true,
    );
    this.watching = { botId, since: Date.now(), readAt: Date.now() };
  }

  /** What has been written down so far, while the recording goes on. */
  async readWatch(botId: string, botName = ''): Promise<MacWatchAnswer> {
    if (!this.isWatching(botId)) throw new PersonComputerError('failed', 'not recording');
    const answer = await this.enter(
      botId,
      async () => parseMacWatchAnswer(await this.call({ op: 'watch_read' })),
      Date.now(),
      botName,
    );
    if (this.watching?.botId === botId) this.watching.readAt = Date.now();
    return answer;
  }

  /**
   * Ends the recording and gives its steps; the helper keeps nothing. The computer goes back to
   * the bots even when the helper can no longer answer (its use ended, which stops it as well).
   */
  async stopWatch(botId: string, botName = ''): Promise<MacWatchAnswer> {
    if (!this.isWatching(botId)) throw new PersonComputerError('failed', 'not recording');
    try {
      return await this.enter(
        botId,
        async () => parseMacWatchAnswer(await this.call({ op: 'watch_stop' })),
        Date.now(),
        botName,
      );
    } finally {
      this.watching = null;
    }
  }

  /** A picture of the main screen, scaled to `shotSize`. */
  async screenshot(): Promise<
    MacPicture & { width: number; height: number; os: PersonComputerStatus['os'] }
  > {
    const s = await this.status();
    if (!s.screen) throw new PersonComputerError('screen');
    const size = shotSize(s);
    return { ...(await this.shoot(size)), ...size, os: s.os };
  }

  /**
   * The useful elements of the front window (or of the front window of `app`) and its texts. Each
   * has an id for `press` and `setText`; the ids belong to this listing alone, and a new one makes
   * the old ones stale.
   */
  async elements(app?: string): Promise<PersonElements> {
    const s = await this.status();
    if (!s.accessibility) throw new PersonComputerError('accessibility');
    const r = await this.call(app ? { op: 'elements', app } : { op: 'elements' });
    const elements: PersonElement[] = [];
    for (const raw of Array.isArray(r.elements) ? r.elements : []) {
      const e = parseMacElement(raw);
      if (!e) continue;
      elements.push({ ...e, centre: toPicture({ x: e.x + e.width / 2, y: e.y + e.height / 2 }, s) });
      if (elements.length >= MAC_ELEMENTS_MAX) break;
    }
    this.listed = new Map(elements.map((e) => [e.id, e]));
    const texts = (Array.isArray(r.texts) ? r.texts : [])
      .filter((t): t is string => typeof t === 'string' && t.trim() !== '')
      .map((t) => t.slice(0, MAC_TEXT_CHARS))
      .slice(0, MAC_TEXTS_MAX);
    return {
      app: typeof r.app === 'string' ? r.app.slice(0, 100) : '',
      window: typeof r.window === 'string' ? r.window.slice(0, MAC_TEXT_CHARS) : '',
      elements,
      texts,
      truncated: r.truncated === true,
    };
  }

  /** Where the element `id` of the last listing is, in the bot's picture; null for an id not in it. */
  centreOf(id: string): { x: number; y: number } | null {
    return this.listed.get(id)?.centre ?? null;
  }

  /** Presses the element `id` with its own action, the pointer where it is. */
  async press(id: string): Promise<void> {
    await this.call({ op: 'press', element: id });
  }

  /** Puts `text` into the field `id`, the pointer and keys untouched; a password field is refused. */
  async setText(id: string, text: string): Promise<void> {
    await this.call({ op: 'set_text', element: id, text });
  }

  /**
   * The process that has the keyboard now, and whether it is Leaf Bot's own; null when the computer
   * cannot say (an older helper, Windows, Linux, a Mac offered from afar that is not in use just
   * now). Read before a card asks about a key or text, so that step can go where the person saw it
   * aimed.
   */
  async keyboardOwner(): Promise<{ pid: number; own: boolean } | null> {
    try {
      const r = await this.call({ op: 'focus' });
      return typeof r.pid === 'number' && Number.isInteger(r.pid) && r.pid > 0
        ? { pid: r.pid, own: r.own === true }
        : null;
    } catch {
      return null;
    }
  }

  /**
   * `keyboard`: for a key or text the person said yes to on a card, the process that had the
   * keyboard when they were asked. Answering moved the keyboard to Leaf Bot, which must not get the
   * key instead; the helper gives it back first.
   */
  async act(action: PersonAction, keyboard?: number | null): Promise<void> {
    const focus = keyboard ? { focus: keyboard } : {};
    const s = await this.status();
    if (!s.accessibility) throw new PersonComputerError('accessibility');
    const at = (p: { x: number; y: number }) => toScreen(p, s);
    switch (action.type) {
      case 'click': {
        const p = at(action);
        await this.call({ op: 'click', ...p, button: action.button, count: action.count });
        return;
      }
      case 'type':
        await this.call({ op: 'type', text: action.text, ...focus });
        return;
      case 'key':
        // Only the first press: a shortcut among them may move the keyboard on purpose.
        for (const [i, p] of action.presses.entries())
          await this.call({ op: 'key', code: p.code, modifiers: p.modifiers, ...(i === 0 && focus) });
        return;
      case 'scroll': {
        const p = at(action);
        const step = action.amount;
        const dy = action.direction === 'up' ? step : action.direction === 'down' ? -step : 0;
        const dx = action.direction === 'left' ? step : action.direction === 'right' ? -step : 0;
        await this.call({ op: 'scroll', ...p, dx, dy });
        return;
      }
      case 'drag': {
        const from = at(action.from);
        const to = at(action.to);
        await this.call({ op: 'drag', fromX: from.x, fromY: from.y, toX: to.x, toY: to.y });
        return;
      }
    }
  }

  close() {
    this.watching = null;
    if (this.quiet) clearTimeout(this.quiet);
    this.say({ type: 'end' });
    this.driver.close();
  }
}

function toStatus(r: Record<string, unknown>): PersonComputerStatus {
  return {
    os: r.os === 'windows' || r.os === 'linux' ? r.os : 'macos',
    accessibility: r.accessibility === true,
    screen: r.screen === true,
    ...(typeof r.input === 'boolean' && { input: r.input }),
    width: Number(r.width) || 0,
    height: Number(r.height) || 0,
  };
}
