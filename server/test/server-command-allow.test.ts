import type { AddressInfo } from 'node:net';
import { Server, utils } from 'ssh2';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Approval, Message } from '@leafbot/shared';
import { fingerprintOf } from '../src/remote/ssh';
import { CHAT_ALLOW_MS, forgetChatAllowances } from '../src/tools/servers';
import { OWNER_ID } from '../src/users';
import { testServer, waitFor, type TestServer } from './helpers';

const HOST_KEY = utils.generateKeyPairSync('ed25519');
const PASSWORD = 'correct horse battery staple';

/** A root login on loopback that answers every command with what it ran. */
function rootServer(ran: string[]) {
  return new Server({ hostKeys: [HOST_KEY.private] }, (client) => {
    client.on('error', () => {});
    client.on('authentication', (ctx) =>
      ctx.method === 'password' && ctx.password === PASSWORD ? ctx.accept() : ctx.reject(),
    );
    client.on('session', (accept) => {
      accept().on('exec', (acceptExec, _reject, info) => {
        const ch = acceptExec();
        ch.on('data', () => {});
        ch.on('end', () => {
          ran.push(info.command);
          ch.write(`ran ${info.command}\n`);
          ch.exit(0);
          ch.end();
        });
      });
    });
  });
}

describe('allowing a bot’s free commands on a server for one conversation', () => {
  let t: TestServer;
  let ssh: Server;
  const ran: string[] = [];
  let serverName: string;

  beforeEach(async () => {
    ran.length = 0;
    forgetChatAllowances();
    ssh = rootServer(ran);
    await new Promise<void>((r) => ssh.listen(0, '127.0.0.1', r));
    t = await testServer();
    const parsed = utils.parseKey(HOST_KEY.public);
    if (parsed instanceof Error || Array.isArray(parsed)) throw new Error('host key');
    const saved = await t.services.remoteServers.save(OWNER_ID, {
      name: 'Hetzner',
      host: '127.0.0.1',
      port: (ssh.address() as AddressInfo).port,
      username: 'root',
      hostKey: fingerprintOf(parsed.getPublicSSH()),
      secret: { password: PASSWORD },
    });
    serverName = saved.name;
  });
  afterEach(async () => {
    vi.useRealTimers();
    await t.dispose();
    ssh.close();
  });

  const call = (command: string) =>
    `[araç:server_command ${JSON.stringify({ server: serverName, command, why: 'bakmak için' })}]`;
  const pending = async (threadId: string) =>
    (await t.api<Approval[]>('GET', '/api/approvals?status=pending')).body.find(
      (a) => a.threadId === threadId,
    );
  const thread = async (botId: string) =>
    (await t.api<{ id: string }>('GET', `/api/bots/${botId}/main-thread`)).body.id;

  it('runs the next commands unasked, each written in the conversation, and only there', async () => {
    const bot = await t.bot();
    const chat = await thread(bot.id);
    await t.send(chat, call('uptime'));
    const card = await waitFor(() => pending(chat));
    const line = (await t.messages(chat)).find((m: Message) => m.props?.approvalId === card.id);
    expect(line?.props).toMatchObject({ noAlways: true, forChat: true });
    expect(
      (await t.api('POST', `/api/approvals/${card.id}`, { decision: 'allow', forChat: true })).status,
    ).toBe(200);
    await t.services.turns.idle();
    expect(ran.some((c) => c.includes('uptime'))).toBe(true);
    // The bot does not go to full access: "always allow" is another answer.
    expect((await t.services.bots.get(bot.id)).permissionMode).toBe(bot.permissionMode);

    await t.send(chat, call('df -h'));
    await t.services.turns.idle();
    expect(await pending(chat)).toBeUndefined();
    expect(ran.some((c) => c.includes('df -h'))).toBe(true);
    const notes = (await t.messages(chat)).filter((m: Message) => m.role === 'system');
    expect(notes.some((m) => m.text.includes('df -h'))).toBe(true);

    // Another bot, in its own conversation, still asks.
    const other = await t.bot();
    const otherChat = await thread(other.id);
    await t.send(otherChat, call('whoami'));
    expect(await waitFor(() => pending(otherChat))).toBeTruthy();
    expect(ran.some((c) => c.includes('whoami'))).toBe(false);
  });

  it('asks again once the hour is over', async () => {
    const bot = await t.bot();
    const chat = await thread(bot.id);
    await t.send(chat, call('uptime'));
    const card = await waitFor(() => pending(chat));
    await t.api('POST', `/api/approvals/${card.id}`, { decision: 'allow', forChat: true });
    await t.services.turns.idle();
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + CHAT_ALLOW_MS + 1000);
    await t.send(chat, call('df -h'));
    expect(await waitFor(() => pending(chat))).toBeTruthy();
    expect(ran.some((c) => c.includes('df -h'))).toBe(false);
  });

  it('is not kept from a plain yes', async () => {
    const bot = await t.bot();
    const chat = await thread(bot.id);
    await t.send(chat, call('uptime'));
    const card = await waitFor(() => pending(chat));
    await t.api('POST', `/api/approvals/${card.id}`, { decision: 'allow' });
    await t.services.turns.idle();
    await t.send(chat, call('df -h'));
    expect(await waitFor(() => pending(chat))).toBeTruthy();
  });
});
