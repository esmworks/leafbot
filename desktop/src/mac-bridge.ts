import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  MAC_ASK_MS,
  MAC_COMMANDS,
  MAC_EVENT,
  MAC_JOB_EVENT,
  MAC_JOBS_EVENT,
  MAC_NAMESPACE,
  MAC_TOUCHES,
  type MacDriver,
  type MacElement,
  MacRequest,
  type MacShot,
  parseMacElement,
} from '@leafbot/shared/mac';
import type { Socket } from 'socket.io-client';
import type { CommandJobs } from './commands';
import { aimPoints, type Point } from './bot-cursor';
import { tunnelSocket, type Carrier, type TunnelListener } from './tunnel-socket';

/**
 * This Mac offered to the bots of a server elsewhere. The server sends requests over a socket;
 * everything that decides what reaches the Mac lives here, in the app's own process, because the
 * page in the window and the cards in it come from that server.
 */

/** A use the person allowed ends after this long without a step, as a bot's hold on the Mac does. */
export const MAC_IDLE_MS = 2 * 60_000;
/** And after this long in all, however busy: the Mac asks again. */
export const MAC_MAX_MS = 15 * 60_000;
/**
 * After a no, or Stop, the Mac answers no by itself for this long: a bot that tries again at once,
 * or a server that keeps asking, cannot fill the screen with the question.
 */
export const MAC_COOL_MS = 30_000;

export interface MacGateOptions {
  /** The helper that moves the mouse and types. */
  driver: MacDriver;
  /** Takes the screen's picture. */
  shot: MacShot;
  /**
   * Asks the person on this Mac whether `bot` may use it; true for a yes. Ended by `signal`, which
   * counts as a no. `record`: the use is for writing down what the person does, for a lesson.
   */
  ask(bot: string, signal: AbortSignal, record: boolean): Promise<boolean>;
  /** Told when a use starts or ends, for the menu bar to show it. */
  onChange?(active: boolean): void;
  /**
   * Told where a step is about to land (the points of a click, a drag's two ends, the centre of an
   * element pressed or filled) and by which bot, before it does; the step waits for it. The bot's
   * pointer on the screen hangs on this.
   */
  aim?(points: Point[], bot: string): Promise<void> | void;
  /** Runs commands, when the person lets bots run them on this computer; null when not. */
  commands?: CommandJobs | null;
}

/**
 * What a request from the server may do on this Mac. Only the requests in `MacRequest` pass, within
 * its limits. A step that sees or touches the screen needs a use the person allowed here, asked
 * with `begin`; the server's own card cannot stand in for it.
 */
export class MacGate {
  /** `record`: the person also allowed what they do to be written down. */
  private use: { startedAt: number; lastAt: number; record: boolean } | null = null;
  /** The bot the use was allowed for, as the server named it with `begin`. */
  private bot = '';
  /** The elements of the last listing, by id, to know where a press or a text goes. */
  private frames = new Map<string, MacElement>();
  private asking: { record: boolean; answer: Promise<boolean> } | null = null;
  /** The person's actions are being written down for a lesson; ends with the use that allowed it. */
  private watching = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastStepAt: number | null = null;
  private coolUntil = 0;

  constructor(private o: MacGateOptions) {}

  /** Whether a use the person allowed goes on now. */
  active(now = Date.now()): boolean {
    const u = this.use;
    if (!u) return false;
    if (now - u.lastAt < MAC_IDLE_MS && now - u.startedAt < MAC_MAX_MS) return true;
    this.end();
    return false;
  }

  /** The menu bar's Stop: ends the use now, and for a short while the Mac says no without asking. */
  stop() {
    this.coolUntil = Date.now() + MAC_COOL_MS;
    this.end();
  }

