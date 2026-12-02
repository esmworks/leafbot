import { timingSafeEqual } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { Server, utils, type ServerChannel } from 'ssh2';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { connect, fingerprintOf, keyOpens, newKeyPair, shellWord, SshError } from '../src/remote/ssh';

const HOST_KEY = newKeyPair('host');
const CLIENT = newKeyPair('test');
const PASSWORD = 'correct horse battery staple';

/** A server on loopback: `root` and `deploy` sign in with the password, `keyed` with CLIENT's key. */
function fakeServer(handle: (command: string, user: string, input: string, ch: ServerChannel) => void) {
  const server = new Server({ hostKeys: [HOST_KEY.privateKey] }, (client) => {
    let user = '';
    // A client that hangs up over the host key ends the key exchange; that is the test, not a fault.
    client.on('error', () => {});
    client.on('authentication', (ctx) => {
      user = ctx.username;
      if (ctx.method === 'password' && ctx.password === PASSWORD && user !== 'keyed') return ctx.accept();
      if (ctx.method === 'publickey' && user === 'keyed') {
        const allowed = utils.parseKey(CLIENT.publicKey);
        if (allowed instanceof Error || Array.isArray(allowed)) return ctx.reject();
        const same =
          ctx.key.algo === allowed.type &&
          ctx.key.data.length === allowed.getPublicSSH().length &&
          timingSafeEqual(ctx.key.data, allowed.getPublicSSH());
        if (!same) return ctx.reject();
        if (!ctx.signature) return ctx.accept();
        if (allowed.verify(ctx.blob!, ctx.signature, ctx.hashAlgo) === true) return ctx.accept();
      }
      ctx.reject();
    });
    client.on('session', (accept) => {
      accept().on('exec', (acceptExec, _reject, info) => {
        const ch = acceptExec();
        let input = '';
        ch.on('data', (b: Buffer) => (input += b.toString('utf8')));
        ch.on('end', () => handle(info.command, user, input, ch));
      });
    });
  });
  return server;
}

const finish = (ch: ServerChannel, code: number, out = '') => {
  if (out) ch.write(out);
  ch.exit(code);
  ch.end();
};

describe('SSH to the person’s server', () => {
  let server: Server;
  let port: number;
  const seen: { command: string; user: string; input: string }[] = [];

  beforeEach(async () => {
    seen.length = 0;
    server = fakeServer((command, user, input, ch) => {
      seen.push({ command, user, input });
      if (command === 'echo hi') return finish(ch, 0, 'hi\n');
      // `deploy` may sudo only with its password; `root` needs none.
      if (command === 'sudo -n true') return finish(ch, 1);
      if (command === "sudo -S -p '' true") return finish(ch, input === `${PASSWORD}\n` ? 0 : 1);
      if (command.startsWith("sudo -k -S -p '' bash -c ")) {
        const [password, ...rest] = input.split('\n');
        return finish(ch, password === PASSWORD ? 0 : 1, `as root: ${rest.join('\n')}`);
      }
      if (command.startsWith('bash -c '))
        return finish(ch, 0, `root ran ${command.slice(8)}; input ${input}`);
      if (command === 'yes') {
        for (let i = 0; i < 2000; i++) ch.write(`line ${i}\n`);
        return finish(ch, 0);
      }
      finish(ch, 127);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as AddressInfo).port;
  });
  afterEach(() => server.close());

  const login = (username: string, extra: Record<string, string> = { password: PASSWORD }) => ({
    host: '127.0.0.1',
    port,
    username,
    ...extra,
  });
  const hostFingerprint = () => {
    const parsed = utils.parseKey(HOST_KEY.publicKey);
    if (parsed instanceof Error || Array.isArray(parsed)) throw new Error('key');
    return fingerprintOf(parsed.getPublicSSH());
  };

  it('signs in with a password, names the host key and runs a command', async () => {
    const s = await connect(login('root'));
    expect(s.fingerprint).toBe(hostFingerprint());
    const r = await s.run('echo hi');
    expect(r.code).toBe(0);
    expect(r.stdout.toString()).toBe('hi\n');
    s.close();
  });

  it('signs in with a private key', async () => {
    expect(keyOpens(CLIENT.privateKey)).toBe(true);
    expect(keyOpens('not a key')).toBe(false);
    const s = await connect(login('keyed', { privateKey: CLIENT.privateKey }));
    expect((await s.run('echo hi')).code).toBe(0);
    s.close();
  });

  it('makes key pairs that open every time, also when the public key starts with a zero byte', () => {
    // About one key in 256 starts with a zero byte: 3000 tries meet one but in about 1e-5 runs.
    for (let i = 0; i < 3000; i++) {
      const pair = newKeyPair(`k${i}`);
      const priv = utils.parseKey(pair.privateKey);
      const pub = utils.parseKey(pair.publicKey);
      if (priv instanceof Error || Array.isArray(priv) || pub instanceof Error || Array.isArray(pub)) {
        throw new Error(`key ${i} did not parse:\n${pair.privateKey}`);
      }
      expect(priv.isPrivateKey()).toBe(true);
      expect(priv.getPublicSSH().equals(pub.getPublicSSH())).toBe(true);
      expect(pub.comment).toBe(`k${i}`);
      const data = Buffer.from(`sign ${i}`);
      expect(pub.verify(data, priv.sign(data))).toBe(true);
    }
  });

  it('refuses a server whose host key is not the one confirmed, before signing in', async () => {
    const err = await connect(login('root'), { hostKey: 'SHA256:somethingElse' }).catch((e) => e);
    expect(err).toBeInstanceOf(SshError);
    expect(err.reason).toBe('hostKey');
    expect(err.fingerprint).toBe(hostFingerprint());
    expect(seen).toHaveLength(0);
  });

  it('says a wrong password is a refused login', async () => {
    const err = await connect(login('root', { password: 'wrong' })).catch((e) => e);
    expect(err).toBeInstanceOf(SshError);
    expect(err.reason).toBe('auth');
  });

  it('runs as root through sudo with the password on the input, never on the command line', async () => {
    const s = await connect(login('deploy'), { hostKey: hostFingerprint() });
    expect(await s.rootWay()).toBe('sudoPassword');
    const r = await s.runAsRoot('cat', { stdin: 'LEAFBOT_INSTALL_CODE=ABCDE\n' });
    expect(r.code).toBe(0);
    expect(r.stdout.toString()).toContain('LEAFBOT_INSTALL_CODE=ABCDE');
    const last = seen.at(-1)!;
    // -k: sudo always reads the password, even with a login held from rootWay's check.
    expect(last.command).toBe(`sudo -k -S -p '' bash -c ${shellWord('cat')}`);
    expect(last.command).not.toContain(PASSWORD);
    expect(last.input.startsWith(`${PASSWORD}\n`)).toBe(true);
    s.close();
  });

  it('runs as root directly when signed in as root', async () => {
    const s = await connect(login('root'));
    const r = await s.runAsRoot("echo 'a b'", { stdin: 'x' });
    expect(r.stdout.toString()).toBe(`root ran ${shellWord("echo 'a b'")}; input x`);
    s.close();
  });

  it('keeps the end of a long output', async () => {
    const s = await connect(login('root'));
    const r = await s.run('yes', { maxBytes: 100 });
    expect(r.cut).toBe(true);
    expect(r.stdout.length).toBeLessThanOrEqual(100);
    expect(r.stdout.toString().endsWith('line 1999\n')).toBe(true);
    s.close();
  });
});
