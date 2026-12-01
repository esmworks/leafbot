import { spawn } from 'node:child_process';
import { JsonLines, RpcError } from './json-lines';

/**
 * Codex's account, read and signed in to through its own app server (`codex app-server`), as the
 * person would in Codex itself: the sign-in opens ChatGPT's page in a browser, or gives a code to
 * enter on another device, and Codex keeps the login. Nothing here sees a password or a token.
 */

/** How long a short look at the account may take, start-up included. */
const READ_TIMEOUT_MS = 20_000;

export interface CodexServer {
  rpc: JsonLines;
  close(): void;
}

/** Starts Codex's app server and introduces the app to it; `onNotice` hears what it tells. */
export async function startCodexServer(
  file: string,
  env: NodeJS.ProcessEnv,
  o: { version: string; onNotice?: (method: string, params: unknown) => void },
): Promise<CodexServer> {
  const child = spawn(file, ['app-server'], { env, stdio: ['pipe', 'pipe', 'ignore'] });
  const close = () => {
    if (child.exitCode === null && !child.killed) child.kill();
  };
  const rpc = new JsonLines(child.stdout, child.stdin, {
    // Nothing is asked of the app outside a turn; a request it has no use for is turned down.
    request: async (method) => {
      throw new RpcError(`not supported: ${method}`, -32601);
    },
    notification: (method, params) => o.onNotice?.(method, params),
  });
  child.on('error', () => child.stdout.destroy());
  try {
    await rpc.request('initialize', {
      clientInfo: { name: 'leafbot', title: 'Leaf Bot', version: o.version },
      capabilities: { experimentalApi: false, requestAttestation: false },
    });
    rpc.notify('initialized');
  } catch (err) {
    close();
    throw err;
  }
  return { rpc, close };
}

const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T> =>
  Promise.race([
    p,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), ms).unref()),
  ]);

/** Who is signed in to Codex: a ChatGPT account's e-mail, or a key; null when Codex did not answer. */
export async function codexAccount(
  file: string,
  env: NodeJS.ProcessEnv,
  o: { version: string },
): Promise<{ signedIn: boolean; email: string | null; apiKey: boolean } | null> {
  let server: CodexServer | null = null;
  try {
    return await withTimeout(
      (async () => {
        server = await startCodexServer(file, env, o);
        const r = await server.rpc.request<{ account: { type?: string; email?: string | null } | null }>(
          'account/read',
          {},
        );
        const a = r.account;
        return {
          signedIn: !!a,
          email: a?.type === 'chatgpt' ? (a.email ?? null) : null,
          apiKey: a?.type === 'apiKey',
        };
      })(),
      READ_TIMEOUT_MS,
    );
  } catch {
    return null;
  } finally {
    (server as CodexServer | null)?.close();
  }
}

/** A sign-in under way: where the person goes, the code they enter there, and how it ends. */
export interface CodexLogin {
  url: string;
  /** For a sign-in on another device: the code to enter on the page. */
  code: string | null;
  /** Settles once Codex says the sign-in is over: true when it went through. */
  done: Promise<{ ok: boolean; error: string | null }>;
  cancel(): void;
}

/**
 * Starts a ChatGPT sign-in in Codex. `browser` gives a page that sends the browser back to Codex on
 * this computer; `code` gives a page and a code to enter there, from any device. Codex stays running
 * until the sign-in ends or `timeoutMs` passes.
 */
export async function startCodexLogin(
  file: string,
  env: NodeJS.ProcessEnv,
  o: { version: string; mode: 'browser' | 'code'; timeoutMs: number },
): Promise<CodexLogin> {
  let finish: (r: { ok: boolean; error: string | null }) => void = () => {};
  const done = new Promise<{ ok: boolean; error: string | null }>((resolve) => (finish = resolve));
  let loginId: string | null = null;
  const server = await startCodexServer(file, env, {
    version: o.version,
    onNotice: (method, params) => {
      if (method !== 'account/login/completed') return;
      const p = params as { loginId?: string | null; success?: boolean; error?: string | null };
      if (loginId && p.loginId && p.loginId !== loginId) return;
      finish({ ok: !!p.success, error: p.error ?? null });
    },
  });
  void server.rpc.closed.catch(() => finish({ ok: false, error: null }));
  let started: { loginId: string; authUrl?: string; verificationUrl?: string; userCode?: string };
  try {
    started = await withTimeout(
      server.rpc.request('account/login/start', {
        type: o.mode === 'browser' ? 'chatgpt' : 'chatgptDeviceCode',
      }),
      READ_TIMEOUT_MS,
    );
  } catch (err) {
    server.close();
    throw err;
  }
  loginId = started.loginId;
  const timer = setTimeout(() => {
    void server.rpc.request('account/login/cancel', { loginId }).catch(() => {});
    finish({ ok: false, error: null });
  }, o.timeoutMs);
  timer.unref();
  void done.then(() => {
    clearTimeout(timer);
    // Codex writes its login before it tells; a moment more lets the last write land.
    setTimeout(() => server.close(), 500).unref();
  });
  return {
    url: started.authUrl ?? started.verificationUrl ?? '',
    code: started.userCode ?? null,
    done,
    cancel: () => {
      void server.rpc.request('account/login/cancel', { loginId }).catch(() => {});
      finish({ ok: false, error: null });
    },
  };
}
