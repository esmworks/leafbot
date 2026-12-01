import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { eq } from 'drizzle-orm';
import type { AcpAgentTool } from '@leafbot/shared';
import type { Ctx } from '../context';
import { schema } from '../db';
import { agentEnv, shellPath } from '../engine/acp';
import {
  AGENT_TOOLS,
  exec,
  installedBy,
  latestVersion,
  newer,
  readVersion,
  signedIn,
  updateCommand,
  which,
  type Exec,
  type InstalledBy,
} from '../engine/agent-tools';
import { HttpError } from '../util';

const HIDDEN_KEY = 'acp.agents.hidden';
/** A newest version found is kept this long, and a failed look this long, before looking again. */
const LATEST_KEEP_MS = 60 * 60_000;
const LATEST_RETRY_MS = 5 * 60_000;
/** Whether the person is signed in is read again after this long, so a sign-in shows soon. */
const SIGNED_IN_KEEP_MS = 15_000;
/** How long an update command has before it is given up on. */
const UPDATE_TIMEOUT_MS = 10 * 60_000;

export interface AgentToolOptions {
  /** The PATH tools are looked for on; tests choose. */
  path?: () => Promise<string>;
  run?: Exec;
  fetcher?: typeof fetch;
  home?: string;
  now?: () => number;
  platform?: NodeJS.Platform;
  /** Opens a terminal window running a command; tests see what it would run. */
  openTerminal?: (command: string) => Promise<boolean>;
}