  /** Ends the use now: the next step asks again. */
  end() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.frames = new Map();
    // Writing down what the person does lasts only as long as the use they allowed: a Stop in the
    // menu bar, a lost connection or a use that timed out ends it, and nothing recorded is kept.
    if (this.watching) {
      this.watching = false;
      void this.o.driver.send({ op: 'watch_stop' }).catch(() => undefined);
    }
    if (!this.use) return;
    this.use = null;
    this.o.onChange?.(false);
  }

  /** Milliseconds since a bot last saw or touched the screen, or null if none has; for keeping it on. */
  idleMs(now = Date.now()): number | null {
    return this.lastStepAt === null ? null : Math.max(0, now - this.lastStepAt);
  }

  private touched(now: number) {
    if (!this.use) return;
    this.use.lastAt = now;
    this.lastStepAt = now;
    // Ends by itself when its time is up, so the menu bar stops showing it.
    if (this.timer) clearTimeout(this.timer);
    const left = Math.min(MAC_IDLE_MS - (now - this.use.lastAt), MAC_MAX_MS - (now - this.use.startedAt));
    this.timer = setTimeout(() => this.active(), Math.max(0, left) + 50);
    this.timer.unref?.();
  }

  private async begin(bot: string, record = false): Promise<Record<string, unknown>> {
    if (this.active() && (!record || this.use?.record)) {
      this.bot = bot;
      this.touched(Date.now());
      return { ok: true };
    }
    if (Date.now() < this.coolUntil) return { ok: false, error: 'refused' };
    // A yes to seeing and clicking does not cover writing down what the person does: a lesson
    // waits for that question to be answered, then asks its own.
    if (record && this.asking && !this.asking.record) {
      await this.asking.answer.catch(() => false);
      return this.begin(bot, record);
    }
    // Two steps asking at once get the one question.
    this.asking ??= {
      record,
      answer: this.askPerson(bot, record),
    };
    const asked = this.asking;
    const yes = await asked.answer.finally(() => {
      if (this.asking === asked) this.asking = null;
    });
    if (!yes) {
      this.coolUntil = Date.now() + MAC_COOL_MS;
      return { ok: false, error: 'refused' };
    }
    const now = Date.now();
    this.bot = bot;
    if (!this.use) {
      this.use = { startedAt: now, lastAt: now, record: asked.record };
      this.o.onChange?.(true);
    } else if (asked.record) this.use.record = true;
    this.touched(now);
    return { ok: true };
  }

  private async askPerson(bot: string, record: boolean): Promise<boolean> {
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), MAC_ASK_MS);
    try {
      const yes = await this.o.ask(bot, stop.signal, record);
      // An answer that comes once the time is up is no answer: the server has stopped waiting.
      return yes && !stop.signal.aborted;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
      stop.abort();
    }
  }

  private remember(raw: unknown) {
    this.frames = new Map();
    for (const item of Array.isArray(raw) ? raw : []) {
      const e = parseMacElement(item);
      if (e) this.frames.set(e.id, e);
    }
  }

  /** Answers one request from the server. */
  async handle(raw: unknown): Promise<Record<string, unknown>> {
    const parsed = MacRequest.safeParse(raw);
    if (!parsed.success) return { ok: false, error: 'badRequest' };
    const req = parsed.data;
    if (req.op === 'begin') return this.begin(req.bot, req.record === true);
    // Commands never reach the helper; with the switch off they do not run at all.
    if (MAC_COMMANDS.has(req.op)) {
      if (!this.o.commands) return { ok: false, error: 'commandsOff' };
      return this.o.commands.handle(req).catch(() => ({ ok: false, error: 'failed' }));
    }
    if (MAC_TOUCHES.has(req.op)) {
      if (!this.active()) return { ok: false, error: 'refused' };
      this.touched(Date.now());
    }
    // Only a use the person allowed for a lesson writes down what they do.
    if (req.op === 'watch_start' && !this.use?.record) return { ok: false, error: 'refused' };
    try {
      if (req.op === 'screenshot') return { ok: true, ...(await this.o.shot(req)) };
      const points = this.o.aim ? aimPoints(req, this.frames) : null;
      if (points) {
        try {
          await this.o.aim?.(points, this.bot);
        } catch {
          // A pointer that cannot move is no reason to hold the step back.
        }
      }
      const answer = await this.o.driver.send(req);
      if (req.op === 'elements' && answer.ok === true) this.remember(answer.elements);
      if (req.op === 'watch_start' && answer.ok === true) this.watching = this.active();
      if (req.op === 'watch_stop') this.watching = false;
      return answer;
    } catch {
      return { ok: false, error: 'failed' };
    } finally {
      if (MAC_TOUCHES.has(req.op)) this.touched(Date.now());
    }
  }

  close() {
    this.end();
    this.o.driver.close();
  }
}

