import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import {
  access,
  chmod,
  constants,
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
} from 'node:fs/promises';
import { basename, join, relative, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { and, eq, isNull } from 'drizzle-orm';
import {
  ACP_AGENTS,
  type AcpCatalog,
  type AcpCatalogAgent,
  type AcpCatalogInstall,
  type AcpInstallKind,
} from '@leafbot/shared';
import type { Ctx } from '../context';
import { schema } from '../db';
import { agentEnv, onPath, shellPath } from '../engine/acp';
import type { ServerKey } from '../i18n';
import { HttpError } from '../util';
import {
  AcpRegistry,
  getHttps,
  planFor,
  platformKey,
  type BinaryPlatform,
  type Plan,
  type RegistryAgent,
} from './acp-registry';

/**
 * Coding agents added from the registry, and putting them on the computer.
 *
 * An agent is added only when the owner asks for it on the page, one at a time. It is installed under
 * `<data>/agents/<id>/<version>/` and nowhere else, then recorded here; the engine starts it by the
 * command recorded, never by one a client sends. What the registry tells goes through
 * `acp-registry.ts`'s strict parsing first.
 *
 * Programs are checked against the registry's checksum when it gives one, and unpacked only after the
 * archive's own list of names was read and none was absolute or climbed out. Package installs run
 * with their install scripts off: a script from a package is code the owner never looked at, running
 * while the package is only being fetched. An agent that needs its install script to work will fail to
 * start and say so; it is then not usable from here.
 */

const KEY = 'acp.agents';
/** Large programs exist; more than this is not an agent's program. */
const MAX_DOWNLOAD_BYTES = 700 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 15 * 60 * 1000;
const COMMAND_TIMEOUT_MS = 10 * 60 * 1000;

/** An added agent, as kept. `command` is relative to the agents' folder. */
export interface AddedAgent {
  id: string;
  name: string;
  version: string;
  how: AcpInstallKind;
  command: string;
  args: string[];
  env: Record<string, string>;
  checksummed: boolean;
  addedAt: string;
}

/** What the engine needs to start an added agent. */
export interface AddedCommand {
  name: string;
  command: string;
  args: string[];
  env: Record<string, string>;
}

/** Runs a program with no shell; tests give one that records the command line. */
export type Runner = (
  file: string,
  args: string[],
  opts: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number },
) => Promise<{ stdout: string; stderr: string }>;

