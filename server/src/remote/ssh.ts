/**
 * SSH to a server the person gave the desktop app, for the setup bot: connecting with a password or
 * a private key, checking the server's host key against the one the person confirmed, and running
 * commands, as root where the login allows it. Only the server process uses it; the secrets it is
 * handed never reach a bot.
 */
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import ssh2, { type Client as SshClient } from 'ssh2';

// ssh2 is CommonJS and stays outside the server's bundle: Node gives such a package to an ES module
// only as its default export, so named imports of it fail when the bundled server starts.
const { Client, utils } = ssh2;
type Client = SshClient;

export interface SshLogin {
  host: string;
  port: number;
  username: string;
  password?: string;
  privateKey?: string;
  passphrase?: string;
}

export type SshFailure = 'unreachable' | 'auth' | 'hostKey' | 'timeout' | 'closed' | 'sudo' | 'key';

export class SshError extends Error {
  constructor(
    readonly reason: SshFailure,
    message: string,
    /** The host key the server showed, when the failure is about it. */
    readonly fingerprint?: string,
  ) {
    super(message);
  }
}

/** The host key's fingerprint as OpenSSH prints it: `SHA256:` and base64 without padding. */
export function fingerprintOf(key: Buffer): string {
  return `SHA256:${createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`;
}

/** A word for a POSIX shell, as one argument. */
export const shellWord = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** Whether a private key opens, with its passphrase if it has one; ssh2 reads OpenSSH and PEM keys. */
export function keyOpens(privateKey: string, passphrase?: string): boolean {
  const parsed = utils.parseKey(privateKey, passphrase);
  return !(parsed instanceof Error) && !Array.isArray(parsed) && parsed.isPrivateKey();
}

/** An SSH wire string: its length as four bytes, then the bytes. */
const sshString = (b: Buffer | string) => {
  const body = typeof b === 'string' ? Buffer.from(b) : b;
  const len = Buffer.alloc(4);
  len.writeUInt32BE(body.length);
  return Buffer.concat([len, body]);
};

/**
 * A new Ed25519 key pair: the private key in OpenSSH form, and the public key's line.
 *
 * The keys come from Node and are written out here rather than by ssh2's generator: ssh2 1.17
 * strips leading zero bytes from the public key as if it were a number, so about one key in 256
 * (those whose public key starts with a zero byte) came out 31 bytes long and would not open.
 */
export function newKeyPair(comment: string): { privateKey: string; publicKey: string } {
  const jwk = generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' });
  const pub = Buffer.from(jwk.x!, 'base64url');
  const seed = Buffer.from(jwk.d!, 'base64url');
  const blob = Buffer.concat([sshString('ssh-ed25519'), sshString(pub)]);
  const check = randomBytes(4);
  const secret = Buffer.concat([
    check,
    check,
    sshString('ssh-ed25519'),
    sshString(pub),
    sshString(Buffer.concat([seed, pub])),
    sshString(comment),
  ]);
  // Padded with 1, 2, 3, ... to the cipher's block size, which is 8 with no cipher.
  const pad = Buffer.from(Array.from({ length: (8 - (secret.length % 8)) % 8 }, (_, i) => i + 1));
  const body = Buffer.concat([
    Buffer.from('openssh-key-v1\0'),
    sshString('none'),
    sshString('none'),
    sshString(''),
    Buffer.from([0, 0, 0, 1]),
    sshString(blob),
    sshString(Buffer.concat([secret, pad])),
  ]);
  const lines = body.toString('base64').match(/.{1,70}/g)!;
  return {
    privateKey: `-----BEGIN OPENSSH PRIVATE KEY-----\n${lines.join('\n')}\n-----END OPENSSH PRIVATE KEY-----\n`,
    publicKey: `ssh-ed25519 ${blob.toString('base64')} ${comment}`,
  };
}

export interface RunResult {
  code: number | null;
  stdout: Buffer;
  stderr: string;
  /** The output went past the limit; what is kept is its end. */
  cut: boolean;
}

export interface RunOpts {
  /** Written to the command's input, which is then closed. */
  stdin?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** The most output kept, from the end; 256 KB by default. */
  maxBytes?: number;
}

const DEFAULT_TIMEOUT = 120_000;
const MAX_BYTES = 256 * 1024;

/** Keeps the last `max` bytes of a stream. */
class Tail {
  private parts: Buffer[] = [];
  private size = 0;
  cut = false;
  constructor(private max: number) {}
  push(b: Buffer) {
    this.parts.push(b);
    this.size += b.length;
    while (this.size > this.max && this.parts.length > 1) {
      this.size -= this.parts.shift()!.length;
      this.cut = true;
    }
    if (this.size > this.max) {
      const only = this.parts[0]!;
      this.parts = [only.subarray(only.length - this.max)];
      this.size = this.max;
      this.cut = true;
    }
  }
  get value() {
    return Buffer.concat(this.parts);
  }
}

export class SshSession {
  constructor(
    private client: Client,
    readonly fingerprint: string,
    readonly login: SshLogin,
  ) {}

