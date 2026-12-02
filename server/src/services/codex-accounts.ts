import { mkdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { ProviderSignIn } from '@leafbot/shared';
import type { Ctx } from '../context';
import { codexAccount, startCodexLogin, type CodexLogin } from '../engine/codex-account';
import { HttpError, newId } from '../util';
import type { AiAccountService } from './ai-accounts';

/** The provider name Codex accounts are kept under among the AI accounts. */
export const CODEX = 'codex';
/** A sign-in nobody finishes is dropped after this long. */
const SIGN_IN_MS = 15 * 60 * 1000;
/** Account ids become folder names: only these characters are ever joined into a path. */
const SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/;

/**
 * The server's own Codex login: the computer's (`~/.codex`) where the server runs on the owner's,
 * else a folder in the data folder, since the home folder of a server elsewhere is not kept.
 */
export function serverCodexHome(config: { dataDir: string; onUserComputer: boolean }): string | undefined {
  return config.onUserComputer ? undefined : join(config.dataDir, 'codex', 'home');
}

/** How the service reaches Codex: its program and the variables it starts with, without a home. */
export interface CodexRunner {
  run(): Promise<{ file: string; env: NodeJS.ProcessEnv } | null>;
  version: string;
  /** Tests give their own. */
  login?: typeof startCodexLogin;
  account?: typeof codexAccount;
}

interface Session extends ProviderSignIn {
  login: CodexLogin | null;
  timer: NodeJS.Timeout;
}

/**
 * ChatGPT plans, each signed in to Codex in a folder of its own (`CODEX_HOME`), so a bot runs on
 * the plan chosen for it rather than on whichever login the computer has. Codex itself signs in and
 * keeps the login there, as it does in the person's own home: the app sees no password or token,
 * only the account's e-mail, which it keeps to show which plan is which.
 *
 * Without an account chosen (and no default), a bot runs on the server's own Codex login: the
 * person's own `~/.codex` where the server runs on their computer, a folder in the data folder
 * elsewhere. Sign-ins are by a code entered on OpenAI's page from any device, since the browser
 * is seldom on the computer the server runs on.
 */
export class CodexAccountService {
  private sessions = new Map<string, Session>();

  constructor(
    private ctx: Ctx,
    private accounts: AiAccountService,
    private codex: CodexRunner,
  ) {}

  private get root() {
    return join(this.ctx.config.dataDir, 'codex');
  }

  serverHome(): string | undefined {
    return serverCodexHome(this.ctx.config);
  }

  /** The folder an account's login is kept in. */
  accountHome(id: string): string {
    if (!SAFE_ID.test(id)) throw new HttpError(400, 'error.accountNotFound');
    return join(this.root, 'accounts', id);
  }

  /** Where the bot's Codex keeps its login: the account it chose, else the default, else the server's. */
  async homeFor(botId: string | null | undefined): Promise<string | undefined> {
    const chosen = await this.accounts.chosenBy(botId ?? undefined);
    const row = await this.accounts.resolve(CODEX, chosen);
    return row ? this.accountHome(row.id) : this.serverHome();
  }

  /** Signs a plan in: as another account with a name, or an account again whose login ran out. */
  async start(opts: { add?: { label: string }; account?: string }): Promise<ProviderSignIn> {
    if (!opts.add && !opts.account) throw new HttpError(400, 'error.notFound');
    if (opts.account) {
      const row = await this.accounts.get(opts.account);
      if (row?.provider !== CODEX) throw new HttpError(404, 'error.accountNotFound');
    }
    const ran = await this.codex.run();
    if (!ran) throw new HttpError(400, 'engine.acpMissing', { agent: 'Codex', detail: '' });
    // One sign-in at a time: two would race to keep theirs.
    for (const s of this.sessions.values()) this.end(s, 'cancelled');
    // A new account signs in to a folder of its own, moved to its place once it has an id.
    const home = opts.account ? this.accountHome(opts.account) : join(this.root, 'pending', newId());
    await mkdir(home, { recursive: true, mode: 0o700 });
    const env = { ...ran.env, CODEX_HOME: home };
    const session: Session = {
      id: newId(),
      provider: CODEX,
      status: 'starting',
      url: null,
      userCode: null,
      needsPaste: false,
      error: null,
      login: null,
      timer: setTimeout(() => this.end(session, 'cancelled'), SIGN_IN_MS),
    };
    session.timer.unref();
    this.sessions.set(session.id, session);
    let login: CodexLogin;
    try {
      login = await (this.codex.login ?? startCodexLogin)(ran.file, env, {
        version: this.codex.version,
        mode: 'code',
        timeoutMs: SIGN_IN_MS,
      });
    } catch (err) {
      this.sessions.delete(session.id);
      clearTimeout(session.timer);
      if (!opts.account) await rm(home, { recursive: true, force: true });
      throw err;
    }
    session.login = login;
    session.url = login.url;
    session.userCode = login.code;
    session.status = 'waiting';
    void login.done.then(async (r) => {
      if (session.status === 'cancelled') {
        if (!opts.account) await rm(home, { recursive: true, force: true });
        return;
      }
      if (!r.ok) {
        session.error = r.error ?? null;
        if (!opts.account) await rm(home, { recursive: true, force: true });
        return this.end(session, 'error');
      }
      try {
        const who = await (this.codex.account ?? codexAccount)(ran.file, env, {
          version: this.codex.version,
        });
        const secret = JSON.stringify({ email: who?.email ?? null });
        if (opts.account) {
          await this.accounts.replaceSecret(opts.account, secret);
        } else {
          const row = await this.accounts.add(CODEX, opts.add!.label, secret);
          await mkdir(join(this.root, 'accounts'), { recursive: true, mode: 0o700 });
          await rename(home, this.accountHome(row.id));
        }
        this.end(session, 'done');
        this.ctx.bus.refresh({ scope: 'info' });
      } catch (err) {
        session.error = err instanceof Error ? err.message : String(err);
        this.end(session, 'error');
      }
    });
    return this.view(session);
  }

  /** Whether the sign-in under this id is one of Codex's. */
  owns(id: string): boolean {
    return this.sessions.has(id);
  }

  status(id: string): ProviderSignIn {
    const s = this.sessions.get(id);
    if (!s) throw new HttpError(404, 'error.notFound');
    return this.view(s);
  }

  cancel(id: string) {
    const s = this.sessions.get(id);
    if (s && (s.status === 'starting' || s.status === 'waiting')) this.end(s, 'cancelled');
  }

  /** Takes an account's login away with it, once the account itself is removed. */
  async removed(id: string): Promise<void> {
    await rm(this.accountHome(id), { recursive: true, force: true });
  }

  /** Ends sign-ins under way, as the server stops. */
  stop() {
    for (const s of this.sessions.values()) this.end(s, 'cancelled');
  }

  private end(session: Session, status: 'done' | 'error' | 'cancelled') {
    if (session.status === 'done' || session.status === 'error' || session.status === 'cancelled') return;
    session.status = status;
    clearTimeout(session.timer);
    if (status === 'cancelled') session.login?.cancel();
    // Kept a little longer so the app can read how it ended.
    setTimeout(() => this.sessions.delete(session.id), 60_000).unref();
  }

  private view(s: Session): ProviderSignIn {
    return {
      id: s.id,
      provider: s.provider,
      status: s.status,
      url: s.url,
      userCode: s.userCode,
      needsPaste: false,
      error: s.error,
    };
  }
}