const run: Runner = (file, args, { cwd, env, timeoutMs }) =>
  new Promise((ok, fail) => {
    execFile(
      file,
      args,
      { cwd, env, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8', windowsHide: true },
      (err, stdout, stderr) => (err ? fail(Object.assign(err, { stdout, stderr })) : ok({ stdout, stderr })),
    ).stdin?.end();
  });

/** A failure the person is told of, by message key. */
export class InstallFailed extends Error {
  constructor(
    readonly key: ServerKey,
    readonly params?: Record<string, string>,
  ) {
    super(key);
  }
}

/** Keeps a command's output short and without what looks like a login in an address or a token. */
export function scrub(text: string): string {
  return text
    .replace(/\/\/[^\s/@]+@/g, '//')
    .replace(/(_authToken|_auth|_password|token|password)\s*[=:]\s*\S+/gi, '$1=…')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(-400);
}

/** Whether a name inside an archive is absolute or climbs out of the folder it is unpacked into. */
export function unsafeEntry(name: string): boolean {
  if (!name || name.includes('\0')) return true;
  if (name.startsWith('/') || name.startsWith('\\') || /^[A-Za-z]:/.test(name)) return true;
  return name.split(/[\\/]/).some((seg) => seg === '..');
}

type ArchiveKind = 'tar' | 'zip' | 'raw';

/** What a download is, from its address's path: an archive by its ending, otherwise a program itself. */
export function archiveKind(url: string): ArchiveKind {
  const path = new URL(url).pathname.toLowerCase();
  if (/\.(tar\.gz|tgz|tar\.bz2|tbz2|tar\.xz|txz|tar)$/.test(path)) return 'tar';
  if (path.endsWith('.zip')) return 'zip';
  return 'raw';
}

const within = (root: string, path: string) => path === root || path.startsWith(root + sep);

export interface AcpAgentsOptions {
  fetcher?: typeof fetch;
  runner?: Runner;
  registry?: AcpRegistry;
  /** The platform and processor, as Node names them; tests choose. */
  platform?: NodeJS.Platform;
  arch?: string;
  /** The variables a package manager starts with; the server's own secrets are left out. */
  env?: () => Promise<NodeJS.ProcessEnv>;
  /** Whether a tool is on the person's PATH; tests choose. */
  has?: (tool: 'npm' | 'uv') => Promise<boolean>;
  now?: () => number;
}

export class AcpAgentService {
  private memo: AddedAgent[] | undefined;
  private job: AcpCatalogInstall | null = null;
  private jobError: { key: ServerKey; params?: Record<string, string> } | null = null;
  private running: Promise<void> | null = null;
  /** An install is being prepared: between the request and `running`. */
  private starting = false;
  readonly registry: AcpRegistry;
  private fetcher: typeof fetch;
  private runner: Runner;

  constructor(
    private ctx: Ctx,
    private opts: AcpAgentsOptions = {},
  ) {
    this.fetcher = opts.fetcher ?? fetch;
    this.runner = opts.runner ?? run;
    this.registry =
      opts.registry ??
      new AcpRegistry({
        dir: this.dir,
        url: ctx.config.acpRegistryUrl,
        fetcher: this.fetcher,
        ...(opts.now && { now: opts.now }),
      });
  }

  /** The folder every added agent lives in. */
  get dir() {
    return resolve(this.ctx.config.dataDir, 'agents');
  }

  /** The install in progress, if any; for tests. */
  settled(): Promise<void> {
    return this.running ?? Promise.resolve();
  }

  async added(): Promise<AddedAgent[]> {
    if (this.memo) return this.memo;
    const [row] = await this.ctx.db.select().from(schema.kv).where(eq(schema.kv.key, KEY)).limit(1);
    const list = (row?.value as { agents?: unknown } | undefined)?.agents;
    this.memo = Array.isArray(list)
      ? list.filter(
          (a): a is AddedAgent =>
            !!a && typeof a.id === 'string' && typeof a.command === 'string' && typeof a.name === 'string',
        )
      : [];
    return this.memo;
  }

  private async save(agents: AddedAgent[]) {
    const value = { agents };
    await this.ctx.db
      .insert(schema.kv)
      .values({ key: KEY, value })
      .onConflictDoUpdate({ target: schema.kv.key, set: { value } });
    this.memo = agents;
  }

  /** Whether an id names an added agent. */
  async has(id: string): Promise<boolean> {
    return (await this.added()).some((a) => a.id === id);
  }

  /**
   * How to start an added agent, or null when the id is not one, or its command is no longer inside
   * the agents' folder (the record was changed by hand).
   */
  async resolve(id: string): Promise<AddedCommand | null> {
    const a = (await this.added()).find((x) => x.id === id);
    if (!a) return null;
    const command = resolve(this.dir, a.command);
    if (!within(this.dir, command) || command === this.dir) return null;
    return { name: a.name, command, args: a.args, env: a.env };
  }

  private async have(tool: 'npm' | 'uv'): Promise<boolean> {
    if (this.opts.has) return this.opts.has(tool);
    return onPath(tool, await shellPath());
  }

  private async plan(agent: RegistryAgent): Promise<Plan | null> {
    const platform = this.opts.platform ?? process.platform;
    return planFor(
      agent,
      platformKey(platform, this.opts.arch ?? process.arch),
      { npm: await this.have('npm'), uv: await this.have('uv') },
      platform === 'win32',
    );
  }

  /** The agents of the registry that can run here, what has been added, and the install under way. */
  async catalog(
    refresh = false,
  ): Promise<AcpCatalog & { error?: { key: ServerKey; params?: Record<string, string> } }> {
    const read = await this.registry.read(refresh);
    const added = new Map((await this.added()).map((a) => [a.id, a]));
    const agents: AcpCatalogAgent[] = [];
    for (const a of read.agents) {
      const plan = await this.plan(a);
      if (!plan) continue;
      agents.push({
        id: a.id,
        name: a.name,
        description: a.description,
        version: a.version,
        ...(a.license && { license: a.license }),
        ...(a.licenseUrl && { licenseUrl: a.licenseUrl }),
        ...(a.repository && { repository: a.repository }),
        ...(a.website && { website: a.website }),
        how: plan.how,
        ...(plan.needs && { needs: plan.needs }),
        checksummed: plan.how === 'binary' ? !!plan.run.sha256 : false,
        hasIcon: !!a.icon,
        ...(added.has(a.id) && { addedVersion: added.get(a.id)!.version }),
      });
    }
    return {
      agents,
      fetchedAt: read.fetchedAt === null ? null : new Date(read.fetchedAt).toISOString(),
      stale: read.stale,
      install: this.job,
      ...(this.jobError && { error: this.jobError }),
    };
  }

  /** The state of the install that runs or ran last. */
  get install(): AcpCatalogInstall | null {
    return this.job;
  }

  /** The reason the last install failed, as a message key for the route to put in the person's language. */
  get failure() {
    return this.jobError;
  }

  /**
   * Starts adding (or updating to) the registry's current version of an agent and returns at once;
   * the progress is in `install`. Refuses while another install runs.
   */
  async start(id: string): Promise<AcpCatalogInstall> {
    // Taken before the first wait: a second Add pressed meanwhile would otherwise pass the check too
    // and unpack into the same folder at the same time.
    if (this.running || this.starting) throw new HttpError(409, 'acpAgent.busy');
    this.starting = true;
    try {
      return await this.begin(id);
    } finally {
      this.starting = false;
    }
  }

  private async begin(id: string): Promise<AcpCatalogInstall> {
    const read = await this.registry.read();
    const agent = read.agents.find((a) => a.id === id);
    const plan = agent ? await this.plan(agent) : null;
    if (!agent || !plan) throw new HttpError(404, 'acpAgent.notListed', { agent: id });
    if (plan.needs) throw new HttpError(400, 'acpAgent.needsTool', { tool: plan.needs });
    const before = (await this.added()).find((a) => a.id === id);
    if (before?.version === agent.version)
      throw new HttpError(409, 'acpAgent.current', { agent: agent.name });
    this.jobError = null;
    this.job = {
      id,
      version: agent.version,
      status: 'running',
      step: plan.how === 'binary' ? 'download' : 'install',
    };
    const job = this.job;
    console.log(`ACP agent install: ${id} ${agent.version} (${plan.how})`);
    this.running = this.install_(agent, plan, before)
      .then(() => {
        job.status = 'done';
        console.log(`ACP agent install: ${id} ${agent.version} done`);
      })
      .catch((err: unknown) => {
        job.status = 'failed';
        this.jobError =
          err instanceof InstallFailed || err instanceof HttpError
            ? { key: err.key, ...(err.params && { params: err.params as Record<string, string> }) }
            : { key: 'acpAgent.failed', params: { detail: scrub(String((err as Error)?.message ?? err)) } };
        console.warn(
          `ACP agent install: ${id} ${agent.version} failed: ${this.jobError.key} ${JSON.stringify(this.jobError.params ?? {})}`,
        );
      })
      .finally(() => {
        this.running = null;
      });
    return { ...job };
  }

  private async install_(agent: RegistryAgent, plan: Plan, before: AddedAgent | undefined) {
    const target = join(this.dir, agent.id, agent.version);
    const tmp = join(this.dir, '.tmp', randomBytes(6).toString('hex'));
    const step = (s: AcpCatalogInstall['step']) => {
      if (this.job) this.job.step = s;
    };
    // A leftover of an install that died is cleared; what runs now is the only thing in the folder.
    await rm(target, { recursive: true, force: true });
    await mkdir(target, { recursive: true });
    await mkdir(tmp, { recursive: true });
    try {
      let built: { command: string; checksummed: boolean };
      if (plan.how === 'binary') built = await this.fromBinary(plan.run, target, tmp, step);
      else if (plan.how === 'npx') {
        step('install');
        built = { command: await this.fromNpm(plan.run.package, target), checksummed: false };
      } else {
        step('install');
        built = { command: await this.fromUv(plan.run.package, target), checksummed: false };
      }
      const rel = relative(this.dir, built.command).split(sep).join('/');
      const record: AddedAgent = {
        id: agent.id,
        name: agent.name,
        version: agent.version,
        how: plan.how,
        command: rel,
        args: plan.run.args,
        env: plan.run.env,
        checksummed: built.checksummed,
        addedAt: new Date((this.opts.now ?? Date.now)()).toISOString(),
      };
      await this.save([...(await this.added()).filter((a) => a.id !== agent.id), record]);
    } catch (err) {
      await rm(target, { recursive: true, force: true });
      throw err;
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
    // The old version goes only once the new one is recorded.
    if (before && before.version !== agent.version) {
      await rm(join(this.dir, agent.id, before.version), { recursive: true, force: true });
    }
  }

  private async childEnv(extra: Record<string, string> = {}): Promise<NodeJS.ProcessEnv> {
    const base = this.opts.env ? await this.opts.env() : { ...process.env, PATH: await shellPath() };
    return { ...agentEnv(base), ...extra };
  }

  private async fromBinary(
    bin: BinaryPlatform,
    target: string,
    tmp: string,
    step: (s: AcpCatalogInstall['step']) => void,
  ): Promise<{ command: string; checksummed: boolean }> {
    const kind = archiveKind(bin.archive);
    const file = join(tmp, 'download');
    step('download');
    const sha = await this.download(bin.archive, file);
    step('verify');
    if (bin.sha256 && sha !== bin.sha256) throw new InstallFailed('acpAgent.checksum');
    step('unpack');
    const cmd = bin.cmd.replace(/^(\.[\\/])+/, '');
    let command: string;
    if (kind === 'raw') {
      command = join(target, basename(cmd));
      await rename(file, command);
    } else {
      await this.unpack(kind, file, target);
      command = resolve(target, cmd);
    }
    if (!within(target, command)) throw new InstallFailed('acpAgent.unsafeArchive');
    const st = await stat(command).catch(() => null);
    if (!st?.isFile()) throw new InstallFailed('acpAgent.noCommand', { command: cmd });
    await chmod(command, 0o755);
    return { command, checksummed: !!bin.sha256 };
  }

  /** Downloads over HTTPS to a file and returns its SHA-256; stops at a size and a time limit. */
  private async download(url: string, file: string): Promise<string> {
    const signal = AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS);
    const res = await getHttps(url, this.fetcher, signal).catch((err: unknown) => {
      throw new InstallFailed('acpAgent.download', { detail: scrub(String((err as Error).message)) });
    });
    if (!res.ok || !res.body) throw new InstallFailed('acpAgent.download', { detail: `HTTP ${res.status}` });
    const hash = createHash('sha256');
    let size = 0;
    const counted = Readable.from(
      (async function* () {
        for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
          size += chunk.length;
          if (size > MAX_DOWNLOAD_BYTES) throw new InstallFailed('acpAgent.tooLarge');
          hash.update(chunk);
          yield chunk;
        }
      })(),
    );
    try {
      await pipeline(counted, createWriteStream(file, { mode: 0o600 }), { signal });
    } catch (err) {
      if (err instanceof InstallFailed) throw err;
      throw new InstallFailed('acpAgent.download', { detail: scrub(String((err as Error).message)) });
    }
    return hash.digest('hex');
  }

  /** Unpacks with the system's own tool after reading the names it would write, refusing any unsafe one. */
  private async unpack(kind: 'tar' | 'zip', file: string, target: string) {
    const opts = { cwd: target, env: await this.childEnv(), timeoutMs: COMMAND_TIMEOUT_MS };
    // Windows ships a tar that reads zip files too.
    const unzip = kind === 'zip' && (this.opts.platform ?? process.platform) !== 'win32';
    const names: [string, string[]] = unzip ? ['unzip', ['-Z1', file]] : ['tar', ['-tf', file]];
    const kinds: [string, string[]] = unzip ? ['unzip', ['-Z', file]] : ['tar', ['-tvf', file]];
    const extract: [string, string[]] = unzip
      ? ['unzip', ['-q', '-o', file, '-d', target]]
      : ['tar', ['-xf', file, '-C', target]];
    try {
      const listed = (await this.runner(names[0], names[1], opts)).stdout.split(/\r?\n/);
      if (listed.some((n) => n && unsafeEntry(n))) throw new InstallFailed('acpAgent.unsafeArchive');
      // A link in an archive can point anywhere, and a later file can then be written through it.
      const detail = (await this.runner(kinds[0], kinds[1], opts)).stdout.split(/\r?\n/);
      if (detail.some((l) => /^[lh][-rwxsStT]{9}/.test(l))) throw new InstallFailed('acpAgent.unsafeArchive');
      await this.runner(extract[0], extract[1], opts);
      if ((await linksIn(target)).length) throw new InstallFailed('acpAgent.unsafeArchive');
    } catch (err) {
      if (err instanceof InstallFailed) throw err;
      throw new InstallFailed('acpAgent.unpack', {
        detail: scrub(String((err as { stderr?: string }).stderr || (err as Error).message)),
      });
    }
  }

  /** `npm install` of one exact version, with its scripts off; returns the command of the package's program. */
  private async fromNpm(spec: string, target: string): Promise<string> {
    const env = await this.childEnv();
    try {
      await this.runner(
        'npm',
        [
          'install',
          '--prefix',
          target,
          '--ignore-scripts',
          '--save-exact',
          '--no-audit',
          '--no-fund',
          '--loglevel=error',
          spec,
        ],
        { cwd: target, env, timeoutMs: COMMAND_TIMEOUT_MS },
      );
    } catch (err) {
      throw new InstallFailed('acpAgent.npm', {
        detail: scrub(String((err as { stderr?: string }).stderr || (err as Error).message)),
      });
    }
    const name = spec.slice(0, spec.lastIndexOf('@'));
    const pkg = JSON.parse(await readFile(join(target, 'node_modules', name, 'package.json'), 'utf8')) as {
      bin?: string | Record<string, string>;
    };
    const short = name.split('/').pop()!;
    const bins = typeof pkg.bin === 'string' ? [short] : Object.keys(pkg.bin ?? {});
    const bin = bins.includes(short) ? short : bins.length === 1 ? bins[0] : undefined;
    if (!bin || !/^[A-Za-z0-9._-]+$/.test(bin))
      throw new InstallFailed('acpAgent.noCommand', { command: name });
    const command = join(target, 'node_modules', '.bin', bin);
    await access(command, constants.X_OK).catch(() => {
      throw new InstallFailed('acpAgent.noCommand', { command: bin });
    });
    return command;
  }

  /** `uv tool install` of one exact version into the agent's own folder; wheels only, so no build script runs. */
  private async fromUv(spec: string, target: string): Promise<string> {
    const tools = join(target, 'tools');
    const bins = join(target, 'bin');
    const env = await this.childEnv({ UV_TOOL_DIR: tools, UV_TOOL_BIN_DIR: bins });
    try {
      await this.runner('uv', ['tool', 'install', '--no-build', spec], {
        cwd: target,
        env,
        timeoutMs: COMMAND_TIMEOUT_MS,
      });
    } catch (err) {
      throw new InstallFailed('acpAgent.uv', {
        detail: scrub(String((err as { stderr?: string }).stderr || (err as Error).message)),
      });
    }
    const name = spec.slice(0, spec.indexOf('=='));
    const found = await readdir(bins).catch(() => [] as string[]);
    const bin = found.find((f) => f === name) ?? (found.length === 1 ? found[0] : undefined);
    if (!bin) throw new InstallFailed('acpAgent.noCommand', { command: name });
    return join(bins, bin);
  }

  /** Removes an added agent and its files. */
  async remove(id: string): Promise<void> {
    if (this.running || this.starting) throw new HttpError(409, 'acpAgent.busy');
    const list = await this.added();
    if (!list.some((a) => a.id === id)) throw new HttpError(404, 'acpAgent.notAdded', { agent: id });
    // Bots on it would fail at their next message, and a turn running now would lose its program's
    // files under it: they are moved to another agent first.
    const users = await this.ctx.db
      .select({ name: schema.bots.name })
      .from(schema.bots)
      .where(and(eq(schema.bots.engine, 'acp'), eq(schema.bots.model, id), isNull(schema.bots.archivedAt)));
    if (users.length)
      throw new HttpError(409, 'acpAgent.inUse', { bots: users.map((b) => b.name).join(', ') });
    await this.save(list.filter((a) => a.id !== id));
    await rm(join(this.dir, id), { recursive: true, force: true });
    if (this.job?.id === id) this.job = null;
  }
}

/** Whether an id is a built-in agent's. */
export const isBuiltInAgent = (id: string) => ACP_AGENTS.some((a) => a.id === id);

/** Every file under a folder that is a link: an unpacked agent has none. */
export async function linksIn(root: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(root, { withFileTypes: true })) {
    const p = join(root, e.name);
    if ((await lstat(p)).isSymbolicLink()) out.push(p);
    else if (e.isDirectory()) out.push(...(await linksIn(p)));
  }
  return out;
}