export interface MacBridgeOptions extends MacGateOptions {
  /** Tells this offer when the tunnel to the account server opens and ends. */
  tunnel(listener: TunnelListener): () => void;
  /** How this Mac is named on the server. */
  device: string;
  log(level: 'info' | 'warn', message: string): void;
}

/** Connects this Mac to the server and answers its requests through a `MacGate`, until stopped. */
export function startMacBridge(o: MacBridgeOptions): { gate: MacGate; stop(): void } {
  const gate = new MacGate(o);
  let stopSocket: (() => void) | null = null;

  const attach = (tunnel: Carrier | null) => {
    stopSocket?.();
    stopSocket = null;
    if (!tunnel) {
      // A use the person allowed belongs to the connection it was allowed on; a new one asks again.
      gate.end();
      o.commands?.attach(null);
      return;
    }
    const socket: Socket = tunnelSocket(tunnel, MAC_NAMESPACE, {
      device: o.device,
      commands: !!o.commands,
    });
    socket.on('connect', () => {
      o.log('info', 'mac: connected');
      // First the ends the server missed, then the jobs still running, so it closes as lost only
      // the ones this computer no longer has.
      o.commands?.attach((event) => {
        if (!socket.connected) return false;
        socket.emit(MAC_JOB_EVENT, event);
        return true;
      });
      socket.emit(MAC_JOBS_EVENT, { running: o.commands?.running().map((j) => j.id) ?? [] });
    });
    socket.on(MAC_EVENT, (req: unknown, ack: unknown) => {
      if (typeof ack !== 'function') return;
      void gate.handle(req).then((r) => (ack as (r: unknown) => void)(r));
    });
    socket.on('disconnect', (reason) => {
      // A use the person allowed belongs to this connection; a new one asks again. Jobs go on.
      gate.end();
      o.commands?.attach(null);
      o.log('info', `mac: disconnected (${reason})`);
    });
    socket.on('connect_error', (err) => o.log('warn', `mac: ${err.message}`));
    socket.connect();
    stopSocket = () => socket.disconnect();
  };

  const unsubscribe = o.tunnel(attach);
  return {
    gate,
    stop() {
      unsubscribe();
      stopSocket?.();
      stopSocket = null;
      o.commands?.attach(null);
      gate.close();
    },
  };
}

const SETTING_FILE = 'mac.json';

function readSetting(dir: string): { on?: unknown; commands?: unknown } {
  try {
    return JSON.parse(readFileSync(join(dir, SETTING_FILE), 'utf8')) as { on?: unknown; commands?: unknown };
  } catch {
    return {};
  }
}

/** Whether the person lets the bots of the server this app connects to use this Mac; off until they say. */
export function readMacOn(dir: string): boolean {
  return readSetting(dir).on === true;
}

export function writeMacOn(dir: string, on: boolean) {
  writeFileSync(join(dir, SETTING_FILE), JSON.stringify({ ...readSetting(dir), on }), { mode: 0o600 });
}

/** Whether those bots may also run commands here; off until the person says, and only with the Mac on. */
export function readCommandsOn(dir: string): boolean {
  return readSetting(dir).commands === true;
}

export function writeCommandsOn(dir: string, commands: boolean) {
  writeFileSync(join(dir, SETTING_FILE), JSON.stringify({ ...readSetting(dir), commands }), { mode: 0o600 });
}
