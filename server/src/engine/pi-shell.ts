import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import type { T } from '../i18n';
import type { DialOptions } from '@leafbot/shared/egress';
import { startSandboxProxy, type SandboxProxy } from './sandbox-proxy';
import type { FileTool } from './pi-files';
import { userShell } from './login-path';
import { RESULT_TOOL } from './pi-results';
import type { Sandbox, ToolResult } from './types';

/** As long as a Claude bot's command may run by default, and at most. */
const DEFAULT_SECONDS = 120;
const MAX_SECONDS = 600;
/** The most of a command's output handed back: its start and its end, the middle left out. */
const OUTPUT_MAX = 30_000;
/** What a command reads in a turn is held in memory up to this much; the rest is counted, not kept. */
const HELD_MAX = 4 * 1024 * 1024;

/** The sandbox's own command-line program, run once per command with the turn's settings. */
export function sandboxCli(): string {
  return join(dirname(createRequire(import.meta.url).resolve('@anthropic-ai/sandbox-runtime')), 'cli.js');
}

/**
 * On Linux the sandbox starts each command through a helper program of its own, inside the sandbox.
 * When the server is installed under the home folder, which commands may not read, the helper was
 * hidden too and every command failed with "No such file or directory"; its folder is read again.
 */
export function sandboxHelpers(): string[] {
  if (process.platform !== 'linux') return [];
  return [join(dirname(sandboxCli()), '..', 'vendor', 'seccomp')];
}

/**
 * Variables a command keeps from the server's environment: none that holds a secret or an address.
 * In the desktop app the server runs on Electron's own binary as Node; without ELECTRON_RUN_AS_NODE
 * that binary, started again for the sandbox's program, would open the app instead.
 */
export const KEPT_ENV = ['PATH', 'LANG', 'LC_ALL', 'TZ', 'USER', 'LOGNAME', 'SHELL', 'ELECTRON_RUN_AS_NODE'];

/**
 * Variables a command outside the sandbox starts with; the person's login shell fills in the rest
 * (their PATH, version managers, tokens they export), as their own terminal would. Nothing of the
 * server's own environment goes along: its keys and settings stay with it.
 */
