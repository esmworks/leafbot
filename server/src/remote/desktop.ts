/**
 * Questions the server started by the desktop app asks the app over its IPC channel, for what only
 * the app holds: the Leaf Bot account's session (an install code for a new server), this computer's
 * own settings (whether the app opens at login) and the storage of the bots' browsers in the app. Each request carries an id; the app
 * answers on `DESK_REPLY` with the same id.
 */
import { randomUUID } from 'node:crypto';

export const DESK_ASK = 'leafbot:desk';
export const DESK_REPLY = 'leafbot:desk-reply';

export type DeskRequest =
  /** A one-time code that links a new server to the person's account; null while signed out. */
  | { op: 'installCode'; name: string }
  /** This computer: whether the app opens at login and whether it is signed in to the account. */
  | { op: 'thisComputer' }
  | { op: 'openAtLogin'; on: boolean }
  /** Forgets what a removed bot's browser in the app kept: its sign-ins, site data and cache. */
  | { op: 'forgetBrowser'; botId: string }
  /** Forgets what a cleared or deleted browser profile kept in the app, shared by its bots. */
  | { op: 'forgetBrowserProfile'; profileId: string };

export interface DeskAnswers {
  installCode: { code: string | null };
  thisComputer: { openAtLogin: boolean; signedIn: boolean; platform: string };
  openAtLogin: { openAtLogin: boolean };
  forgetBrowser: { ok: true };
  forgetBrowserProfile: { ok: true };
}

interface Reply {
  channel: typeof DESK_REPLY;
  id: string;
  ok: boolean;
  value?: unknown;
  error?: string;
}

const waiting = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
let listening = false;

function listen() {
  if (listening) return;
  listening = true;
  process.on('message', (m: unknown) => {
    const r = m as Partial<Reply> | null;
    if (!r || r.channel !== DESK_REPLY || typeof r.id !== 'string') return;
    const w = waiting.get(r.id);
    if (!w) return;
    waiting.delete(r.id);
    if (r.ok) w.resolve(r.value);
    else w.reject(new Error(r.error || 'desktop'));
  });
}

/** Whether a desktop app started this server and can be asked. */
export const deskAvailable = () => typeof process.send === 'function' && process.connected !== false;

/** Asks the desktop app; rejects when there is none, it does not answer in time, or it fails. */
export function askDesk<K extends DeskRequest['op']>(
  request: Extract<DeskRequest, { op: K }>,
  timeoutMs = 20_000,
): Promise<DeskAnswers[K]> {
  const send = process.send?.bind(process);
  if (!send || !deskAvailable()) return Promise.reject(new Error('no desktop'));
  listen();
  const id = randomUUID();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      waiting.delete(id);
      reject(new Error('desktop did not answer'));
    }, timeoutMs);
    waiting.set(id, {
      resolve: (v) => {
        clearTimeout(timer);
        resolve(v as DeskAnswers[K]);
      },
      reject: (e) => {
        clearTimeout(timer);
        reject(e);
      },
    });
    send({ channel: DESK_ASK, id, ...request }, undefined, undefined, (e) => {
      if (!e) return;
      waiting.delete(id);
      clearTimeout(timer);
      reject(e);
    });
  });
}
