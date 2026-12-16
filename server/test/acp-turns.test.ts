import type { Approval, Message, Thread } from '@leafbot/shared';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, describe, expect, it } from 'vitest';
import { AcpEngine } from '../src/engine/acp';
import { fakeAgent } from './fixtures/fake-acp-agent';
import { testServer, waitFor, type TestServer } from './helpers';

/** A server whose bots run on the given in-process agent through the real coding-agent engine. */
const serverWith = (app: ReturnType<typeof fakeAgent>['app'], onUserComputer = true) =>
  testServer(
    { onUserComputer },
    {
      engine: new AcpEngine({
        version: 't',
        start: () => ({ target: app, exited: new Promise<never>(() => {}), close: () => {} }),
      }),
    },
  );

describe('kodlama ajanının turları', () => {
  let t: TestServer;
  afterEach(() => t.dispose());

  const main = async (botId: string) => (await t.api<Thread>('GET', `/api/bots/${botId}/main-thread`)).body;
  const pending = async () => (await t.api<Approval[]>('GET', '/api/approvals?status=pending')).body;

  it('tam izinli botta bile komutu kartla, "hep izin ver" olmadan sorar; okumayı sormaz', async () => {
    const { app, seen } = fakeAgent({
      onPrompt: async (say, { ask }) => {
        await ask({
          toolCallId: 'r',
          kind: 'read',
          title: 'Read notes.md',
          locations: [{ path: '/tmp/notes.md' }],
        });
        await ask({ toolCallId: 'c', kind: 'execute', title: 'ls', rawInput: { command: 'ls' } });
        await say({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Bitti' } });
        return 'end_turn';
      },
    });
    t = await serverWith(app);
    const bot = await t.bot({ engine: 'acp', model: 'gemini', permissionMode: 'auto' });
    const thread = await main(bot.id);
    await t.send(thread.id, 'klasörü listele');
    const card = await waitFor(async () => (await pending())[0]);
    expect(card.toolName).toBe('Bash');
    const asked = (await t.messages(thread.id)).find((m: Message) => m.role === 'approval')!;
    expect(asked.props.noAlways).toBe(true);
    // The read went through without a card, before the command was asked about.
    expect(seen.answers[0]).toEqual({ outcome: 'selected', optionId: 'once' });
    await t.api('POST', `/api/approvals/${card.id}`, { decision: 'allow' });
    await t.services.turns.idle();
    expect(seen.answers).toEqual([
      { outcome: 'selected', optionId: 'once' },
      { outcome: 'selected', optionId: 'once' },
    ]);
    expect((await t.messages(thread.id)).at(-1)!.text).toBe('Bitti');
  });

  it('oturum yükleyemeyen ajanla art arda iki mesaj da cevaplanır', async () => {
    let n = 0;
    const { app, seen } = fakeAgent({
      onPrompt: async (say) => {
        await say({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `cevap ${++n}` } });
        return 'end_turn';
      },
    });
    t = await serverWith(app);
    const bot = await t.bot({ engine: 'acp', model: 'gemini', permissionMode: 'ask' });
    const thread = await main(bot.id);
    await t.send(thread.id, 'birinci');
    await t.services.turns.idle();
    await t.send(thread.id, 'ikinci');
    await t.services.turns.idle();
    const replies = (await t.messages(thread.id))
      .filter((m: Message) => m.role === 'assistant')
      .map((m) => m.text);
    expect(replies).toEqual(['cevap 1', 'cevap 2']);
    // The second session was told what came before.
    expect(seen.prompts[1]).toContain('birinci');
  });

  it('ajanın uygulama aracı için sorduğu soru kart açmaz; araç kendi kuralıyla çalışır', async () => {
    const { app, seen } = fakeAgent({
      http: true,
      onPrompt: async (say, { ask, mcpUrl }) => {
        await ask({ toolCallId: 'm', kind: 'other', title: 'memory_write (leafbot MCP Server)' });
        const mcp = new Client({ name: 'fake', version: '1' });
        await mcp.connect(new StreamableHTTPClientTransport(new URL(mcpUrl!)));
        seen.toolResults.push(
          await mcp.callTool({ name: 'memory_write', arguments: { content: 'Kahveyi şekersiz içer' } }),
        );
        await mcp.close();
        await say({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Not aldım' } });
        return 'end_turn';
      },
    });
    t = await serverWith(app);
    const bot = await t.bot({ engine: 'acp', model: 'gemini', permissionMode: 'ask' });
    const thread = await main(bot.id);
    await t.send(thread.id, 'bunu hatırla');
    await t.services.turns.idle();
    expect(await pending()).toEqual([]);
    expect(seen.answers).toEqual([{ outcome: 'selected', optionId: 'once' }]);
    expect(seen.toolResults[0]).not.toMatchObject({ isError: true });
    expect((await t.messages(thread.id)).at(-1)!.text).toBe('Not aldım');
  });

  it('salt okunur botu çalıştırmaz, nedenini söyler', async () => {
    const { app, seen } = fakeAgent({});
    t = await serverWith(app);
    const bot = await t.bot({ engine: 'acp', model: 'gemini', permissionMode: 'readonly' });
    const thread = await main(bot.id);
    await t.send(thread.id, 'merhaba');
    await t.services.turns.idle();
    expect(seen.prompts).toEqual([]);
    expect((await t.messages(thread.id)).at(-1)!.text).toContain('yalnızca okumaya');
  });

  it('paylaşılan kişinin turunda ajanın sorduğu adım o kişinin konuşmasında kart olur; kişi cevaplar', async () => {
    const { app, seen } = fakeAgent({
      onPrompt: async (say, { ask }) => {
        await ask({ toolCallId: 'c', kind: 'execute', title: 'ls', rawInput: { command: 'ls' } });
        await say({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Bitti' } });
        return 'end_turn';
      },
    });
    t = await serverWith(app);
    const bot = await t.bot({ engine: 'acp', model: 'gemini', permissionMode: 'auto' });
    await t.api('PUT', `/api/bots/${bot.id}/access`, { everyone: 'chat', people: {} });
    const ayse = await t.person('ayse');
    const thread = (await ayse.api<Thread>('GET', `/api/bots/${bot.id}/main-thread`)).body;
    const sent = await ayse.api('POST', `/api/threads/${thread.id}/messages`, {
      clientId: 'c-ayse-card',
      text: 'listele',
    });
    expect(sent.status).toBeLessThan(300);
    const card = await waitFor(
      async () => (await ayse.api<Approval[]>('GET', '/api/approvals?status=pending')).body[0],
    );
    expect(card.toolName).toBe('Bash');
    // The card sits in the asker's own conversation and offers no "always allow".
    expect(card.threadId).toBe(thread.id);
    const asked = (await ayse.api<Message[]>('GET', `/api/threads/${thread.id}/messages`)).body.find(
      (m) => m.role === 'approval',
    )!;
    expect(asked.props.noAlways).toBe(true);
    // Her own card to answer; the owner's list does not hold it.
    expect(await pending()).toEqual([]);
    await ayse.api('POST', `/api/approvals/${card.id}`, { decision: 'allow' });
    await t.services.turns.idle();
    expect(seen.answers).toEqual([{ outcome: 'selected', optionId: 'once' }]);
  });

  // On a server for others Codex starts only inside the OS sandbox, held to the bot's folders: its
  // commands go by the bot's level and rules like any sandboxed command, not a card each time.
  describe('sahibin bilgisayarı olmayan sunucuda', () => {
    const codexRuns = (command: string) =>
      fakeAgent({
        onPrompt: async (say, { ask }) => {
          await ask({ toolCallId: 'c', kind: 'execute', title: command, rawInput: { command } });
          await say({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Bitti' } });
          return 'end_turn';
        },
      });

    it('tam izinli botun komutu kart açmadan çalışır', async () => {
      const { app, seen } = codexRuns("/usr/bin/bash -lc 'pwd; ls -la'");
      t = await serverWith(app, false);
      const bot = await t.bot({ engine: 'acp', model: 'codex', permissionMode: 'auto' });
      await t.send((await main(bot.id)).id, 'klasörü listele');
      await t.services.turns.idle();
      expect(await pending()).toEqual([]);
      expect(seen.answers).toEqual([{ outcome: 'selected', optionId: 'once' }]);
    });

    it('"hep sor" kuralı sarmalanmış komutu da tutar', async () => {
      const { app, seen } = codexRuns("/usr/bin/bash -lc 'git push origin main'");
      t = await serverWith(app, false);
      await t.api('POST', '/api/rules', { list: 'ask', pattern: 'Bash(git push*)' });
      const bot = await t.bot({ engine: 'acp', model: 'codex', permissionMode: 'auto' });
      await t.send((await main(bot.id)).id, 'gönder');
      const card = await waitFor(async () => (await pending())[0]);
      expect(card.input.command).toBe('git push origin main');
      await t.api('POST', `/api/approvals/${card.id}`, { decision: 'deny' });
      await t.services.turns.idle();
      expect(seen.answers).toEqual([{ outcome: 'selected', optionId: 'no' }]);
    });

    it('çift tırnaklı, değişkenli sarmalda da "hep sor" ve engelleme kuralı tutar', async () => {
      const { app, seen } = codexRuns('/usr/bin/bash -lc "git push origin $BRANCH"');
      t = await serverWith(app, false);
      await t.api('POST', '/api/rules', { list: 'ask', pattern: 'Bash(git push*)' });
      const bot = await t.bot({ engine: 'acp', model: 'codex', permissionMode: 'auto' });
      await t.send((await main(bot.id)).id, 'gönder');
      const card = await waitFor(async () => (await pending())[0]);
      await t.api('POST', `/api/approvals/${card.id}`, { decision: 'deny' });
      await t.services.turns.idle();
      expect(seen.answers).toEqual([{ outcome: 'selected', optionId: 'no' }]);
      await t.dispose();

      const blocked = codexRuns('/usr/bin/bash -lc "cd repo && git push origin $BRANCH"');
      t = await serverWith(blocked.app, false);
      await t.api('POST', '/api/rules', { list: 'block', pattern: 'Bash(git push*)' });
      const other = await t.bot({ engine: 'acp', model: 'codex', permissionMode: 'auto' });
      await t.send((await main(other.id)).id, 'gönder');
      await t.services.turns.idle();
      expect(await pending()).toEqual([]);
      expect(blocked.seen.answers).toEqual([{ outcome: 'selected', optionId: 'no' }]);
    });

    it('sarmalanmış yıkıcı komutu hiçbir seviyede çalıştırmaz', async () => {
      const { app, seen } = codexRuns("/usr/bin/bash -lc 'rm -rf ~'");
      t = await serverWith(app, false);
      const bot = await t.bot({ engine: 'acp', model: 'codex', permissionMode: 'auto' });
      await t.send((await main(bot.id)).id, 'temizle');
      await t.services.turns.idle();
      expect(await pending()).toEqual([]);
      expect(seen.answers).toEqual([{ outcome: 'selected', optionId: 'no' }]);
    });
  });
});
