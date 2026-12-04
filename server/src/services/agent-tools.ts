import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { access, chmod, mkdir, readdir, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import { eq } from 'drizzle-orm';
import { ACP_AGENTS, type AcpAgentSignIn, type AcpAgentTool, type AcpAgentToolEntry } from '@leafbot/shared';
import type { Ctx } from '../context';
import { schema } from '../db';
import { agentEnv, shellPath } from '../engine/acp';
import {
  AGENT_TOOLS,
  exec,
  installedBy,
  latestVersion,
  newer,
  ownToolsDir,
  parseVersion,
  readVersion,
  setOwnToolsDir,
  signedIn,
  updateCommand,
  which,
  type AgentTool,
  type Exec,
  type InstalledBy,
} from '../engine/agent-tools';
import {
  antigravityHome,
  antigravitySignInFiles,
  antigravityTokenPath,
  startAntigravityLogin,
  type AntigravityLogin,
} from '../engine/antigravity';
import { codexAccount, startCodexLogin, type CodexLogin } from '../engine/codex-account';
import { DEFAULT_LOCALE } from '@leafbot/shared';
import { translator, type T } from '../i18n';
import { serverCodexHome } from './codex-accounts';
import { HttpError } from '../util';

const HIDDEN_KEY = 'acp.agents.hidden';
const HIDDEN_MODELS_KEY = 'acp.models.hidden';
/** A newest version found is kept this long, and a failed look this long, before looking again. */
const LATEST_KEEP_MS = 60 * 60_000;
const LATEST_RETRY_MS = 5 * 60_000;
/** Whether the person is signed in is read again after this long, so a sign-in shows soon. */
const SIGNED_IN_KEEP_MS = 15_000;
/** Codex's account is read by starting Codex, so it is kept longer; a sign-in or out forgets it. */
const ACCOUNT_KEEP_MS = 60_000;
/** How long an install or update has before it is given up on. */
const JOB_TIMEOUT_MS = 10 * 60_000;
/** How long a sign-in in the browser is waited for. */
const SIGN_IN_TIMEOUT_MS = 10 * 60_000;

export interface AgentToolOptions {
  /** The PATH tools are looked for on; tests choose. */
  path?: () => Promise<string>;
  run?: Exec;
  fetcher?: typeof fetch;
  home?: string;
  now?: () => number;
  platform?: NodeJS.Platform;
  arch?: string;
  /** Where the app installs tools itself; `<data>/agent-tools` unless a test says. */
  toolsDir?: string;
  /** Opens a terminal window running a command; tests see what it would run. */
  openTerminal?: (command: string) => Promise<boolean>;
  /** Opens a page in the browser of this computer; tests see what it would open. */
  openPage?: (url: string) => Promise<boolean>;
  /** Codex's account and sign-in; tests give their own. */
  codex?: {
    account: typeof codexAccount;
    login: typeof startCodexLogin;
  };
  version?: string;
  /** Antigravity's sign-in; tests give their own. */
  antigravityLogin?: typeof startAntigravityLogin;
  /** The owner's language, for what a sign-in that ended by itself tells. */
  translate?: () => Promise<T>;
}

/** Most a release file may weigh before its download is given up on. */
const MAX_ARCHIVE_BYTES = 1024 * 1024 * 1024;

/** Quotes a word for a POSIX shell. */
export function shellWord(w: string): string {
  return /^[A-Za-z0-9_./:=@-]+$/.test(w) ? w : `'${w.replace(/'/g, `'\\''`)}'`;
}

/**
 * Opens Terminal on a Mac running a command, through a `.command` file it opens like any other:
 * telling Terminal what to type would need the person's leave to control it.
 */
async function macTerminal(command: string): Promise<boolean> {
  const dir = join(tmpdir(), 'leafbot-sign-in');
  await mkdir(dir, { recursive: true });
  const file = join(dir, `sign-in-${Date.now()}.command`);
  await writeFile(file, `#!/bin/sh\nclear\n${command}\n`, 'utf8');
  await chmod(file, 0o700);
  return new Promise((resolve) => execFile('open', [file], { timeout: 15_000 }, (err) => resolve(!err)));
}

/** Opens a page in this computer's browser. */
function openOnHost(url: string, platform: NodeJS.Platform): Promise<boolean> {
  const [cmd, args] =
    platform === 'darwin'
      ? ['open', [url]]
      : platform === 'win32'
        ? ['cmd', ['/c', 'start', '', url]]
        : ['xdg-open', [url]];
  return new Promise((resolve) => execFile(cmd, args, { timeout: 15_000 }, (err) => resolve(!err)));
}

type Job = { kind: 'install' | 'update'; running: boolean; error: string | null; done: Promise<void> };
type Login = {
  url: string;
  code: string | null;
  /** The page ends with a code the person pastes back (`submitSignInCode`). */
  paste?: boolean;
  login: Pick<CodexLogin, 'done' | 'cancel'>;
  submit?: AntigravityLogin['submit'];
};

/**
 * The built-in agents' command-line tools on this computer: their versions, newer ones, sign-in,
 * installing and updating them, and hiding the agents or the models the person does not want offered.
 */
export class AgentToolService {
  private hiddenMemo: string[] | undefined;
  private hiddenModelsMemo: Record<string, string[]> | undefined;
  private versions = new Map<string, { key: string; version: string | null }>();
  private latests = new Map<string, { at: number; version: string | null }>();
  private signIns = new Map<
    string,
    { at: number; value: Promise<{ signedIn: boolean | null; account?: string }> }
  >();
  private jobs = new Map<string, Job>();
  private logins = new Map<string, Login>();
  private loginErrors = new Map<string, string>();

  constructor(
    private ctx: Ctx,
    private opts: AgentToolOptions = {},
  ) {
    setOwnToolsDir(opts.toolsDir ?? join(ctx.config.dataDir, 'agent-tools'));
  }

  private now() {
    return this.opts.now?.() ?? Date.now();
  }

  private platform() {
    return this.opts.platform ?? process.platform;
  }

  private async env(id: string): Promise<NodeJS.ProcessEnv> {
    const path = await (this.opts.path ?? shellPath)();
    const home = id === 'codex' ? serverCodexHome(this.ctx.config) : undefined;
    if (home) await mkdir(home, { recursive: true, mode: 0o700 });
    return {
      ...agentEnv({ ...process.env, PATH: path }, id),
      ...AGENT_TOOLS[id]?.quiet,
      ...(home && { CODEX_HOME: home }),
    };
  }

  /** Codex's program and the variables it starts with, for signing in accounts of its own; null when not here. */
  async codexRun(): Promise<{ file: string; env: NodeJS.ProcessEnv } | null> {
    const file = await this.where('codex');
    if (!file) return null;
    const { CODEX_HOME: _, ...env } = await this.env('codex');
    return { file, env };
  }

  /** Where a built-in agent's tool is; null when it is not on this computer. */
  async where(id: string): Promise<string | null> {
    const tool = AGENT_TOOLS[id];
    if (!tool) return null;
    return which(tool.cli, await (this.opts.path ?? shellPath)());
  }

  async hidden(): Promise<string[]> {
    if (this.hiddenMemo) return this.hiddenMemo;
    const value = await this.readKv(HIDDEN_KEY);
    const list = (value as { ids?: unknown } | undefined)?.ids;
    this.hiddenMemo = Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
    return this.hiddenMemo;
  }

  private async readKv(key: string): Promise<unknown> {
    const [row] = await this.ctx.db.select().from(schema.kv).where(eq(schema.kv.key, key)).limit(1);
    return row?.value;
  }

  private async writeKv(key: string, value: Record<string, unknown>) {
    await this.ctx.db
      .insert(schema.kv)
      .values({ key, value })
      .onConflictDoUpdate({ target: schema.kv.key, set: { value } });
  }

  /** Hides a built-in agent from what bots may pick, or offers it again; its tool stays installed. */
  async setHidden(id: string, hide: boolean): Promise<void> {
    if (!AGENT_TOOLS[id]) throw new HttpError(404, 'error.notFound');
    const ids = new Set(await this.hidden());
    if (hide) ids.add(id);
    else ids.delete(id);
    const value = { ids: [...ids] };
    await this.writeKv(HIDDEN_KEY, value);
    this.hiddenMemo = value.ids;
  }

  /** The models of an agent the person keeps out of the model menu. */
  async hiddenModels(id: string): Promise<string[]> {
    if (!this.hiddenModelsMemo) {
      const raw = (await this.readKv(HIDDEN_MODELS_KEY)) as { byAgent?: unknown } | undefined;
      const by =
        raw?.byAgent && typeof raw.byAgent === 'object' ? (raw.byAgent as Record<string, unknown>) : {};
      this.hiddenModelsMemo = Object.fromEntries(
        Object.entries(by).map(([k, v]) => [
          k,
          Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [],
        ]),
      );
    }
    return this.hiddenModelsMemo[id] ?? [];
  }

  async setModelHidden(id: string, model: string, hide: boolean): Promise<string[]> {
    if (!AGENT_TOOLS[id]) throw new HttpError(404, 'error.notFound');
    const list = new Set(await this.hiddenModels(id));
    if (hide) list.add(model);
    else list.delete(model);
    const next = [...list];
    const byAgent = { ...this.hiddenModelsMemo, [id]: next };
    await this.writeKv(HIDDEN_MODELS_KEY, { byAgent });
    this.hiddenModelsMemo = byAgent;
    return next;
  }

  /** The version of the tool at a path; read again only once its file changes. */
  private async version(id: string, file: string): Promise<string | null> {
    const s = await stat(file).catch(() => null);
    const key = `${file}:${s?.mtimeMs ?? 0}:${s?.size ?? 0}`;
    const kept = this.versions.get(id);
    if (kept?.key === key) return kept.version;
    const version = await readVersion(file, await this.env(id), this.opts.run ?? exec);
    this.versions.set(id, { key, version });
    return version;
  }

  private async latest(id: string): Promise<string | null> {
    const source = AGENT_TOOLS[id]?.latest;
    if (!source) return null;
    const kept = this.latests.get(id);
    if (kept && this.now() - kept.at < (kept.version ? LATEST_KEEP_MS : LATEST_RETRY_MS)) return kept.version;
    const version = await latestVersion(source, {
      ...(this.opts.fetcher && { fetcher: this.opts.fetcher }),
      ...(this.opts.home && { home: this.opts.home }),
    });
    this.latests.set(id, { at: this.now(), version });
    return version;
  }

  /** Whether the person is signed in, and to which account when the tool tells. */
  private async signedIn(id: string, file: string): Promise<{ signedIn: boolean | null; account?: string }> {
    const kept = this.signIns.get(id);
    const keep = id === 'codex' ? ACCOUNT_KEEP_MS : SIGNED_IN_KEEP_MS;
    if (kept && this.now() - kept.at < keep) return kept.value;
    const value = this.env(id).then(async (env) => {
      // Its sign-in is a file in the app's data folder; whether Google still honours it shows at a turn.
      if (id === 'antigravity')
        return {
          signedIn: await access(antigravityTokenPath(this.antigravityHome())).then(
            () => true,
            () => false,
          ),
        };
      if (id === 'codex') {
        const read = await (this.opts.codex?.account ?? codexAccount)(file, env, {
          version: this.opts.version ?? '0.16.1',
        });
        if (read)
          return {
            signedIn: read.signedIn,
            ...(read.email ? { account: read.email } : read.apiKey ? { account: 'apiKey' } : {}),
          };
      }
      return {
        signedIn: await signedIn(AGENT_TOOLS[id]!, file, env, {
          ...(this.opts.run && { run: this.opts.run }),
          ...(this.opts.home && { home: this.opts.home }),
        }),
      };
    });
    this.signIns.set(id, { at: this.now(), value });
    return value;
  }

  /** Whether the app can install this tool itself here. */
  private installable(tool: AgentTool): boolean {
    const shipped = !!tool.npm || !!tool.archive?.asset(this.platform(), this.arch());
    return shipped && !!ownToolsDir() && this.platform() !== 'win32';
  }

  private arch() {
    return this.opts.arch ?? process.arch;
  }

  /** Where Antigravity keeps its sign-in and history. */
  antigravityHome(): string {
    return antigravityHome(this.ctx.config.dataDir);
  }

  /** What is known of a built-in agent's tool; null for an id that is none or a tool not installed. */
  async state(id: string): Promise<AcpAgentTool | null> {
    const tool = AGENT_TOOLS[id];
    const file = await this.where(id);
    if (!tool || !file) return null;
    const [version, latest, signed, by, hiddenModels] = await Promise.all([
      this.version(id, file),
      this.latest(id),
      this.signedIn(id, file),
      installedBy(file),
      this.hiddenModels(id),
    ]);
    const job = this.jobs.get(id);
    const out = !!version && !!latest && newer(latest, version);
    const own = by === 'leafbot';
    const how = updateCommand(tool, file, by);
    const login = this.logins.get(id);
    const loginError = this.loginErrors.get(id);
    return {
      version,
      latest: out ? latest : null,
      signedIn: signed.signedIn,
      ...(signed.account && { account: signed.account }),
      path: file,
      ...(own && { own: true }),
      ...(out && { update: { command: how.manual, runs: own ? this.installable(tool) : !!how.run } }),
      ...(job?.running && { updating: true }),
      ...(job?.error && { updateError: job.error }),
      ...(tool.signIn && { signIn: [tool.cli, ...tool.signIn].join(' ') }),
      ...(tool.signOut && { signOut: true }),
      ...(login && {
        signingIn: {
          url: login.url,
          ...(login.code && { code: login.code }),
          ...(login.paste && { paste: true }),
        },
      }),
      ...(loginError && { signInError: loginError }),
      hiddenModels,
    };
  }

  /** Every built-in agent, installed or not, as the settings list them. */
  async entries(): Promise<AcpAgentToolEntry[]> {
    const hidden = new Set(await this.hidden());
    return Promise.all(
      ACP_AGENTS.map(async (a): Promise<AcpAgentToolEntry> => {
        const tool = AGENT_TOOLS[a.id];
        const state = await this.state(a.id);
        const job = this.jobs.get(a.id);
        return {
          id: a.id,
          name: a.name,
          hidden: hidden.has(a.id),
          tool: state,
          ...(!state && {
            install: {
              runs: this.installable(tool),
              command: tool.npm ? `npm install -g ${tool.npm}` : '',
            },
          }),
          ...(!state && job?.running && { installing: true }),
          ...(!state && job?.error && { installError: job.error }),
        };
      }),
    );
  }

  /** Forgets what was read about a tool, so the next look reads it anew. */
  forget(id: string) {
    this.versions.delete(id);
    this.signIns.delete(id);
  }

  /** Looks for a newer version now, past the hour the last look is kept. */
  async check(id: string): Promise<AcpAgentTool | null> {
    if (!AGENT_TOOLS[id]) throw new HttpError(404, 'error.notFound');
    this.latests.delete(id);
    this.forget(id);
    return this.state(id);
  }

  /**
   * Updates a tool in the background: the app's own copy by installing the new version beside it,
   * one the person installed with its own update command. Its outcome shows in the tool's state.
   */
  async update(id: string): Promise<void> {
    const tool = AGENT_TOOLS[id];
    const file = await this.where(id);
    if (!tool || !file) throw new HttpError(404, 'error.notFound');
    if (this.jobs.get(id)?.running) return;
    const by: InstalledBy = await installedBy(file);
    if (by === 'leafbot') return this.install(id);
    const how = updateCommand(tool, file, by);
    if (!how.run) throw new HttpError(400, 'acpAgent.updateByHand');
    const { file: cmd, args } = how.run;
    const env = await this.env(id);
    this.startJob(id, 'update', async () => {
      const r = await (this.opts.run ?? exec)(cmd, args, { env, timeout: JOB_TIMEOUT_MS });
      if (r.code !== 0) throw new Error(r.stderr.trim() || r.stdout.trim() || `exit ${r.code}`);
    });
  }

  private startJob(id: string, kind: Job['kind'], work: () => Promise<void>) {
    const job: Job = { kind, running: true, error: null, done: Promise.resolve() };
    job.done = work().then(
      () => {
        job.running = false;
      },
      (err: unknown) => {
        job.running = false;
        job.error = String((err as Error).message ?? err).slice(-500);
      },
    );
    void job.done.then(() => {
      this.forget(id);
      this.latests.delete(id);
    });
    this.jobs.set(id, job);
  }

  /**
   * Installs a tool's newest version into the app's own folder, with npm (install scripts off) or
   * from its release file, and points the tool's link at it once it has printed its version: until
   * then the version in use stays. Older versions are removed after.
   */
  async install(id: string): Promise<void> {
    const tool = AGENT_TOOLS[id];
    const base = ownToolsDir();
    if (!tool || !base || !this.installable(tool)) throw new HttpError(400, 'agentTools.cannotInstall');
    if (this.jobs.get(id)?.running) return;
    const env = await this.env(id);
    const run = this.opts.run ?? exec;
    const home = join(base, id);
    if (tool.archive) {
      const archive = tool.archive;
      this.startJob(id, 'install', async () => {
        const release = await this.release(archive.releases, archive.asset(this.platform(), this.arch())!);
        const dir = join(home, `${release.version}-${this.now().toString(36)}`);
        await mkdir(dir, { recursive: true });
        await this.unpack(dir, release, run, env).catch(async (err: unknown) => {
          await rm(dir, { recursive: true, force: true });
          throw err;
        });
        await this.useVersion(tool, home, dir, join(dir, archive.program), env, run);
      });
      return;
    }
    if (!tool.npm) throw new HttpError(400, 'agentTools.cannotInstall');
    const path = await (this.opts.path ?? shellPath)();
    const npm = await which('npm', path);
    if (!npm) throw new HttpError(400, 'agentTools.noNpm');
    const pkg = tool.npm;
    this.startJob(id, 'install', async () => {
      this.latests.delete(id);
      const version = (await this.latest(id)) ?? 'latest';
      const dir = join(home, `${version}-${this.now().toString(36)}`);
      await mkdir(dir, { recursive: true });
      try {
        const r = await run(
          npm,
          [
            'install',
            '--prefix',
            dir,
            '--ignore-scripts',
            '--save-exact',
            '--no-audit',
            '--no-fund',
            '--loglevel=error',
            `${pkg}@${version}`,
          ],
          { env, timeout: JOB_TIMEOUT_MS },
        );
        if (r.code !== 0) throw new Error(r.stderr.trim() || r.stdout.trim() || `exit ${r.code}`);
      } catch (err) {
        await rm(dir, { recursive: true, force: true });
        throw err;
      }
      const native = tool.native?.(this.platform(), this.arch());
      const program = native
        ? join(dir, 'node_modules', ...native)
        : join(dir, 'node_modules', '.bin', tool.cli);
      await this.useVersion(tool, home, dir, program, env, run);
    });
  }

  /**
   * Points a tool's link at the program of a version just installed, once it has printed its version,
   * and removes the versions before it; a version that does not answer is removed instead.
   */
  private async useVersion(
    tool: AgentTool,
    home: string,
    dir: string,
    program: string,
    env: NodeJS.ProcessEnv,
    run: Exec,
  ) {
    try {
      if (!(await readVersion(program, env, run))) throw new Error(`${tool.cli} --version`);
      const bin = join(home, 'bin');
      await mkdir(bin, { recursive: true });
      const link = join(bin, tool.cli);
      await rm(`${link}.new`, { force: true });
      await symlink(program, `${link}.new`);
      await rename(`${link}.new`, link);
    } catch (err) {
      await rm(dir, { recursive: true, force: true });
      throw err;
    }
    for (const name of await readdir(home)) {
      if (name !== 'bin' && join(home, name) !== dir)
        await rm(join(home, name), { recursive: true, force: true });
    }
  }

  /**
   * A GitHub repository's latest release file for this computer: its address, which must be the
   * repository's own download, and the SHA-256 GitHub gives for it, which the download must match.
   */
  private async release(
    repo: string,
    asset: string,
  ): Promise<{ version: string; url: string; sha256: string; size: number }> {
    const fetcher = this.opts.fetcher ?? fetch;
    const r = await fetcher(`https://api.github.com/repos/${repo}/releases/latest`, {
      headers: { accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(15_000),
    });
    if (!r.ok) throw new Error(`GitHub ${r.status}`);
    const rel = (await r.json()) as {
      tag_name?: unknown;
      assets?: { name?: unknown; browser_download_url?: unknown; digest?: unknown; size?: unknown }[];
    };
    const version = typeof rel.tag_name === 'string' ? rel.tag_name.replace(/^v/, '') : '';
    const file = rel.assets?.find((a) => a.name === asset);
    const url = typeof file?.browser_download_url === 'string' ? file.browser_download_url : '';
    const sha256 =
      typeof file?.digest === 'string' ? /^sha256:([0-9a-f]{64})$/.exec(file.digest)?.[1] : undefined;
    const size = typeof file?.size === 'number' ? file.size : 0;
    if (
      parseVersion(version) !== version ||
      !url.startsWith(`https://github.com/${repo}/releases/download/`) ||
      !sha256 ||
      size <= 0 ||
      size > MAX_ARCHIVE_BYTES
    )
      throw new Error(`${repo}: ${asset}`);
    return { version, url, sha256, size };
  }

  /** Downloads a release file into a folder, checks it against its SHA-256 and unpacks it there. */
  private async unpack(
    dir: string,
    release: { url: string; sha256: string; size: number },
    run: Exec,
    env: NodeJS.ProcessEnv,
  ) {
    const fetcher = this.opts.fetcher ?? fetch;
    const r = await fetcher(release.url, { redirect: 'follow', signal: AbortSignal.timeout(JOB_TIMEOUT_MS) });
    if (!r.ok || !r.body) throw new Error(`${release.url}: ${r.status}`);
    const file = join(dir, 'release.tar.gz');
    const hash = createHash('sha256');
    let bytes = 0;
    const count = new Transform({
      transform(chunk: Buffer, _enc, next) {
        bytes += chunk.length;
        if (bytes > release.size) return next(new Error(`${release.url}: too large`));
        hash.update(chunk);
        next(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(r.body as WebReadableStream), count, createWriteStream(file));
    if (hash.digest('hex') !== release.sha256) throw new Error(`${release.url}: SHA-256`);
    const t = await run('tar', ['-xzf', file, '-C', dir], { env, timeout: JOB_TIMEOUT_MS });
    if (t.code !== 0) throw new Error(t.stderr.trim() || `tar ${t.code}`);
    await rm(file, { force: true });
  }

  /** The job under way, for tests. */
  async settled(id: string): Promise<void> {
    await this.jobs.get(id)?.done;
  }

  /**
   * Starts signing in to a tool. Codex signs in through its own app server: on this computer its
   * page opens in the browser; from another device the person gets a page and a code to enter.
   * Antigravity gives Google's page, which ends with a code the person pastes back here; on this
   * computer the page opens in the browser. The other tools open a terminal with their sign-in
   * command; elsewhere the command is told. The tool stores its own login.
   */
  async signIn(id: string, o: { local: boolean } = { local: true }): Promise<AcpAgentSignIn> {
    const tool = AGENT_TOOLS[id];
    const file = await this.where(id);
    if (!tool?.signIn || !file) throw new HttpError(404, 'error.notFound');
    const command = [tool.cli, ...tool.signIn].join(' ');
    this.loginErrors.delete(id);
    if (id === 'antigravity') {
      let current = this.logins.get(id);
      if (!current) {
        const home = this.antigravityHome();
        await mkdir(home, { recursive: true, mode: 0o700 });
        const login = await (this.opts.antigravityLogin ?? startAntigravityLogin)(file, await this.env(id), {
          home,
          timeoutMs: SIGN_IN_TIMEOUT_MS,
        }).catch(async (err: unknown) => {
          const key = String((err as Error).message);
          throw new HttpError(502, key === 'agentTools.googleNoLink' ? key : 'agentTools.googleFailed');
        });
        current = { url: login.url, code: null, paste: true, login, submit: login.submit };
        this.logins.set(id, current);
        void login.done.then(async (r) => {
          if (this.logins.get(id)?.login === login) this.logins.delete(id);
          if (!r.ok && r.error) {
            const t = (await this.opts.translate?.().catch(() => null)) ?? translator(DEFAULT_LOCALE);
            this.loginErrors.set(id, t(r.error));
          }
          this.forget(id);
        });
      }
      const opened = o.local
        ? await (this.opts.openPage ?? ((u) => openOnHost(u, this.platform())))(current.url)
        : false;
      return { opened, command, url: current.url, paste: true };
    }
    if (id === 'codex') {
      const mode = o.local ? 'browser' : 'code';
      let current = this.logins.get(id);
      if (current && (mode === 'code') !== !!current.code) {
        current.login.cancel();
        current = undefined;
      }
      if (!current) {
        const login = await (this.opts.codex?.login ?? startCodexLogin)(file, await this.env(id), {
          version: this.opts.version ?? '0.16.1',
          mode,
          timeoutMs: SIGN_IN_TIMEOUT_MS,
        });
        current = { url: login.url, code: login.code, login };
        this.logins.set(id, current);
        void login.done.then((r) => {
          if (this.logins.get(id)?.login === login) this.logins.delete(id);
          if (!r.ok && r.error) this.loginErrors.set(id, r.error.slice(0, 300));
          this.forget(id);
        });
      }
      const opened =
        mode === 'browser'
          ? await (this.opts.openPage ?? ((u) => openOnHost(u, this.platform())))(current.url)
          : false;
      return { opened, command, url: current.url, ...(current.code && { code: current.code }) };
    }
    const shell = [file, ...tool.signIn].map(shellWord).join(' ');
    const opened =
      this.opts.openTerminal || this.platform() === 'darwin'
        ? await (this.opts.openTerminal ?? macTerminal)(shell)
        : false;
    this.signIns.delete(id);
    return { opened, command };
  }

  /** Ends a sign-in in the browser that is still waiting. */
  cancelSignIn(id: string) {
    this.logins.get(id)?.login.cancel();
  }

  /**
   * Hands a sign-in that waits for it what the person pasted from the page it ended on; the
   * outcome shows in the tool's state once the tool has checked it with Google.
   */
  submitSignInCode(id: string, code: string) {
    const login = this.logins.get(id);
    if (!login?.submit) throw new HttpError(409, 'agentTools.googleNotWaiting');
    if (!login.submit(code)) throw new HttpError(400, 'agentTools.googleBadCode');
  }

  /**
   * Signs out of a tool with its own command. Antigravity's sign-in is removed from the app's data
   * folder: Google still honours it until it expires or the person removes the app's access in
   * their Google account.
   */
  async signOut(id: string): Promise<void> {
    const tool = AGENT_TOOLS[id];
    const file = await this.where(id);
    if (!tool?.signOut || !file) throw new HttpError(404, 'error.notFound');
    if (id === 'antigravity') {
      this.cancelSignIn(id);
      for (const f of antigravitySignInFiles(this.antigravityHome())) await rm(f, { force: true });
      this.forget(id);
      return;
    }
    const r = await (this.opts.run ?? exec)(file, tool.signOut, { env: await this.env(id), timeout: 30_000 });
    this.forget(id);
    if (r.code !== 0)
      throw new HttpError(500, 'agentTools.signOutFailed', {
        detail: (r.stderr || r.stdout).trim().slice(-300),
      });
  }
}
