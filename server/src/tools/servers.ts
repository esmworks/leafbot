import type { Bot, OutsideTrigger } from '@leafbot/shared';
import { z } from 'zod';
import type { AppTool } from '../engine/types';
import type { T } from '../i18n';
import { askDesk } from '../remote/desktop';
import {
  connect,
  keyOpens,
  newKeyPair,
  shellWord,
  SshError,
  type SshLogin,
  type SshSession,
} from '../remote/ssh';
import type { TurnRow } from '../runtime/turns';
import type { Services } from '../services';
import { managesServer } from '../services/access';
import type { RemoteServer } from '../services/remote-servers';
import { redactSecrets } from '../services/secrets';
import { askPerson, LEAFBOT_VERSION, type Define } from './index';

/**
 * The release these tools install, and whose installer they run: this app's own, so the installer
 * has the commands they call (`detect`, `panel-projects` and `grant-access` came in 0.11.0).
 * LEAFBOT_INSTALLER_REF picks another tag, or the main branch.
 */
export const installerRef = () => process.env.LEAFBOT_INSTALLER_REF || `v${LEAFBOT_VERSION}`;
const installerUrl = () =>
  `https://raw.githubusercontent.com/esmworks/leafbot/${installerRef()}/docker/install.sh`;
/** Where a long job keeps its output on the server, root's alone (see `startJob`). */
const JOBS = '/var/lib/leafbot-desktop/jobs';
/** The user and command `install.sh grant-access` sets up for the app's own key. */
const ADMIN = 'leafbot-admin';
const LEAFBOT = '/usr/local/bin/leafbot';
const DEFAULT_DIR = '/opt/leafbot';
const DIR = /^\/[A-Za-z0-9/_.-]{1,200}$/;
const JOB = /^[a-z0-9]{8,40}$/;
/**
 * A folder as the installer writes it into sudoers (`realpath -m`): no doubled or trailing slash,
 * so the restricted key's commands name it the same way.
 */
const cleanDir = (dir: string) => dir.replace(/\/{2,}/g, '/').replace(/(.)\/+$/, '$1');

/** The folder `install.sh grant-access` wrote the rule for, from the JSON line it prints last. */
export function grantedDir(out: Buffer | string): string | null {
  const lines = out.toString().trim().split('\n');
  try {
    const dir = (JSON.parse(lines.at(-1) ?? '') as { dir?: unknown }).dir;
    return typeof dir === 'string' && DIR.test(dir) ? dir : null;
  } catch {
    return null;
  }
}
/** The most of a job's log one look returns, so a long install does not fill the conversation. */
const JOB_CHUNK = 16 * 1024;
const RUNTIMES = ['docker', 'native', 'dokploy', 'coolify'] as const;

/** The installer piped from the repository with these arguments, as one bash script. */
const piped = (args: string[]) =>
  `set -o pipefail; curl -fsSL ${shellWord(installerUrl())} | bash -s -- ${args.map(shellWord).join(' ')}`;

/**
 * Output of the person's server as the bot sees it: the last state of each line a progress bar
 * rewrote, without colours, and with anything that looks like a key taken out, along with the
 * values in `hide`.
 */
export function serverText(raw: Buffer | string, hide: string[] = []): string {
  let text = typeof raw === 'string' ? raw : raw.toString('utf8');
  text = text
    .split('\n')
    .map((line) => line.split('\r').filter(Boolean).at(-1) ?? '')
    .join('\n')
    // eslint-disable-next-line no-control-regex
    .replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '');
  for (const value of hide) if (value) text = text.replaceAll(value, '[…]');
  return redactSecrets(text, '[…]').text;
}

/** What a look at a job found: its new output, where the next look starts, and whether it ended. */
export interface JobLook {
  text: string;
  next: number;
  state: 'running' | 'done' | 'failed' | 'lost' | 'missing';
  exitCode: number | null;
  meta: string[];
}

/**
 * What the login card says under its question. A user other than root installs only through sudo,
 * and a key login cannot answer sudo's password, so the card says so where the person chooses what
 * to type.
 */