const HOST_ENV = [
  ...['HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'TZ', 'TMPDIR', 'PATH'],
  // Windows starts PowerShell without a profile, so nothing fills these in there; without them
  // it cannot find itself, the user's folders or which files run.
  ...['SystemRoot', 'SystemDrive', 'windir', 'ComSpec', 'PATHEXT', 'PSModulePath', 'TEMP', 'TMP'],
  ...['USERPROFILE', 'USERNAME', 'USERDOMAIN', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA'],
  ...['ProgramData', 'ProgramFiles', 'ProgramFiles(x86)', 'CommonProgramFiles', 'COMPUTERNAME', 'OS'],
  ...['PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS'],
];

/**
 * The person's own shell as their terminal opens it, login and interactive, so the programs their
 * shell settings add are found; the system's when theirs does not read bash, PowerShell on
 * Windows. Its input is closed, so nothing in those settings waits on a question.
 */
export function loginShell(command: string, platform = process.platform): { file: string; args: string[] } {
  if (platform === 'win32')
    return { file: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', command] };
  return { file: userShell(platform), args: ['-ilc', command] };
}

export interface ShellRun {
  /** The tool the model sees, when the turn may run commands. */
  tool: FileTool;
  /**
   * Runs one command with no model in between, inside the sandbox, with the text on its input and
   * `env` set ahead of it; its output and its errors come back apart. Never runs it outside the
   * sandbox, whatever `host` says.
   */
  exec(c: CommandRun): Promise<CommandResult>;
  /** Ends the turn's way out and removes its settings; called once the turn is over. */
  close(): void;
}

/** A command a routine step runs. */
export interface CommandRun {
  command: string;
  /** What the command reads on its input. */
  stdin: string;
  /** Variables set for the command, on top of the sandbox's usual ones. */
  env: Record<string, string>;
  seconds: number;
  signal: AbortSignal;
}

export interface CommandResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  stopped: boolean;
  /** The sandbox could not be started at all. */
  failed: boolean;
}

export interface ShellOptions {
  /**
   * Where each turn keeps its settings, home and temporary files: inside the server's data, which
   * other bots' commands cannot read, and on disk rather than in a small /tmp.
   */
  dir: string;
  /** Folders commands may not read (home, the server's data, the Claude login); the bot's own reopen. */
  hidden: string[];
  /** A command reached a host on the internet: what came back is outside text. */
  onReach?: (host: string) => void;
  /** Tests run a stand-in for the sandbox's program. */
  cli?: string;
  /** Tests pass stand-ins for the way out's name lookup and connections. */
  dial?: DialOptions;
  /** Keeps a long output whole for the conversation; gives the name the bot reads it back by. */
  keep?: (text: string) => string;
  /**
   * The owner let this bot's commands out of the sandbox: each runs in their login shell on this
   * computer, as them, with their home and network. Tests pass a stand-in for the shell.
   */
  host?: boolean | { shell: (command: string) => { file: string; args: string[] } };
  /** Tests pass another system's name; the tool says which shell its commands run in. */
  platform?: NodeJS.Platform;
}

/** How the tool out of the sandbox is described: on Windows its commands run in PowerShell. */
export const hostTool = (platform: NodeJS.Platform = process.platform) =>
  platform === 'win32' ? 'shell.hostToolWindows' : 'shell.hostTool';

/**
 * The shell for API-key models: each command runs in the OS sandbox (bubblewrap on Linux, Seatbelt
 * on macOS) that Claude bots' commands run in, kept to the bot's folders, with an environment built
 * from scratch. With the internet on it goes out through a way out of this turn's own, which reaches
 * public addresses only and tells the turn which hosts were reached; with it off nothing is reached.
 */
export function shellRun(sb: Sandbox, t: T, o: ShellOptions): ShellRun {
  // The turn's own folder for settings, a home and temporary files, gone when the turn ends.
  mkdirSync(o.dir, { recursive: true, mode: 0o700 });
  const own = mkdtempSync(join(o.dir, 'turn-'));
  const home = join(own, 'home');
  const temp = join(own, 'tmp');
  mkdirSync(home, { mode: 0o700 });
  mkdirSync(temp, { mode: 0o700 });
  let proxy: Promise<SandboxProxy> | null = null;
  let closed = false;

  const settings = async (): Promise<string> => {
    const network: Record<string, unknown> = { allowedDomains: [], deniedDomains: [] };
    if (sb.internet) {
      proxy ??= startSandboxProxy({ onReach: (host) => o.onReach?.(host), dial: o.dial });
      const p = await proxy;
      network.httpProxyPort = p.httpPort;
      network.socksProxyPort = p.socksPort;
    }
    const file = join(own, 'settings.json');
    writeFileSync(
      file,
      JSON.stringify({
        network,
        filesystem: {
          denyRead: [...new Set(o.hidden)],
          allowRead: [sb.cwd, ...sb.additionalDirectories, own, ...sandboxHelpers()],
          allowWrite: [...sb.writable, home, temp],
          denyWrite: [],
        },
      }),
      { mode: 0o600 },
    );
    return file;
  };

  const tool: FileTool = {
    name: 'bash',
    permissionName: 'Bash',
    description: t(o.host ? hostTool(o.platform) : 'shell.tool'),
    input: {
      command: z.string().min(1).max(100_000).describe(t('shell.command')),
      timeout_seconds: z.number().int().min(1).max(MAX_SECONDS).optional().describe(t('shell.timeout')),
    },
    target: () => sb.cwd,
    cardInput: (a) => ({ command: String(a.command) }),
    async run(a, signal): Promise<ToolResult> {
      if (closed) return t('shell.failed');
      const seconds = (a.timeout_seconds as number | undefined) ?? DEFAULT_SECONDS;
      if (o.host) {
        const env: Record<string, string> = {};
        for (const k of HOST_ENV) {
          const v = process.env[k];
          if (v) env[k] = v;
        }
        Object.assign(env, { TERM: 'dumb', NO_COLOR: '1', CI: '1' });
        const { file, args } =
          typeof o.host === 'object'
            ? o.host.shell(String(a.command))
            : loginShell(String(a.command), o.platform);
        return result(
          await runCommand(file, args, { cwd: sb.cwd, env, timeoutMs: seconds * 1000, signal }),
          seconds,
        );
      }
      return result(await inSandbox(String(a.command), {}, undefined, seconds, signal), seconds);
    },
  };

  /** Runs a command in the sandbox with an environment built from scratch plus `extra`. */
  async function inSandbox(
    text: string,
    extra: Record<string, string>,
    stdin: string | undefined,
    seconds: number,
    signal: AbortSignal,
  ): Promise<Ran> {
    const env: Record<string, string> = {};
    for (const k of KEPT_ENV) {
      const v = process.env[k];
      if (v) env[k] = v;
    }
    Object.assign(env, { HOME: home, TERM: 'dumb', NO_COLOR: '1', CI: '1' }, extra);
    // The sandbox's program opens its sockets in the system's temporary folder, whose short path
    // fits a socket's; the command gets the turn's own, set ahead of what it runs.
    const command = `export TMPDIR=${quoted(temp)}\n${text}`;
    return runCommand(
      process.execPath,
      [o.cli ?? sandboxCli(), '--settings', await settings(), '-c', command],
      { cwd: sb.cwd, env, timeoutMs: seconds * 1000, signal, stdin },
    );
  }

  /** What the bot reads back from a command that ran. */
  function result(r: Ran, seconds: number): ToolResult {
    if (r.failed) return t(o.host ? 'shell.hostFailed' : 'shell.failed');
    const notes = [
      r.timedOut ? t('shell.timedOut', { seconds }) : null,
      r.stopped ? t('shell.stopped') : null,
    ].filter(Boolean);
    const output = r.dropped ? `${r.output}\n${t('shell.cut', { count: r.dropped })}` : r.output;
    return [
      t('shell.exitCode', { code: r.code ?? '-' }),
      ...notes,
      shorten(output, t, o.keep) || t('shell.noOutput'),
    ]
      .join('\n')
      .trim();
  }

  return {
    tool,
    async exec(c) {
      if (closed)
        return { code: null, stdout: '', stderr: '', timedOut: false, stopped: false, failed: true };
      const r = await inSandbox(c.command, c.env, c.stdin, c.seconds, c.signal);
      const { code, stdout, stderr, timedOut, stopped, failed } = r;
      return { code, stdout, stderr, timedOut, stopped, failed };
    },
    close() {
      if (closed) return;
      closed = true;
      void proxy?.then((p) => p.close()).catch(() => {});
      rmSync(own, { recursive: true, force: true });
    },
  };
}

/** A path as one shell word. */
export const quoted = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * The start and the end of a long output, with a line saying how much was left out; with `keep`,
 * the whole of it is kept and the line says where the left-out middle starts.
 */
function shorten(text: string, t: T, keep?: (text: string) => string): string {
  if (text.length <= OUTPUT_MAX) return text;
  const head = Math.floor(OUTPUT_MAX / 5);
  const tail = OUTPUT_MAX - head;
  const count = text.length - OUTPUT_MAX;
  const cut = keep
    ? t('shell.kept', { count, id: keep(text), offset: head, tool: RESULT_TOOL })
    : t('shell.cut', { count });
  return `${text.slice(0, head)}\n${cut}\n${text.slice(-tail)}`;
}

interface Ran {
  code: number | null;
  output: string;
  stdout: string;
  stderr: string;
  /** Bytes past what is held in memory. */
  dropped: number;
  timedOut: boolean;
  stopped: boolean;
  /** The sandbox could not be started at all. */
  failed: boolean;
}

/**
 * Runs a command (the sandbox's program, or the person's shell) in a process group of its own, so
 * a timeout or a stop ends the command and everything it started.
 */
function runCommand(
  file: string,
  args: string[],
  o: { cwd: string; env: Record<string, string>; timeoutMs: number; signal: AbortSignal; stdin?: string },
): Promise<Ran> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    const outs: Buffer[] = [];
    const errs: Buffer[] = [];
    let held = 0;
    let dropped = 0;
    let timedOut = false;
    let stopped = false;
    const child = spawn(file, args, {
      cwd: o.cwd,
      env: o.env,
      detached: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const keep = (into: Buffer[]) => (b: Buffer) => {
      if (held + b.length <= HELD_MAX) {
        chunks.push(b);
        into.push(b);
        held += b.length;
      } else dropped += b.length;
    };
    child.stdout.on('data', keep(outs));
    child.stderr.on('data', keep(errs));
    // A command that ends before reading all of its input is not an error of ours.
    // A closed input, as when it was ignored, unless the command is given text to read.
    child.stdin.on('error', () => {});
    child.stdin.end(o.stdin ?? '');
    const kill = () => {
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, o.timeoutMs);
    const onAbort = () => {
      stopped = true;
      kill();
    };
    if (o.signal.aborted) onAbort();
    else o.signal.addEventListener('abort', onAbort, { once: true });
    const done = (code: number | null, failed: boolean) => {
      clearTimeout(timer);
      o.signal.removeEventListener('abort', onAbort);
      resolve({
        code,
        output: Buffer.concat(chunks).toString('utf8'),
        stdout: Buffer.concat(outs).toString('utf8'),
        stderr: Buffer.concat(errs).toString('utf8'),
        dropped,
        timedOut,
        stopped,
        failed,
      });
    };
    child.on('error', () => done(null, true));
    child.on('close', (code) => done(code, false));
  });
}
