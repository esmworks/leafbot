import { execFile } from 'node:child_process';
import { access, constants, readFile, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, sep } from 'node:path';
import type { AcpAgentId } from '@leafbot/shared';
import { ANTIGRAVITY_PROGRAM, ANTIGRAVITY_RELEASES, antigravityAsset } from './antigravity';

/**
 * The command-line tools behind the built-in coding agents: where they are, which version, whether
 * a newer one is out, whether the person is signed in, and how each updates and signs in. A tool the
 * person installed is updated with its own command, at their click. A tool that is not on the
 * computer can be installed by the app into a folder of its own (`setOwnToolsDir`), where the app
 * also updates it; it never installs anything elsewhere.
 */

/** Where a tool says its newest version is. */
export type LatestSource =
  /** The npm registry's latest version of this package. */
  | { npm: string }
  /** A file the tool keeps under the person's home with what its own update check found. */
  | { file: string[]; field: string }
  /** The latest release of a GitHub repository (`owner/name`), by its tag. */
  | { github: string };

/** How a tool tells whether the person is signed in. */
export type SignInCheck =
  /** A command of the tool's that exits 0 when signed in. */
  | { run: string[] }
  /** Files the tool keeps once signed in, under the home folder, or variables that hold a key. */
  | { files: string[][]; env?: string[] };

export interface AgentTool {
  /** The command's name, as found on the PATH. */
  cli: string;
  /**
   * Variables that keep the tool from updating itself while the app runs it: a tool that replaces
   * its own files in the middle of a turn can end it. The app tells of newer versions instead.
   */
  quiet?: Record<string, string>;
  latest?: LatestSource;
  /** The tool's own command that updates it in place, as arguments to it. */
  update?: string[];
  /** The npm package it ships as: an install npm made is updated with npm when the tool has no command of its own. */
  npm?: string;
  /** Its Homebrew formula: an install Homebrew made is left to Homebrew. */
  brew?: string;
  signedIn?: SignInCheck;
  /** What the person runs in a terminal to sign in, as arguments to the tool; empty runs it bare. */
  signIn?: string[];
  /** The tool's own command that signs out, as arguments to it. */
  signOut?: string[];
  /**
   * For a package whose npm program needs its install script to find the real one: where that
   * program is, as path parts under `node_modules`, for this computer. The app runs it straight,
   * as it installs with scripts off.
   */
  native?: (platform: NodeJS.Platform, arch: string) => string[];
  /**
   * For a tool shipped as a `.tar.gz` on GitHub releases rather than on npm: the repository, the
   * file for this computer (null where there is none) and the program inside it.
   */
  archive?: {
    releases: string;
    asset: (platform: NodeJS.Platform, arch: string) => string | null;
    program: string;
  };
}