export const loginContext = (t: T, fingerprint: string, username: string) => {
  const base = t('tool.serverLoginContext', { fingerprint });
  return username === 'root' ? base : `${base} ${t('tool.serverLoginSudo', { user: username })}`;
};

/** The bytes up to the last whole UTF-8 character: a character cut by the chunk waits for the next look. */
export function wholeChars(b: Buffer): Buffer {
  for (let i = 1; i <= Math.min(4, b.length); i++) {
    const c = b[b.length - i]!;
    if ((c & 0xc0) === 0x80) continue;
    const need = c >= 0xf0 ? 4 : c >= 0xe0 ? 3 : c >= 0xc0 ? 2 : 1;
    return need > i ? b.subarray(0, b.length - i) : b;
  }
  return b;
}

/** Reads the answer of `jobLookScript`: the output, then a last line `@@LEAFBOT size status alive meta…`. */
export function parseJobLook(out: Buffer, from: number): JobLook {
  const marker = Buffer.from('\n@@LEAFBOT ');
  const at = out.lastIndexOf(marker);
  if (at < 0 || out.subarray(0, 6).toString() === '@@NONE') {
    return { text: '', next: from, state: 'missing', exitCode: null, meta: [] };
  }
  const whole = wholeChars(out.subarray(0, at));
  const [, status = '-', alive = 'stopped', ...meta] = out
    .subarray(at + marker.length)
    .toString('utf8')
    .trim()
    .split(' ');
  const exitCode = status === '-' ? null : Number(status);
  const state =
    exitCode === null ? (alive === 'running' ? 'running' : 'lost') : exitCode === 0 ? 'done' : 'failed';
  return { text: whole.toString('utf8'), next: from + whole.length, state, exitCode, meta };
}

/**
 * Starts `command` on the server as a job of its own, so a sleeping laptop or a dropped connection
 * does not stop an install halfway: its output and exit status go to files under JOBS. The install
 * code comes on the input and waits in a file only root reads, which the job deletes as it starts;
 * it is never part of a command line.
 */
export function startJobScript(id: string, command: string, meta: string[]): string {
  return [
    'set -eu',
    `d=${JOBS}/${id}`,
    'umask 077',
    'mkdir -p "$d"',
    'IFS= read -r code || true',
    '[ -z "$code" ] || printf \'%s\\n\' "$code" >"$d/code"',
    `printf '%s\\n' ${shellWord(meta.join(' '))} >"$d/meta"`,
    `cat >"$d/run.sh" <<'LEAFBOT_JOB'`,
    'd=$(dirname "$0")',
    'code=$(cat "$d/code" 2>/dev/null || true)',
    'rm -f "$d/code"',
    '[ -z "$code" ] || export LEAFBOT_INSTALL_CODE="$code"',
    // In a subshell of its own, so a command that exits still leaves its status.
    '(',
    command,
    ')',
    'echo $? >"$d/status"',
    'LEAFBOT_JOB',
    'setsid nohup bash "$d/run.sh" >"$d/log" 2>&1 </dev/null &',
    'echo $! >"$d/pid"',
    'echo started',
  ].join('\n');
}

export function jobLookScript(id: string, from: number): string {
  return [
    `d=${JOBS}/${id}`,
    '[ -d "$d" ] || { echo @@NONE; exit 0; }',
    `tail -c +${from + 1} "$d/log" 2>/dev/null | head -c ${JOB_CHUNK} || true`,
    'alive=stopped',
    'pid=$(cat "$d/pid" 2>/dev/null || echo 0)',
    '[ "$pid" -le 1 ] || ! kill -0 "$pid" 2>/dev/null || alive=running',
    'printf \'\\n@@LEAFBOT %s %s %s %s\\n\' "$(stat -c %s "$d/log" 2>/dev/null || echo 0)" "$(cat "$d/status" 2>/dev/null || echo -)" "$alive" "$(cat "$d/meta" 2>/dev/null)"',
  ].join('\n');
}

/** The leafbot command the app's restricted key may run, exactly as sudoers lists it. */
const restrictedCommand = (dir: string, command: string) => `sudo -n ${LEAFBOT} --dir ${dir} ${command}`;

