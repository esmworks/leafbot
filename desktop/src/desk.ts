/**
 * Answers this computer's own server when it asks the app for what only the app holds (see
 * server/src/remote/desktop.ts): an install code from the person's account for a server the setup
 * bot installs, this computer's settings for the "this computer" setup, and the removal of a deleted
 * bot's browser storage. Each question carries an id, and the answer goes back on the reply channel
 * with the same id.
 */

export const DESK_ASK = 'leafbot:desk';
export const DESK_REPLY = 'leafbot:desk-reply';

export interface DeskDeps {
  /** Null while the app is signed out of the account. */
  installCode(name: string): Promise<string | null>;
  signedIn(): boolean;
  openAtLogin(): boolean;
  setOpenAtLogin(on: boolean): void;
  platform: string;
  /** Forgets what a removed bot's browser in this app kept: its sign-ins, site data and cache. */
  forgetBrowser(botId: string): Promise<void>;
  /** Forgets what a cleared or deleted browser profile kept, which the bots on it shared. */
  forgetBrowserProfile(profileId: string): Promise<void>;
}

export interface DeskReply {
  channel: typeof DESK_REPLY;
  id: string;
  ok: boolean;
  value?: unknown;
  error?: string;
}

/** The question in a message from the server, or null for any other message. */
export function deskQuestion(m: unknown): { id: string; op: string; [k: string]: unknown } | null {
  if (!m || typeof m !== 'object') return null;
  const q = m as Record<string, unknown>;
  if (q.channel !== DESK_ASK || typeof q.id !== 'string' || typeof q.op !== 'string') return null;
  return q as { id: string; op: string };
}

/** A server's name for the account: what the person called it, kept short. */
const serverName = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 80) : 'Leaf Bot');

export async function answerDesk(
  q: { id: string; op: string; [k: string]: unknown },
  d: DeskDeps,
): Promise<DeskReply> {
  const reply = (value: unknown): DeskReply => ({ channel: DESK_REPLY, id: q.id, ok: true, value });
  try {
    switch (q.op) {
      case 'installCode':
        return reply({ code: d.signedIn() ? await d.installCode(serverName(q.name)) : null });
      case 'thisComputer':
        return reply({ openAtLogin: d.openAtLogin(), signedIn: d.signedIn(), platform: d.platform });
      case 'openAtLogin':
        if (typeof q.on !== 'boolean') throw new Error('on must be true or false');
        d.setOpenAtLogin(q.on);
        return reply({ openAtLogin: d.openAtLogin() });
      case 'forgetBrowser':
        if (typeof q.botId !== 'string' || !q.botId) throw new Error('botId is missing');
        await d.forgetBrowser(q.botId);
        return reply({ ok: true });
      case 'forgetBrowserProfile':
        // The id names a storage partition, so only the server's own id shape is taken.
        if (typeof q.profileId !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(q.profileId))
          throw new Error('profileId is missing');
        await d.forgetBrowserProfile(q.profileId);
        return reply({ ok: true });
      default:
        throw new Error(`unknown question ${q.op}`);
    }
  } catch (e) {
    return { channel: DESK_REPLY, id: q.id, ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
