import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { schema } from '../src/db';
import { translator } from '../src/i18n';
import {
  grantedDir,
  jobLookScript,
  loginContext,
  parseJobLook,
  serverText,
  startJobScript,
  wholeChars,
} from '../src/tools/servers';
import { OWNER_ID } from '../src/users';
import { testServer, waitFor, type TestServer } from './helpers';

const PASSWORD = 'hunter2-but-longer';

describe('servers the person gave the desktop app', () => {
  let t: TestServer;
  beforeEach(async () => {
    t = await testServer();
  });
  afterEach(() => t.dispose());

  const save = (userId = OWNER_ID, host = '203.0.113.7') =>
    t.services.remoteServers.save(userId, {
      name: 'Hetzner',
      host,
      port: 22,
      username: 'root',
      hostKey: 'SHA256:abc',
      secret: { password: PASSWORD },
    });

  it('keeps the login sealed and never lists it', async () => {
    const server = await save();
    expect(JSON.stringify(server)).not.toContain(PASSWORD);
    expect(JSON.stringify(await t.services.remoteServers.list(OWNER_ID))).not.toContain(PASSWORD);
    const [row] = await t.db.db
      .select()
      .from(schema.remoteServers)
      .where(eq(schema.remoteServers.id, server.id));
    expect(row!.secret).not.toContain(PASSWORD);
    const { login } = await t.services.remoteServers.login(OWNER_ID, server.id);
    expect(login).toMatchObject({ host: '203.0.113.7', port: 22, username: 'root', password: PASSWORD });
  });

  it('does not open a login moved to another address', async () => {
    const server = await save();
    await t.db.db
      .update(schema.remoteServers)
      .set({ host: '198.51.100.1' })
      .where(eq(schema.remoteServers.id, server.id));
    await expect(t.services.remoteServers.login(OWNER_ID, server.id)).rejects.toThrow();
  });

  it('keeps each person’s servers their own', async () => {
    const server = await save();
    const other = await t.person('ayse', 'admin');
    expect(await t.services.remoteServers.list(other.id)).toEqual([]);
    await expect(t.services.remoteServers.login(other.id, server.id)).rejects.toThrow();
    expect(await t.services.remoteServers.find(other.id, 'Hetzner')).toBeNull();
  });

  it('replaces the login of an address given again, keeping what is known of the install', async () => {
    const first = await save();
    await t.services.remoteServers.installed(OWNER_ID, first.id, { dir: '/opt/leafbot', runtime: 'docker' });
    const again = await save();
    expect(again.id).toBe(first.id);
    expect(again.installDir).toBe('/opt/leafbot');
    expect(await t.services.remoteServers.list(OWNER_ID)).toHaveLength(1);
  });

  it('switches to the restricted key and forgets the password', async () => {
    const server = await save();
    const after = await t.services.remoteServers.restrict(OWNER_ID, server.id, {
      username: 'leafbot-admin',
      privateKey: 'PRIVATE',
    });
    expect(after).toMatchObject({ restricted: true, username: 'leafbot-admin', auth: 'key' });
    const { login } = await t.services.remoteServers.login(OWNER_ID, server.id);
    expect(login).toEqual({
      host: '203.0.113.7',
      port: 22,
      username: 'leafbot-admin',
      privateKey: 'PRIVATE',
    });
    expect(JSON.stringify(login)).not.toContain(PASSWORD);
  });

  const toolNames = async (server: TestServer) => {
    const bot = await server.bot();
    const thread = (await server.api<{ id: string }>('GET', `/api/bots/${bot.id}/main-thread`)).body;
    await server.send(thread.id, 'merhaba');
    await server.services.turns.idle();
    return (server.engine.requests.at(-1)?.tools ?? []).map((x) => x.name);
  };

  it('gives the server tools to the person on the desktop app\u2019s own server', async () => {
    const names = await toolNames(t);
    expect(names).toContain('server_connect');
    expect(names).toContain('server_install');
  });

  it('gives them to no bot on a server that is not on someone\u2019s computer', async () => {
    const vps = await testServer({ onUserComputer: false });
    try {
      const names = await toolNames(vps);
      expect(names.length).toBeGreaterThan(0);
      expect(names.filter((n) => n.startsWith('server_'))).toEqual([]);
    } finally {
      await vps.dispose();
    }
  });
});