export const AGENT_TOOLS: Partial<Record<string, AgentTool>> & Record<AcpAgentId, AgentTool> = {
  gemini: {
    cli: 'gemini',
    latest: { npm: '@google/gemini-cli' },
    npm: '@google/gemini-cli',
    brew: 'gemini-cli',
    signedIn: { files: [['.gemini', 'oauth_creds.json']], env: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'] },
    signIn: [],
  },
  antigravity: {
    cli: 'agy',
    quiet: { AGY_CLI_DISABLE_AUTO_UPDATE: 'true' },
    latest: { github: ANTIGRAVITY_RELEASES },
    update: ['update'],
    archive: { releases: ANTIGRAVITY_RELEASES, asset: antigravityAsset, program: ANTIGRAVITY_PROGRAM },
    // Signed in on Google's page, with the code it ends with pasted in the app; its sign-in is kept
    // in the app's data folder (`antigravityTokenPath`), and signing out removes it there.
    signIn: [],
    signOut: [],
  },
  codex: {
    cli: 'codex',
    latest: { npm: '@openai/codex' },
    update: ['update'],
    npm: '@openai/codex',
    brew: 'codex',
    signedIn: { run: ['login', 'status'] },
    signIn: ['login'],
    signOut: ['logout'],
  },
  opencode: {
    cli: 'opencode',
    quiet: { OPENCODE_DISABLE_AUTOUPDATE: '1' },
    latest: { npm: 'opencode-ai' },
    update: ['upgrade'],
    npm: 'opencode-ai',
    brew: 'opencode',
    // Free models answer without signing in; a provider is added with `opencode auth login`.
    signIn: ['auth', 'login'],
    native: (platform, arch) => [
      `opencode-${platform === 'win32' ? 'windows' : platform}-${arch}`,
      'bin',
      platform === 'win32' ? 'opencode.exe' : 'opencode',
    ],
  },
  kimi: {
    cli: 'kimi',
    // Kimi Code reads the first; the earlier Python Kimi CLI the second.
    quiet: { KIMI_CODE_NO_AUTO_UPDATE: '1', KIMI_CLI_NO_AUTO_UPDATE: '1' },
    // Kimi Code ships outside npm under a version line of its own; it notes what its own check found.
    latest: { file: ['.kimi-code', 'updates', 'latest.json'], field: 'latest' },
    update: ['upgrade'],
    signedIn: { files: [['.kimi-code', 'credentials', 'kimi-code.json']], env: ['KIMI_API_KEY'] },
    signIn: ['login'],
    signOut: ['logout'],
  },
  pi: {
    cli: 'pi',
    latest: { npm: '@earendil-works/pi-coding-agent' },
    update: ['update', '--self'],
    npm: '@earendil-works/pi-coding-agent',
    // pi signs in per model provider inside its own terminal view (`/login`); whether it has any is
    // told by the models it offers.
    signIn: [],
  },
  codezal: {
    cli: 'codezal',
    latest: { npm: '@esmworks/codezal' },
    npm: '@esmworks/codezal',
    // A key is typed into its terminal view (`/providers`), or read from any variable its config names,
    // so no file or variable tells for sure; a turn without one says so with "auth required".
    signIn: [],
    // The package's own program only starts this one, with whichever Node is on the PATH.
    native: (platform, arch) => [
      '@esmworks',
      `codezal-${platform}-${arch}`,
      'bin',
      platform === 'win32' ? 'codezal.exe' : 'codezal',
    ],
  },
};

let ownBase: string | null = null;

/** Where the app installs the tools it installs itself, one folder per tool; null for none. */
export function setOwnToolsDir(dir: string | null) {
  ownBase = dir;
}

export function ownToolsDir(): string | null {
  return ownBase;
}

/**
 * The folders the app's own copies run from, one per tool: each holds a link to the version in use,
 * which changes only once a new version has answered. They come after the person's own folders on
 * the PATH, so a copy the person installed is the one used.
 */
export function ownBinDirs(): string[] {
  const base = ownBase;
  return base ? Object.keys(AGENT_TOOLS).map((id) => join(base, id, 'bin')) : [];
}

/**
 * Folders command-line tools are commonly installed into, beside what the person's shell puts on
 * the PATH: an app opened from the Dock does not always read the shell's settings, and some
 * installers add their folder to a settings file the shell reads only in a terminal.
 */
export function knownDirs(home = homedir(), platform: NodeJS.Platform = process.platform): string[] {
  if (platform === 'win32') return [];
  return [
    join(home, '.local', 'bin'),
    join(home, '.npm-global', 'bin'),
    join(home, '.bun', 'bin'),
    join(home, '.volta', 'bin'),
    join(home, 'Library', 'pnpm'),
    join(home, '.opencode', 'bin'),
    join(home, '.kimi-code', 'bin'),
    join(home, 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ];
}

/** A PATH with the folders added after it, each once, in order. */
export function withDirs(path: string, dirs: string[]): string {
  return [...new Set([...path.split(delimiter), ...dirs])].filter(Boolean).join(delimiter);
}

/** Where a command is found on a PATH, as the shell would find it; null when it is not. */
export async function which(command: string, path: string): Promise<string | null> {
  const candidates = isAbsolute(command)
    ? [command]
    : path
        .split(delimiter)
        .filter(Boolean)
        .map((d) => join(d, command));
  for (const c of candidates) {
    try {
      await access(c, constants.X_OK);
      if ((await stat(c)).isFile()) return c;
    } catch {
      // Not here.
    }
  }
  return null;
}

/** The first version number in what a tool prints for `--version`. */
export function parseVersion(text: string): string | null {
  return /\b(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)\b/.exec(text)?.[1] ?? null;
}

/**
 * Whether version `a` is newer than `b`, by their numbers: a version with a suffix (`1.2.0-rc.1`)
 * comes before the same numbers without one. Versions that do not read as numbers are never newer.
 */
export function newer(a: string, b: string): boolean {
  const parts = (v: string) => {
    const m = /^(\d+)\.(\d+)\.(\d+)(-.+)?$/.exec(v.trim().replace(/^v/, ''));
    return m ? { n: [Number(m[1]), Number(m[2]), Number(m[3])], pre: !!m[4] } : null;
  };
  const x = parts(a);
  const y = parts(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) if (x.n[i] !== y.n[i]) return x.n[i]! > y.n[i]!;
  return !x.pre && y.pre;
}

/** How long a tool has to print its version; some start slowly the first time. */
export const VERSION_TIMEOUT_MS = 10_000;

export type Exec = (
  file: string,
  args: string[],
  opts: { env: NodeJS.ProcessEnv; timeout: number },
) => Promise<{ code: number; stdout: string; stderr: string }>;

/** Runs a command and tells how it exited; never throws for a non-zero exit. */
export const exec: Exec = (file, args, opts) =>
  new Promise((resolve) => {
    execFile(
      file,
      args,
      { env: opts.env, timeout: opts.timeout, encoding: 'utf8', maxBuffer: 1024 * 1024 },
      (err, stdout, stderr) => {
        const code = err ? (typeof err.code === 'number' ? err.code : -1) : 0;
        resolve({ code, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
      },
    ).stdin?.end();
  });

/** A tool's version, from what it prints for `--version`; null when it prints none in time. */
export async function readVersion(
  file: string,
  env: NodeJS.ProcessEnv,
  run: Exec = exec,
): Promise<string | null> {
  const r = await run(file, ['--version'], { env, timeout: VERSION_TIMEOUT_MS });
  return parseVersion(`${r.stdout}\n${r.stderr}`);
}

/** How an install of a tool was made, from where its file really lives; `leafbot` for the app's own. */
export type InstalledBy = 'brew' | 'leafbot' | { npm: string } | 'other';

/**
 * Whether Homebrew or npm made this install: the real file of a Homebrew tool is in its Cellar, and
 * an npm one is under `<prefix>/lib/node_modules`, the prefix npm installs it into again.
 */
export async function installedBy(file: string): Promise<InstalledBy> {
  const real = await realpath(file).catch(() => file);
  if (ownBase) {
    const own = await realpath(ownBase).catch(() => ownBase!);
    if (real.startsWith(own + sep)) return 'leafbot';
  }
  if (real.includes(`${sep}Cellar${sep}`) || real.includes(`${sep}Caskroom${sep}`)) return 'brew';
  const at = real.indexOf(`${sep}lib${sep}node_modules${sep}`);
  if (at > 0) return { npm: real.slice(0, at) };
  // npm on Windows, and some prefixes, keep packages beside the bin folder.
  const nm = real.indexOf(`${sep}node_modules${sep}`);
  if (nm > 0 && !real.includes(`${sep}.pnpm${sep}`)) return { npm: dirname(real.slice(0, nm)) };
  return 'other';
}

/**
 * The command that updates a tool, as a file and its arguments; null when only the person can run it
 * (`manual` holds that command then, to copy). The tool's own update command is preferred, as it knows
 * how it was installed; npm updates an npm install of a tool that has none, in the prefix it is in.
 */
export function updateCommand(
  tool: AgentTool,
  file: string,
  by: InstalledBy,
): { run: { file: string; args: string[] } | null; manual: string } {
  // The app's own copy is installed again in its folder by the app; the tool's own update could
  // put the new version somewhere else.
  if (by === 'leafbot') return { run: null, manual: '' };
  if (by === 'brew' && tool.brew) return { run: null, manual: `brew upgrade ${tool.brew}` };
  if (tool.update) return { run: { file, args: tool.update }, manual: [tool.cli, ...tool.update].join(' ') };
  if (tool.npm && typeof by === 'object') {
    const args = ['install', '-g', '--prefix', by.npm, `${tool.npm}@latest`];
    return {
      run: { file: join(by.npm, 'bin', 'npm'), args },
      manual: `npm install -g ${tool.npm}@latest`,
    };
  }
  return { run: null, manual: tool.npm ? `npm install -g ${tool.npm}@latest` : '' };
}

/** The newest version a source names; null when it cannot be read now. */
export async function latestVersion(
  source: LatestSource,
  o: { fetcher?: typeof fetch; home?: string; timeoutMs?: number } = {},
): Promise<string | null> {
  if ('github' in source) {
    const url = `https://api.github.com/repos/${source.github}/releases/latest`;
    try {
      const r = await (o.fetcher ?? fetch)(url, {
        headers: { accept: 'application/vnd.github+json' },
        signal: AbortSignal.timeout(o.timeoutMs ?? 5000),
      });
      if (!r.ok) return null;
      const tag = ((await r.json()) as { tag_name?: unknown }).tag_name;
      const v = typeof tag === 'string' ? tag.replace(/^v/, '') : null;
      return v && parseVersion(v) === v ? v : null;
    } catch {
      return null;
    }
  }
  if ('npm' in source) {
    const url = `https://registry.npmjs.org/${source.npm.replace('/', '%2F')}/latest`;
    try {
      const r = await (o.fetcher ?? fetch)(url, { signal: AbortSignal.timeout(o.timeoutMs ?? 5000) });
      if (!r.ok) return null;
      const v = ((await r.json()) as { version?: unknown }).version;
      return typeof v === 'string' && parseVersion(v) === v ? v : null;
    } catch {
      return null;
    }
  }
  try {
    const raw = JSON.parse(await readFile(join(o.home ?? homedir(), ...source.file), 'utf8')) as Record<
      string,
      unknown
    >;
    const v = raw[source.field];
    return typeof v === 'string' && parseVersion(v) === v ? v : null;
  } catch {
    return null;
  }
}

/** Whether the person is signed in to a tool; null when the tool does not tell. */
export async function signedIn(
  tool: AgentTool,
  file: string,
  env: NodeJS.ProcessEnv,
  o: { run?: Exec; home?: string } = {},
): Promise<boolean | null> {
  const check = tool.signedIn;
  if (!check) return null;
  if ('run' in check) {
    const r = await (o.run ?? exec)(file, check.run, { env, timeout: VERSION_TIMEOUT_MS });
    // A tool that did not answer in time, or could not start, says nothing either way.
    return r.code === 0 ? true : r.code > 0 ? false : null;
  }
  if (check.env?.some((k) => !!env[k])) return true;
  for (const parts of check.files) {
    // Only whether the file is there: what it holds stays the tool's.
    if (
      await access(join(o.home ?? homedir(), ...parts)).then(
        () => true,
        () => false,
      )
    )
      return true;
  }
  return false;
}
