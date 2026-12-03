import { spawn } from 'node:child_process';
import { join } from 'node:path';

/**
 * Google's Antigravity CLI, the way to Gemini on a Google account's own plan: Google stopped taking
 * personal Google sign-ins in its older Gemini CLI, which runs on a key only. The CLI keeps its sign-in
 * and its history in a folder the app gives it (`--gemini-dir`), apart from the person's own `~/.gemini`,
 * and in a file there rather than in the Mac's Keychain: the app can then tell whether it is signed in,
 * and signing out here does not sign the person's own copy out.
 */

/** Where Google publishes the CLI's releases. */
export const ANTIGRAVITY_RELEASES = 'google-antigravity/antigravity-cli';

/** The folder inside its home where the CLI keeps its sign-in, settings and logs. */
const APP_DATA = 'antigravity-acp';

/** The file the CLI keeps its Google sign-in in, inside `APP_DATA`. */
export const ANTIGRAVITY_TOKEN_FILE = 'antigravity-oauth-token';

/** The page Google ends a sign-in on: it shows the code that the person pastes back. */
const CALLBACK = 'https://antigravity.google/oauth-callback';

/** Its home, in the app's data folder. */
export function antigravityHome(dataDir: string): string {
  return join(dataDir, 'antigravity');
}

/** The file that holds its sign-in. */
export function antigravityTokenPath(home: string): string {
  return join(home, APP_DATA, ANTIGRAVITY_TOKEN_FILE);
}

/** Files the CLI keeps about a sign-in: removing them signs it out on this computer. */
export function antigravitySignInFiles(home: string): string[] {
  return [antigravityTokenPath(home), join(home, APP_DATA, 'cache', 'acp-auth-state.json')];
}

/** The folders it is started with; the CLI takes `--gemini-dir` only as an absolute path. */
export function antigravityArgs(home: string): string[] {
  return ['--gemini-dir', home, '--app-data-dir', APP_DATA];
}

/**
 * The release file for this computer; null where Google ships none the app can unpack. Windows gets
 * a zip and Linux with musl a build of its own, which the app does not install.
 */
export function antigravityAsset(platform: NodeJS.Platform, arch: string): string | null {
  const os = platform === 'darwin' ? 'mac' : platform === 'linux' ? 'linux' : null;
  const cpu = arch === 'x64' ? 'x64' : arch === 'arm64' ? 'arm64' : null;
  return os && cpu ? `agy_cli_${os}_${cpu}.tar.gz` : null;
}

/** The program inside the release file. */
export const ANTIGRAVITY_PROGRAM = 'antigravity';

/**
 * Variables that would move the CLI off the Google account: a key or a cloud project in the
 * environment would bill by the request, or bill another account, without anyone choosing it.
 */
const GOOGLE_KEYS = [
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'GOOGLE_APPLICATION_CREDENTIALS',
  'GOOGLE_CLOUD_PROJECT',
  'GOOGLE_CLOUD_LOCATION',
  'GOOGLE_CLOUD_QUOTA_PROJECT',
  'GOOGLE_GENAI_USE_VERTEXAI',
  'GCLOUD_PROJECT',
  'CLOUDSDK_CORE_PROJECT',
  'GEMINI_HOME',
];

/** The variables the CLI starts with: its sign-in in the file, and nothing that moves it off the account. */
export function antigravityEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out = { ...env };
  for (const k of GOOGLE_KEYS) delete out[k];
  out.AGY_CLI_FORCE_FILE_TOKEN_STORAGE = '1';
  return out;
}

const MAX_LINK = 16 * 1024;
const MAX_BEFORE_LINK = 64 * 1024;
const MAX_PASTE = 16 * 1024;

/**
 * Google's sign-in page in what the CLI printed: the first address printed in full, which must be
 * Google's own and send the browser back to the page that shows the code. Null while none is printed
 * in full; `false` when the first address is anything else.
 */
export function loginLink(output: string): string | null | false {
  const found = /https?:\/\/\S+(?=\s)/.exec(output)?.[0];
  if (found === undefined) return null;
  if (found.length > MAX_LINK) return false;
  let url: URL;
  try {
    url = new URL(found);
  } catch {
    return false;
  }
  const ok =
    url.origin === 'https://accounts.google.com' &&
    url.pathname.startsWith('/o/oauth2/') &&
    !url.username &&
    !url.password &&
    url.searchParams.getAll('redirect_uri').length === 1 &&
    url.searchParams.get('redirect_uri') === CALLBACK &&
    url.searchParams.get('response_type') === 'code';
  return ok ? found : false;
}