  /** Runs a command as the login's own user, through its login shell. */
  run(command: string, opts: RunOpts = {}): Promise<RunResult> {
    const out = new Tail(opts.maxBytes ?? MAX_BYTES);
    const err = new Tail(16 * 1024);
    return new Promise((resolve, reject) => {
      let done = false;
      const finish = (f: () => void) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        opts.signal?.removeEventListener('abort', stop);
        f();
      };
      const timer = setTimeout(
        () => finish(() => reject(new SshError('timeout', 'The command ran too long'))),
        opts.timeoutMs ?? DEFAULT_TIMEOUT,
      );
      let channel: { close(): void } | null = null;
      const stop = () => {
        channel?.close();
        finish(() => reject(opts.signal?.reason ?? new SshError('closed', 'Stopped')));
      };
      if (opts.signal?.aborted) return stop();
      opts.signal?.addEventListener('abort', stop, { once: true });
      this.client.exec(command, (e, stream) => {
        if (e) return finish(() => reject(new SshError('closed', e.message)));
        channel = stream;
        stream.on('data', (b: Buffer) => out.push(b));
        stream.stderr.on('data', (b: Buffer) => err.push(b));
        stream.on('close', (code: number | null) =>
          finish(() =>
            resolve({
              code: code ?? null,
              stdout: out.value,
              stderr: err.value.toString('utf8'),
              cut: out.cut,
            }),
          ),
        );
        if (opts.stdin !== undefined) stream.end(opts.stdin);
        else stream.end();
      });
    });
  }

  /**
   * How this login runs a command as root: root itself, sudo without a password, or sudo with the
   * login's password written first to its input. Null when it cannot.
   */
  async rootWay(): Promise<'root' | 'sudo' | 'sudoPassword' | null> {
    if (this.login.username === 'root') return 'root';
    const plain = await this.run('sudo -n true', { timeoutMs: 20_000 });
    if (plain.code === 0) return 'sudo';
    if (!this.login.password) return null;
    const asked = await this.run("sudo -S -p '' true", {
      stdin: `${this.login.password}\n`,
      timeoutMs: 20_000,
    });
    return asked.code === 0 ? 'sudoPassword' : null;
  }

  /**
   * Runs a bash script as root. `stdin` follows the sudo password, when one is needed, on the
   * script's input. Neither goes into the command line, which `ps` and sudo's log show.
   */
  async runAsRoot(script: string, opts: RunOpts = {}): Promise<RunResult> {
    const way = await this.rootWay();
    if (!way) throw new SshError('sudo', 'This login cannot run commands as root');
    const bash = `bash -c ${shellWord(script)}`;
    if (way === 'root') return this.run(bash, opts);
    if (way === 'sudo') return this.run(`sudo -n ${bash}`, opts);
    // -k: sudo asks even when it holds the login from a moment ago, so the password is always the
    // line it reads; otherwise that line would reach the script, as its first line of input.
    return this.run(`sudo -k -S -p '' ${bash}`, {
      ...opts,
      stdin: `${this.login.password}\n${opts.stdin ?? ''}`,
    });
  }

  close() {
    this.client.end();
  }
}

/**
 * Connects and signs in. With `hostKey`, a server showing another key is refused before the login
 * is sent; without it (the first time), the key it showed is in the session for the person to
 * confirm.
 */
export function connect(
  login: SshLogin,
  opts: { hostKey?: string; timeoutMs?: number } = {},
): Promise<SshSession> {
  const client = new Client();
  let seen: string | undefined;
  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (e: SshError) => {
      if (settled) return;
      settled = true;
      client.end();
      reject(e);
    };
    client.on('ready', () => {
      if (settled) return;
      settled = true;
      resolve(new SshSession(client, seen ?? '', login));
    });
    client.on('error', (e: Error & { level?: string; code?: string }) => {
      if (seen && opts.hostKey && seen !== opts.hostKey) {
        return fail(new SshError('hostKey', 'The server showed another host key', seen));
      }
      if (e.level === 'client-authentication') return fail(new SshError('auth', 'The login was refused'));
      if (e.level === 'client-timeout')
        return fail(new SshError('timeout', 'The server did not answer in time'));
      fail(new SshError('unreachable', e.message));
    });
    client.on('close', () => fail(new SshError('closed', 'The connection closed')));
    try {
      client.connect({
        host: login.host,
        port: login.port,
        username: login.username,
        ...(login.privateKey
          ? { privateKey: login.privateKey, ...(login.passphrase ? { passphrase: login.passphrase } : {}) }
          : { password: login.password }),
        readyTimeout: opts.timeoutMs ?? 20_000,
        keepaliveInterval: 15_000,
        // Only what was asked for: no keyboard-interactive prompt and no agent of this computer.
        tryKeyboard: false,
        hostVerifier: (key: Buffer) => {
          seen = fingerprintOf(key);
          return !opts.hostKey || seen === opts.hostKey;
        },
      });
    } catch (e) {
      fail(new SshError('key', e instanceof Error ? e.message : String(e)));
    }
  });
}