describe('a long job on the person’s server', () => {
  let dir: string;
  let env: NodeJS.ProcessEnv;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'leafbot-job-'));
    // The server is Linux; macOS has no setsid, so a stand-in that only runs the command.
    writeFileSync(join(dir, 'setsid'), '#!/bin/sh\nexec "$@"\n');
    chmodSync(join(dir, 'setsid'), 0o755);
    env = { ...process.env, PATH: `${dir}:${process.env.PATH}` };
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  /** The job's scripts, with its folder moved under the test's own. */
  const here = (script: string) => script.replaceAll('/var/lib/leafbot-desktop/jobs', dir);

  it('runs detached, takes the code from its input only, and reports its output and status', async () => {
    const start = here(
      startJobScript('abc12345', 'echo "code is ${LEAFBOT_INSTALL_CODE:-none}"; echo çğü; exit 3', [
        'install',
        'docker',
        '/opt/leafbot',
      ]),
    );
    expect(start).not.toContain('ABCDE-FGHJK');
    const out = execFileSync('bash', ['-c', start], { input: 'ABCDE-FGHJK\n', env }).toString();
    expect(out.trim()).toBe('started');
    await waitFor(async () => existsSync(join(dir, 'abc12345', 'status')));
    // The code waited in a file the job deleted as it started.
    expect(existsSync(join(dir, 'abc12345', 'code'))).toBe(false);
    expect(readFileSync(join(dir, 'abc12345', 'log'), 'utf8')).toContain('code is ABCDE-FGHJK');

    const first = parseJobLook(execFileSync('bash', ['-c', here(jobLookScript('abc12345', 0))]), 0);
    expect(first.state).toBe('failed');
    expect(first.exitCode).toBe(3);
    expect(first.text).toContain('çğü');
    expect(first.meta).toEqual(['install', 'docker', '/opt/leafbot']);
    const again = parseJobLook(
      execFileSync('bash', ['-c', here(jobLookScript('abc12345', first.next))]),
      first.next,
    );
    expect(again.text).toBe('');
    expect(again.next).toBe(first.next);
  });

  it('says when there is no such job', () => {
    const look = parseJobLook(execFileSync('bash', ['-c', here(jobLookScript('nothere123', 0))]), 0);
    expect(look.state).toBe('missing');
  });

  it('keeps a character the chunk cut for the next look', () => {
    const b = Buffer.from('ağ');
    expect(wholeChars(b.subarray(0, 2)).toString()).toBe('a');
    expect(wholeChars(b).toString()).toBe('ağ');
    expect(wholeChars(Buffer.from('abc')).toString()).toBe('abc');
  });
});

describe('the folder the restricted key is granted for', () => {
  it('is the one grant-access wrote into sudoers, from its last line', () => {
    const out =
      'apt…\n{"user":"leafbot-admin","dir":"/opt/yumakbot","commands":["status"],"sshdLimits":""}\n';
    expect(grantedDir(out)).toBe('/opt/yumakbot');
    expect(grantedDir('no json')).toBeNull();
    expect(grantedDir('{"dir":"/opt/x; rm -rf /"}')).toBeNull();
  });
});

describe('the login card', () => {
  it('tells a user other than root that the install needs sudo', () => {
    for (const locale of ['tr', 'en'] as const) {
      const t = translator(locale);
      const asRoot = loginContext(t, 'SHA256:abc', 'root');
      expect(asRoot).toBe(t('tool.serverLoginContext', { fingerprint: 'SHA256:abc' }));
      const asOther = loginContext(t, 'SHA256:abc', 'deploy');
      expect(asOther.startsWith(asRoot)).toBe(true);
      expect(asOther).toContain('deploy');
      expect(asOther).toContain('sudo');
    }
  });
});

describe('what the bot reads of the server', () => {
  it('keeps the last state of a progress line, drops colours and hides keys', () => {
    const raw =
      'pull 10%\rpull 50%\rpull 100%\n\u001b[32mok\u001b[0m\nkey sk-ant-api03-' + 'x'.repeat(40) + '\n';
    const text = serverText(raw, ['ABCDE-FGHJK']);
    expect(text).toContain('pull 100%');
    expect(text).not.toContain('pull 10%');
    expect(text).toContain('ok');
    expect(text).not.toContain('\u001b');
    expect(text).not.toContain('sk-ant-api03-xxxx');
    expect(serverText('code ABCDE-FGHJK', ['ABCDE-FGHJK'])).toBe('code […]');
  });
});