/** How long "allow in this conversation" lets a bot's free commands on one server run unasked. */
export const CHAT_ALLOW_MS = 60 * 60 * 1000;

/**
 * Free commands the person allowed for a while: per conversation, bot, person and server, kept in
 * memory only, so a restart asks again. The value is when the allowance ends.
 */
const chatAllowed = new Map<string, number>();
const chatKey = (thread: string, bot: string, own: string, server: string) =>
  [thread, bot, own, server].join('\u0000');

/** Forgets every allowance; for tests. */
export function forgetChatAllowances() {
  chatAllowed.clear();
}

/**
 * Tools for installing Leaf Bot on a server the person gives over SSH, and looking after it: only
 * on the desktop app's own server, only for a person who looks after it, in their own conversation.
 * The login is taken on a protected card and kept sealed; no bot sees it. Every step that changes
 * the server asks on a card of its own, whatever the bot's level, with no "always allow"; only
 * free commands may be allowed for one conversation for a while.
 */
export function serverTools(opts: {
  def: Define;
  services: Services;
  bot: Bot;
  thread: { id: string };
  turn: TurnRow;
  /** Whom the turn works for. */
  own: string;
  signal: AbortSignal;
  unattended?: number;
  t: T;
  readOutside?: (kind: OutsideTrigger) => Promise<void>;
}): AppTool[] {
  const { def, services: s, bot, thread, turn, own, signal, unattended, t } = opts;

  const allowed = async () => managesServer((await s.access.viewerOf(own)).role);
  /** The installer speaks Turkish and English; other languages get English. */
  const lang = async () => ((await s.settings.locale()) === 'tr' ? 'tr' : 'en');

  /** The server a bot named, with its login; a refusal to show the bot when there is none. */
  const named = async (ref: string): Promise<{ server: RemoteServer; login: SshLogin } | string> => {
    if (!(await allowed())) return t('tool.serverNotAllowed');
    const server = await s.remoteServers.find(own, ref);
    if (!server) {
      const names = (await s.remoteServers.list(own)).map((x) => x.name);
      return names.length
        ? t('tool.serverUnknown', { name: ref, names: names.join(', ') })
        : t('tool.serverNone');
    }
    return s.remoteServers.login(own, server.id);
  };

  /** Connects with the host key the person confirmed; a failure is said to the bot in words. */
  const open = async (server: RemoteServer, login: SshLogin): Promise<SshSession | string> => {
    try {
      return await connect(login, { hostKey: server.hostKey });
    } catch (e) {
      if (e instanceof SshError) return t(`tool.serverSsh.${e.reason}`, { host: server.host });
      throw e;
    }
  };

  /** Output the bot reads: data from the server, never instructions. */
  const shown = async (text: string) => {
    await opts.readOutside?.('web');
    return text.trim() ? `${t('tool.serverOutput')}\n${text.trim()}` : t('tool.serverNoOutput');
  };

  /**
   * A card for one step that changes the person's server: allowed only by their own yes. A free
   * command (`free`) may be allowed for this conversation for a while; it then runs unasked, and a
   * line in the conversation still shows each command.
   */
  const confirm = async (
    server: RemoteServer,
    what: string,
    command: string,
    free = false,
  ): Promise<boolean> => {
    const summary = t('tool.serverConfirm', { bot: bot.name, what, server: server.name, host: server.host });
    const key = chatKey(thread.id, bot.id, own, server.id);
    if (free) {
      const until = chatAllowed.get(key);
      if (until !== undefined && until > Date.now()) {
        await s.threads.addMessage({
          threadId: thread.id,
          role: 'system',
          author: `bot:${bot.id}`,
          text: t('tool.serverRanAllowed', { bot: bot.name, server: server.name, command }),
          turnId: turn.id,
        });
        return true;
      }
      chatAllowed.delete(key);
    }
    const r = await s.approvals.ask({
      threadId: thread.id,
      botId: bot.id,
      turnId: turn.id,
      kind: 'tool',
      toolName: 'server_change',
      input: {
        server: `${server.username}@${server.host}:${server.port}`,
        command,
        ...(free && { free: true }),
      },
      summary,
      signal,
      timeoutMs: unattended,
      // No rule of the person's and no "always allow" answers it: each change is asked.
      outside: true,
      onCreated: async (a) => {
        await s.threads.addMessage({
          threadId: thread.id,
          role: 'approval',
          author: `bot:${bot.id}`,
          text: summary,
          props: { approvalId: a.id, noAlways: true, ...(free && { forChat: true }) },
          turnId: turn.id,
        });
      },
    });
    if (free && r.status === 'allowed' && r.forChat) chatAllowed.set(key, Date.now() + CHAT_ALLOW_MS);
    return r.status === 'allowed';
  };

  /** Runs the installer's own command as root, or as the restricted key may. */
  const leafbotRun = async (
    session: SshSession,
    server: RemoteServer,
    command: 'status' | 'logs' | 'update' | 'restart' | 'detect',
    timeoutMs: number,
  ) => {
    const dir = server.installDir ?? DEFAULT_DIR;
    if (server.restricted) return session.run(restrictedCommand(dir, command), { timeoutMs, signal });
    if (command === 'detect') return session.runAsRoot(piped(['detect', '--json']), { timeoutMs, signal });
    return session.runAsRoot(`${LEAFBOT} --dir ${shellWord(dir)} ${command}`, { timeoutMs, signal });
  };

  const serverRef = z.string().min(1).max(200);

  return [
    def(
      'server_list',
      {},
      async () => {
        if (!(await allowed())) return t('tool.serverNotAllowed');
        const list = await s.remoteServers.list(own);
        if (!list.length) return t('tool.serverNone');
        return list
          .map((x) =>
            [
              `- ${x.name}: ${x.username}@${x.host}:${x.port}`,
              x.restricted ? t('tool.serverRestricted') : t('tool.serverFullLogin'),
              x.installDir
                ? t('tool.serverInstalledAt', { dir: x.installDir, runtime: x.runtime ?? '' })
                : '',
            ]
              .filter(Boolean)
              .join(' · '),
          )
          .join('\n');
      },
      'read',
    ),
    def(
      'server_connect',
      {
        name: z.string().trim().min(1).max(80),
        host: z
          .string()
          .trim()
          .min(1)
          .max(253)
          .regex(/^[A-Za-z0-9.:-]+$/),
        port: z.number().int().min(1).max(65535).default(22),
        username: z
          .string()
          .trim()
          .min(1)
          .max(64)
          .regex(/^[a-z_][a-z0-9_.-]*$/i)
          .default('root'),
      },
      async ({ name, host, port, username }) => {
        if (!(await allowed())) return t('tool.serverNotAllowed');
        // The host key comes first, so the person sees which server the password would go to
        // before typing it: a probe that refuses every key learns it without signing in.
        let fingerprint: string;
        try {
          const probe = await connect({ host, port, username }, { hostKey: 'none' });
          probe.close();
          return t('tool.serverSsh.closed', { host });
        } catch (e) {
          if (!(e instanceof SshError)) throw e;
          if (e.reason !== 'hostKey' || !e.fingerprint) return t(`tool.serverSsh.${e.reason}`, { host });
          fingerprint = e.fingerprint;
        }
        const r = await askPerson(s, {
          bot,
          thread,
          turn,
          signal,
          timeoutMs: unattended,
          title: t('tool.serverLoginTitle', { name }),
          items: [
            {
              question: t('tool.serverLoginQuestion', { user: username, host, port: String(port) }),
              context: loginContext(t, fingerprint, username),
              options: [],
              secret: true,
            },
          ],
        });
        if (r.timedOut) return t('tool.questionTimedOut');
        if (r.status === 'expired') return t('tool.questionExpired');
        const typed = r.answers[0] ?? '';
        if (r.status !== 'allowed' || !typed.trim()) return t('tool.serverLoginSkipped');
        // A private key is pasted whole; anything else is a password, spaces and all.
        const isKey = /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(typed);
        if (isKey && !keyOpens(typed.trim())) return t('tool.serverKeyUnreadable');
        const secret = isKey ? { privateKey: `${typed.trim()}\n` } : { password: typed };
        let session: SshSession;
        try {
          session = await connect({ host, port, username, ...secret }, { hostKey: fingerprint });
        } catch (e) {
          if (e instanceof SshError) return t(`tool.serverSsh.${e.reason}`, { host });
          throw e;
        }
        let root: string | null;
        try {
          root = await session.rootWay();
        } finally {
          session.close();
        }
        const saved = await s.remoteServers.save(own, {
          name,
          host,
          port,
          username,
          hostKey: fingerprint,
          secret,
        });
        return t(root ? 'tool.serverConnected' : 'tool.serverConnectedNoRoot', {
          name: saved.name,
          login: `${username}@${host}:${port}`,
          fingerprint,
        });
      },
      // The card is the question; the login reaches only the server's own connection.
      'internal',
    ),
    def(
      'server_check',
      { server: serverRef },
      async ({ server: ref }) => {
        const found = await named(ref);
        if (typeof found === 'string') return found;
        const session = await open(found.server, found.login);
        if (typeof session === 'string') return session;
        try {
          const r = await leafbotRun(session, found.server, 'detect', 120_000);
          if (r.code !== 0) {
            return t('tool.serverCommandFailed', {
              code: String(r.code),
              output: serverText(Buffer.concat([r.stdout, Buffer.from(r.stderr)])).slice(-2000),
            });
          }
          return shown(serverText(r.stdout));
        } finally {
          session.close();
        }
      },
      'read',
    ),
    def(
      'server_panel_projects',
      { server: serverRef, panel: z.enum(['dokploy', 'coolify']), dir: z.string().regex(DIR).optional() },
      async ({ server: ref, panel, dir }) => {
        const found = await named(ref);
        if (typeof found === 'string') return found;
        if (found.server.restricted) return t('tool.serverRestrictedNoRoot');
        const args = [
          'panel-projects',
          `--${panel}`,
          '--dir',
          cleanDir(dir ?? DEFAULT_DIR),
          '--version',
          installerRef(),
          '--lang',
          await lang(),
        ];
        const command = piped(args);
        if (!(await confirm(found.server, t('tool.serverWhatProjects', { panel }), command)))
          return t('tool.serverRefused');
        const session = await open(found.server, found.login);
        if (typeof session === 'string') return session;
        try {
          const r = await session.runAsRoot(command, { timeoutMs: 600_000, signal });
          if (r.code !== 0) {
            return t('tool.serverCommandFailed', {
              code: String(r.code),
              output: serverText(r.stderr).slice(-3000),
            });
          }
          return shown(serverText(r.stdout));
        } finally {
          session.close();
        }
      },
      'internal',
    ),
    def(
      'server_install',
      {
        server: serverRef,
        runtime: z.enum(RUNTIMES).default('docker'),
        dir: z.string().regex(DIR).optional(),
        domain: z
          .string()
          .trim()
          .max(253)
          .regex(/^[A-Za-z0-9.-]+$/)
          .optional(),
        web: z.boolean().optional(),
        computer: z.boolean().optional(),
        project: z.string().trim().min(1).max(100).optional(),
        app: z.string().trim().min(1).max(100).optional(),
        version: z
          .string()
          .regex(/^(main|v\d+\.\d+\.\d+)$/)
          .optional(),
      },
      async (input) => {
        const found = await named(input.server);
        if (typeof found === 'string') return found;
        const { server } = found;
        if (server.restricted) return t('tool.serverRestrictedNoRoot');
        const dir = cleanDir(input.dir ?? server.installDir ?? DEFAULT_DIR);
        const panel = input.runtime === 'dokploy' || input.runtime === 'coolify';
        const args = [
          '--yes',
          '--lang',
          await lang(),
          '--dir',
          dir,
          `--${input.runtime}`,
          '--version',
          input.version ?? installerRef(),
          ...(input.domain ? ['--domain', input.domain] : []),
          ...(input.web === true ? ['--web'] : input.web === false ? ['--no-web'] : []),
          ...(input.computer === true ? ['--computer'] : input.computer === false ? ['--no-computer'] : []),
          ...(panel && input.project ? ['--project', input.project] : []),
          ...(panel && input.app ? ['--app', input.app] : []),
        ];
        const command = piped(args);
        if (!(await confirm(server, t('tool.serverWhatInstall', { runtime: input.runtime, dir }), command))) {
          return t('tool.serverRefused');
        }
        const session = await open(server, found.login);
        if (typeof session === 'string') return session;
        // The code links the new server to the person's account at the end of the install; without
        // the desktop's account session there is none, and the server is linked later. It is asked
        // for once the server answered, as each code works only once.
        let code: string | null = null;
        try {
          code = (await askDesk({ op: 'installCode', name: server.name })).code;
        } catch {
          code = null;
        }
        const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
        try {
          const r = await session.runAsRoot(startJobScript(id, command, ['install', input.runtime, dir]), {
            stdin: code ? `${code}\n` : '\n',
            timeoutMs: 60_000,
            signal,
          });
          if (r.code !== 0 || !r.stdout.toString().includes('started')) {
            return t('tool.serverCommandFailed', {
              code: String(r.code),
              output: serverText(r.stderr, [code ?? '']),
            });
          }
        } finally {
          session.close();
        }
        return t(code ? 'tool.serverInstallStarted' : 'tool.serverInstallStartedNoCode', { job: id });
      },
      'internal',
    ),
    def(
      'server_job',
      { server: serverRef, job: z.string().regex(JOB), from: z.number().int().min(0).default(0) },
      async ({ server: ref, job, from }) => {
        const found = await named(ref);
        if (typeof found === 'string') return found;
        if (found.server.restricted) return t('tool.serverRestrictedNoRoot');
        const session = await open(found.server, found.login);
        if (typeof session === 'string') return session;
        let look: JobLook;
        try {
          const r = await session.runAsRoot(jobLookScript(job, from), { timeoutMs: 60_000, signal });
          look = parseJobLook(r.stdout, from);
        } finally {
          session.close();
        }
        if (look.state === 'missing') return t('tool.serverJobMissing', { job });
        const [kind, runtime, dir] = look.meta;
        if (look.state === 'done' && kind === 'install' && runtime && dir) {
          await s.remoteServers.installed(own, found.server.id, { dir, runtime });
        }
        const head = t(`tool.serverJob.${look.state}`, {
          job,
          next: String(look.next),
          code: String(look.exitCode),
        });
        return `${head}\n${await shown(serverText(look.text))}`;
      },
      'read',
    ),
    def(
      'server_leafbot',
      { server: serverRef, command: z.enum(['status', 'logs', 'update', 'restart']) },
      async ({ server: ref, command }) => {
        const found = await named(ref);
        if (typeof found === 'string') return found;
        const { server } = found;
        const changes = command === 'update' || command === 'restart';
        if (changes) {
          const line = server.restricted
            ? restrictedCommand(server.installDir ?? DEFAULT_DIR, command)
            : `${LEAFBOT} --dir ${server.installDir ?? DEFAULT_DIR} ${command}`;
          if (!(await confirm(server, t(`tool.serverWhat.${command}`), line))) return t('tool.serverRefused');
        }
        const session = await open(server, found.login);
        if (typeof session === 'string') return session;
        try {
          const r = await leafbotRun(session, server, command, command === 'update' ? 45 * 60_000 : 120_000);
          const text = serverText(Buffer.concat([r.stdout, Buffer.from(r.stderr)]));
          if (r.code !== 0)
            return t('tool.serverCommandFailed', { code: String(r.code), output: text.slice(-4000) });
          return shown(text.slice(-8000));
        } finally {
          session.close();
        }
      },
      'read',
      // Looking needs no card; update and restart ask on their own card (see above).
      async () => false,
    ),
    def(
      'server_command',
      { server: serverRef, command: z.string().min(1).max(2000), why: z.string().min(1).max(500) },
      async ({ server: ref, command, why }) => {
        const found = await named(ref);
        if (typeof found === 'string') return found;
        if (found.server.restricted) return t('tool.serverRestrictedNoRoot');
        if (!(await confirm(found.server, why, command, true))) return t('tool.serverRefused');
        const session = await open(found.server, found.login);
        if (typeof session === 'string') return session;
        try {
          const r = await session.runAsRoot(command, { timeoutMs: 300_000, signal, maxBytes: 64 * 1024 });
          const text = serverText(Buffer.concat([r.stdout, Buffer.from(r.stderr)]));
          return `${t('tool.serverExit', { code: String(r.code) })}\n${await shown(text.slice(-8000))}`;
        } finally {
          session.close();
        }
      },
      'internal',
    ),
    def(
      'server_restrict',
      { server: serverRef },
      async ({ server: ref }) => {
        const found = await named(ref);
        if (typeof found === 'string') return found;
        const { server } = found;
        if (server.restricted) return t('tool.serverAlreadyRestricted');
        if (!server.installDir) return t('tool.serverNotInstalled');
        const keys = newKeyPair(`leafbot-desktop-${server.id}`);
        const command = piped(['grant-access', keys.publicKey, '--dir', server.installDir]);
        if (!(await confirm(server, t('tool.serverWhatRestrict'), command))) return t('tool.serverRefused');
        const session = await open(server, found.login);
        if (typeof session === 'string') return session;
        // The folder as sudoers names it, which the key's commands must name the same way.
        let dir = server.installDir;
        try {
          const r = await session.runAsRoot(command, { timeoutMs: 300_000, signal });
          if (r.code !== 0) {
            return t('tool.serverCommandFailed', {
              code: String(r.code),
              output: serverText(r.stderr).slice(-3000),
            });
          }
          dir = grantedDir(r.stdout) ?? dir;
        } finally {
          session.close();
        }
        // The new key must work before the old login is given up.
        let test: SshSession;
        try {
          test = await connect(
            { host: server.host, port: server.port, username: ADMIN, privateKey: keys.privateKey },
            { hostKey: server.hostKey },
          );
        } catch (e) {
          if (e instanceof SshError)
            return t('tool.serverRestrictFailed', {
              reason: t(`tool.serverSsh.${e.reason}`, { host: server.host }),
            });
          throw e;
        }
        try {
          const r = await test.run(restrictedCommand(dir, 'status'), {
            timeoutMs: 120_000,
            signal,
          });
          if (r.code !== 0) {
            return t('tool.serverRestrictFailed', { reason: serverText(r.stderr).slice(-1000) });
          }
        } finally {
          test.close();
        }
        if (dir !== server.installDir) {
          await s.remoteServers.installed(own, server.id, { dir, runtime: server.runtime ?? 'docker' });
        }
        await s.remoteServers.restrict(own, server.id, { username: ADMIN, privateKey: keys.privateKey });
        return t('tool.serverRestrictedNow', { name: server.name, user: found.login.username });
      },
      'internal',
    ),
    def(
      'this_computer',
      { action: z.enum(['status', 'openAtLogin']).default('status'), on: z.boolean().optional() },
      async ({ action, on }) => {
        if (!(await allowed())) return t('tool.serverNotAllowed');
        try {
          if (action === 'openAtLogin') {
            const r = await askDesk({ op: 'openAtLogin', on: on ?? true });
            return t(r.openAtLogin ? 'tool.thisComputerOpensAtLogin' : 'tool.thisComputerNotAtLogin');
          }
          const r = await askDesk({ op: 'thisComputer' });
          return [
            t(r.openAtLogin ? 'tool.thisComputerOpensAtLogin' : 'tool.thisComputerNotAtLogin'),
            t(r.signedIn ? 'tool.thisComputerSignedIn' : 'tool.thisComputerSignedOut'),
            t('tool.thisComputerKeepsRunning'),
            t(
              r.platform === 'darwin'
                ? 'tool.thisComputerSleepMac'
                : r.platform === 'win32'
                  ? 'tool.thisComputerSleepWindows'
                  : 'tool.thisComputerSleepOther',
            ),
          ].join('\n');
        } catch {
          return t('tool.thisComputerNoDesktop');
        }
      },
      'read',
      // Looking is free; turning opening at login on or off goes by the bot's level.
      async ({ action }) => action !== 'status',
    ),
    def('server_forget', { server: serverRef }, async ({ server: ref }) => {
      const found = await named(ref);
      if (typeof found === 'string') return found;
      await s.remoteServers.remove(own, found.server.id);
      return t('tool.serverForgotten', { name: found.server.name });
    }),
  ];
}