/** Quotes a word for a POSIX shell. */
export function shellWord(w: string): string {
  return /^[A-Za-z0-9_./:=@-]+$/.test(w) ? w : `'${w.replace(/'/g, `'\\''`)}'`;
}

/** Opens Terminal on a Mac with a command typed into it; elsewhere there is none to open. */
function macTerminal(command: string): Promise<boolean> {
  const quoted = command.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return new Promise((resolve) => {
    execFile(
      'osascript',
      [
        '-e',
        `tell application "Terminal" to do script "${quoted}"`,
        '-e',
        'tell application "Terminal" to activate',
      ],
      { timeout: 15_000 },
      (err) => resolve(!err),
    );
  });
}

/**
 * The built-in agents' command-line tools on this computer: their versions, newer ones, sign-in,
 * updating them and hiding the ones the person does not want offered.
 */
export class AgentToolService {
  private hiddenMemo: string[] | undefined;
  private versions = new Map<string, { key: string; version: string | null }>();
  private latests = new Map<string, { at: number; version: string | null }>();
  private signIns = new Map<string, { at: number; value: Promise<boolean | null> }>();
  private updates = new Map<string, { running: boolean; error: string | null; done: Promise<void> }>();

  constructor(
    private ctx: Ctx,
    private opts: AgentToolOptions = {},
  ) {}

  private now() {
    return this.opts.now?.() ?? Date.now();
  }

  private async env(id: string): Promise<NodeJS.ProcessEnv> {
    const path = await (this.opts.path ?? shellPath)();
    return { ...agentEnv({ ...process.env, PATH: path }, id), ...AGENT_TOOLS[id]?.quiet };
  }

  /** Where a built-in agent's tool is; null when it is not on this computer. */
  async where(id: string): Promise<string | null> {
    const tool = AGENT_TOOLS[id];
    if (!tool) return null;
    return which(tool.cli, await (this.opts.path ?? shellPath)());
  }

  async hidden(): Promise<string[]> {
    if (this.hiddenMemo) return this.hiddenMemo;
    const [row] = await this.ctx.db.select().from(schema.kv).where(eq(schema.kv.key, HIDDEN_KEY)).limit(1);
    const list = (row?.value as { ids?: unknown } | undefined)?.ids;
    this.hiddenMemo = Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
    return this.hiddenMemo;
  }

  /** Hides a built-in agent from what bots may pick, or offers it again; its tool stays installed. */
  async setHidden(id: string, hide: boolean): Promise<void> {
    if (!AGENT_TOOLS[id]) throw new HttpError(404, 'error.notFound');
    const ids = new Set(await this.hidden());
    if (hide) ids.add(id);
    else ids.delete(id);
    const value = { ids: [...ids] };
    await this.ctx.db
      .insert(schema.kv)
      .values({ key: HIDDEN_KEY, value })
      .onConflictDoUpdate({ target: schema.kv.key, set: { value } });
    this.hiddenMemo = value.ids;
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

  private async signedIn(id: string, file: string): Promise<boolean | null> {
    const kept = this.signIns.get(id);
    if (kept && this.now() - kept.at < SIGNED_IN_KEEP_MS) return kept.value;
    const value = this.env(id).then((env) =>
      signedIn(AGENT_TOOLS[id]!, file, env, {
        ...(this.opts.run && { run: this.opts.run }),
        ...(this.opts.home && { home: this.opts.home }),
      }),
    );
    this.signIns.set(id, { at: this.now(), value });
    return value;
  }

  /** What is known of a built-in agent's tool; null for an id that is none or a tool not installed. */
  async state(id: string): Promise<AcpAgentTool | null> {
    const tool = AGENT_TOOLS[id];
    const file = await this.where(id);
    if (!tool || !file) return null;
    const [version, latest, signed, by] = await Promise.all([
      this.version(id, file),
      this.latest(id),
      this.signedIn(id, file),
      installedBy(file),
    ]);
    const job = this.updates.get(id);
    const out = !!version && !!latest && newer(latest, version);
    const how = updateCommand(tool, file, by);
    return {
      version,
      latest: out ? latest : null,
      signedIn: signed,
      ...(out && { update: { command: how.manual, runs: !!how.run } }),
      ...(job?.running && { updating: true }),
      ...(job?.error && { updateError: job.error }),
      ...(tool.signIn && { signIn: [tool.cli, ...tool.signIn].join(' ') }),
    };
  }

  /** Forgets what was read about a tool, so the next look reads it anew. */
  forget(id: string) {
    this.versions.delete(id);
    this.signIns.delete(id);
  }

  /** Runs a tool's update in the background; its outcome shows in the tool's state. */
  async update(id: string): Promise<void> {
    const tool = AGENT_TOOLS[id];
    const file = await this.where(id);
    if (!tool || !file) throw new HttpError(404, 'error.notFound');
    if (this.updates.get(id)?.running) return;
    const by: InstalledBy = await installedBy(file);
    const how = updateCommand(tool, file, by);
    if (!how.run) throw new HttpError(400, 'acpAgent.updateByHand');
    const { file: cmd, args } = how.run;
    const env = await this.env(id);
    const job = { running: true, error: null as string | null, done: Promise.resolve() };
    job.done = (this.opts.run ?? exec)(cmd, args, { env, timeout: UPDATE_TIMEOUT_MS }).then((r) => {
      job.running = false;
      if (r.code !== 0) job.error = (r.stderr.trim() || r.stdout.trim() || `exit ${r.code}`).slice(-500);
      this.forget(id);
      this.latests.delete(id);
    });
    this.updates.set(id, job);
  }

  /** The update under way, for tests. */
  async settled(id: string): Promise<void> {
    await this.updates.get(id)?.done;
  }

  /**
   * Opens a terminal on this computer with the tool's sign-in command typed in, where the person
   * signs in as they would by hand; elsewhere tells the command to run. The tool stores its own login.
   */
  async signIn(id: string): Promise<{ opened: boolean; command: string }> {
    const tool = AGENT_TOOLS[id];
    const file = await this.where(id);
    if (!tool?.signIn || !file) throw new HttpError(404, 'error.notFound');
    const command = [file, ...tool.signIn].map(shellWord).join(' ');
    const platform = this.opts.platform ?? process.platform;
    const opened =
      this.opts.openTerminal || platform === 'darwin'
        ? await (this.opts.openTerminal ?? macTerminal)(command)
        : false;
    this.signIns.delete(id);
    return { opened, command: [tool.cli, ...tool.signIn].join(' ') };
  }
}