/**
 * The one line to hand the CLI for what the person pasted: the code Google showed, or the address of
 * the page it ended on with the code in it. Null when it is neither.
 */
export function loginInput(pasted: string): string | null {
  const text = pasted.trim();
  if (!text || text.length > MAX_PASTE || /[\r\n\0]/.test(text)) return null;
  if (!/^https?:\/\//i.test(text)) return /^[\w./~+=%-]+$/.test(text) ? text : null;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  const page = new URL(CALLBACK);
  if (url.origin !== page.origin || url.pathname !== page.pathname || url.username || url.password)
    return null;
  return url.searchParams.getAll('code').length === 1 && url.searchParams.get('code') ? text : null;
}

/** Why a sign-in did not go through, as a key of the server's catalog. */
export type AntigravityLoginError =
  'agentTools.googleNoLink' | 'agentTools.googleFailed' | 'agentTools.googleExpired';

export interface AntigravityLogin {
  /** Google's sign-in page. */
  url: string;
  /** Hands the CLI what the person pasted; false when it is not a code or the page's address. */
  submit(pasted: string): boolean;
  /** Settles once the CLI is done: ok when it saved the sign-in. */
  done: Promise<{ ok: boolean; error: AntigravityLoginError | null }>;
  cancel(): void;
}

/**
 * Starts a Google sign-in with the CLI's own `acp --login`: it prints Google's page and then reads
 * one line, the code that page ends with. It opens no browser and needs no listener on this computer,
 * so it signs in the same way from this computer and from another device. Nothing it prints after the
 * page is kept: that can hold the code.
 */
export function startAntigravityLogin(
  file: string,
  env: NodeJS.ProcessEnv,
  o: { home: string; timeoutMs: number; startMs?: number },
): Promise<AntigravityLogin> {
  // Over SSH it prints the page only; otherwise it also opens it, on whichever computer runs it.
  const { DISPLAY: _d, WAYLAND_DISPLAY: _w, ...rest } = antigravityEnv(env);
  const child = spawn(file, ['acp', '--login', ...antigravityArgs(o.home)], {
    cwd: o.home,
    env: { ...rest, SSH_CONNECTION: '127.0.0.1 0 127.0.0.1 0' },
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  child.stdin.on('error', () => {});
  let timer: NodeJS.Timeout | undefined;
  // Why it was ended here; `cancelled` is the person's own choice and no error.
  let ended: AntigravityLoginError | 'cancelled' | null = null;
  const end = (why: AntigravityLoginError | 'cancelled') => {
    ended ??= why;
    child.kill('SIGTERM');
  };
  const exited = new Promise<number | null>((resolve) => {
    child.once('close', (code) => resolve(code));
    child.once('error', () => resolve(null));
  });
  const done = exited.then((code): { ok: boolean; error: AntigravityLoginError | null } => {
    clearTimeout(timer);
    if (code === 0 && !ended) return { ok: true, error: null };
    if (ended === 'cancelled') return { ok: false, error: null };
    return { ok: false, error: ended ?? 'agentTools.googleFailed' };
  });

  return new Promise<AntigravityLogin>((resolve, reject) => {
    let output = '';
    let found = false;
    const start = setTimeout(() => {
      end('agentTools.googleNoLink');
    }, o.startMs ?? 60_000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (found) return;
      output += chunk;
      const link = loginLink(output);
      if (link === null && output.length <= MAX_BEFORE_LINK) return;
      output = '';
      found = true;
      clearTimeout(start);
      if (!link) {
        end('agentTools.googleNoLink');
        return;
      }
      timer = setTimeout(() => end('agentTools.googleExpired'), o.timeoutMs);
      let sent = false;
      resolve({
        url: link,
        submit(pasted) {
          const line = loginInput(pasted);
          if (!line || sent || ended) return false;
          sent = true;
          child.stdin.write(`${line}\n`);
          return true;
        },
        done,
        cancel: () => end('cancelled'),
      });
    });
    void done.then((r) => {
      clearTimeout(start);
      if (!found) reject(new Error(r.error ?? 'agentTools.googleNoLink'));
    });
  });
}
