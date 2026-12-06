import type { AcpAgentModels, AcpAgentState, Bot, Message, Routine, Thread } from '@leafbot/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { fakeAgent } from './fixtures/fake-acp-agent';
import { testServer, type TestServer } from './helpers';

describe('kodlama ajanıyla çalışan botlar', () => {
  let t: TestServer;
  afterEach(() => t.dispose());

  const main = async (botId: string) => (await t.api<Thread>('GET', `/api/bots/${botId}/main-thread`)).body;

  it('sunucu sahibin bilgisayarında değilse yalnızca sandbox’ta çalışan ajanlar listelenir', async () => {
    t = await testServer({ onUserComputer: false });
    const agents = (await t.api<AcpAgentState[]>('GET', '/api/acp-agents')).body;
    expect(agents.map((a) => a.id)).toEqual(['antigravity', 'codex']);
    const r = await t.api('POST', '/api/bots', { name: 'Gemini', engine: 'acp', model: 'gemini' });
    expect(r.status).toBe(400);
  });

  it('yalnızca sahip, yalnızca bilinen bir ajana geçirir', async () => {
    t = await testServer({ onUserComputer: true });
    const agents = (await t.api<AcpAgentState[]>('GET', '/api/acp-agents')).body;
    expect(agents.map((a) => a.id)).toEqual([
      'gemini',
      'antigravity',
      'codex',
      'opencode',
      'kimi',
      'pi',
      'codezal',
    ]);
    expect((await t.api('POST', '/api/bots', { name: 'X', engine: 'acp', model: 'nope' })).status).toBe(400);
    const bot = await t.bot({ engine: 'acp', model: 'gemini' });
    expect(bot.engine).toBe('acp');

    const member = await t.person('ayse');
    const other = await t.bot();
    await t.api('PUT', `/api/bots/${other.id}/access`, { everyone: 'edit', people: {} });
    expect(
      (await member.api('PATCH', `/api/bots/${other.id}`, { engine: 'acp', model: 'gemini' })).status,
    ).toBe(403);
    expect(
      (await member.api('POST', '/api/bots', { name: 'Y', engine: 'acp', model: 'gemini' })).status,
    ).toBe(403);
    // The access list is the owner's alone.
    expect((await member.api('GET', '/api/acp-agents')).status).toBe(403);
  });

  it('sahibin mesajını ve rutini yürütür; paylaşılan kişinin mesajını da', async () => {
    t = await testServer({ onUserComputer: true });
    const bot = await t.bot({ engine: 'acp', model: 'gemini', permissionMode: 'auto' });
    const thread = await main(bot.id);
    await t.send(thread.id, 'merhaba');
    await t.services.turns.idle();
    expect(t.engine.requests).toHaveLength(1);
    expect(t.engine.requests[0]!.model).toBe('gemini');
    expect(t.engine.requests[0]!.agentModel).toBeUndefined();

    // Sharing and approvals decide who may use the bot, as for any engine: a routine's run reaches
    // the agent too.
    const routine = (
      await t.api<Routine>('POST', '/api/routines', {
        botId: bot.id,
        name: 'Gece',
        prompt: 'raporla',
        schedule: { type: 'weekly', days: [0], time: '18:00' },
      })
    ).body;
    await t.api('POST', `/api/routines/${routine.id}/run`);
    await t.services.turns.idle();
    expect(t.engine.requests).toHaveLength(2);
    expect(t.engine.requests[1]!.model).toBe('gemini');

    const ayse = await t.person('ayse');
    await t.api('PUT', `/api/bots/${bot.id}/access`, { everyone: 'chat', people: {} });
    const ayseThread = (await ayse.api<Thread>('GET', `/api/bots/${bot.id}/main-thread`)).body;
    await ayse.api('POST', `/api/threads/${ayseThread.id}/messages`, { clientId: 'c-ayse-1', text: 'selam' });
    await t.services.turns.idle();
    expect(t.engine.requests).toHaveLength(3);
    expect(t.engine.requests[2]!.prompt).toContain('selam');
  });

  it('yalnızca raporlayan rutinin turu da ajana gitmez', async () => {
    t = await testServer({ onUserComputer: true });
    const bot = await t.bot({ engine: 'acp', model: 'gemini', permissionMode: 'auto' });
    const thread = await main(bot.id);
    const routine = (
      await t.api<Routine>('POST', '/api/routines', {
        botId: bot.id,
        name: 'Bak',
        prompt: 'raporla',
        reportOnly: true,
        schedule: { type: 'weekly', days: [0], time: '18:00' },
      })
    ).body;
    await t.api('POST', `/api/routines/${routine.id}/run`);
    await t.services.turns.idle();
    expect(t.engine.requests).toHaveLength(0);
    const texts = (await t.api<Message[]>('GET', `/api/threads/${thread.id}/messages`)).body.map(
      (m) => m.text,
    );
    expect(texts.join('\n')).toContain('yalnızca okumaya');
  });

  it('salt okunur ajan botu paylaşılan kişiye de yürütülmez', async () => {
    t = await testServer({ onUserComputer: true });
    const bot = await t.bot({ engine: 'acp', model: 'gemini', permissionMode: 'readonly' });
    await t.api('PUT', `/api/bots/${bot.id}/access`, { everyone: 'chat', people: {} });
    const ayse = await t.person('ayse');
    const ayseThread = (await ayse.api<Thread>('GET', `/api/bots/${bot.id}/main-thread`)).body;
    await ayse.api('POST', `/api/threads/${ayseThread.id}/messages`, { clientId: 'c-ayse-2', text: 'selam' });
    await t.services.turns.idle();
    expect(t.engine.requests).toHaveLength(0);
    expect(
      (await ayse.api<Message[]>('GET', `/api/threads/${ayseThread.id}/messages`)).body.at(-1)!.text,
    ).toContain('yalnızca okumaya');
  });

  it('yöneticinin aracıyla bir bot ajana geçirilemez', async () => {
    t = await testServer({ onUserComputer: true });
    const manager = await t.bot({ isManager: true, permissionMode: 'auto' });
    const worker = await t.bot();
    const thread = await main(manager.id);
    await t.send(thread.id, `[araç:bot_update {"bot":"${worker.id}","engine":"acp","model":"gemini"}]`);
    await t.services.turns.idle();
    expect((await t.api<Bot>('GET', `/api/bots/${worker.id}`)).body.engine).toBe('claude');
  });

  it('başka bir ajana geçen botun oturumu bırakılır; aynı ajanda kalan oturumunu korur', async () => {
    t = await testServer({ onUserComputer: true });
    const bot = await t.bot({ engine: 'acp', model: 'gemini' });
    const thread = await main(bot.id);
    await t.services.threads.setSession(thread.id, 'oturum-1');
    await t.api('PATCH', `/api/bots/${bot.id}`, { effort: 'high' });
    expect((await t.services.threads.row(thread.id)).engineSessionId).toBe('oturum-1');
    await t.api('PATCH', `/api/bots/${bot.id}`, { engine: 'acp', model: 'gemini' });
    expect((await t.services.threads.row(thread.id)).engineSessionId).toBe('oturum-1');
    // Codex cannot resume Gemini's session: the next turn starts anew with the recent exchange.
    await t.api('PATCH', `/api/bots/${bot.id}`, { model: 'codex' });
    expect((await t.services.threads.row(thread.id)).engineSessionId).toBeNull();
  });

  it('ajanın modeli oturumu bırakmadan değişir; başka ajana geçen bot onu unutur', async () => {
    t = await testServer({ onUserComputer: true });
    const bot = await t.bot({ engine: 'acp', model: 'gemini', agentModel: 'gemini-pro' });
    expect(bot.agentModel).toBe('gemini-pro');
    const thread = await main(bot.id);
    await t.services.threads.setSession(thread.id, 'oturum-1');
    await t.api('PATCH', `/api/bots/${bot.id}`, { agentModel: 'gemini-flash' });
    expect((await t.services.threads.row(thread.id)).engineSessionId).toBe('oturum-1');
    // The settings form does not send it: leaving it out keeps it.
    const kept = (await t.api<Bot>('PATCH', `/api/bots/${bot.id}`, { effort: 'high' })).body;
    expect(kept.agentModel).toBe('gemini-flash');
    const moved = (await t.api<Bot>('PATCH', `/api/bots/${bot.id}`, { model: 'codex' })).body;
    expect(moved.agentModel).toBe('');
    const picked = (
      await t.api<Bot>('PATCH', `/api/bots/${bot.id}`, { model: 'opencode', agentModel: 'deepseek/v4' })
    ).body;
    expect(picked.agentModel).toBe('deepseek/v4');
    const claude = (await t.api<Bot>('PATCH', `/api/bots/${bot.id}`, { engine: 'claude', model: '' })).body;
    expect(claude.agentModel).toBe('');
  });

  it('botun seçtiği ajan modeli tura gider', async () => {
    t = await testServer({ onUserComputer: true });
    const bot = await t.bot({
      engine: 'acp',
      model: 'opencode',
      agentModel: 'deepseek/v4',
      permissionMode: 'auto',
    });
    await t.send((await main(bot.id)).id, 'merhaba');
    await t.services.turns.idle();
    expect(t.engine.requests[0]).toMatchObject({ model: 'opencode', agentModel: 'deepseek/v4' });
  });

  it('ajanın modellerini yalnızca sahip, yalnızca kendi bilgisayarındaki sunucuda listeler', async () => {
    const { app, seen } = fakeAgent({
      configOptions: [
        {
          id: 'model',
          name: 'Model',
          category: 'model',
          type: 'select',
          currentValue: 'a',
          options: [{ value: 'a', name: 'A' }],
        },
      ],
    });
    t = await testServer(
      { onUserComputer: true },
      { acpStart: () => ({ target: app, exited: new Promise<never>(() => {}), close: () => {} }) },
    );
    const listed = await t.api<AcpAgentModels>('GET', '/api/acp-agents/gemini/models');
    expect(listed.status).toBe(200);
    expect(listed.body).toMatchObject({ state: 'ok', current: 'a', models: [{ value: 'a', name: 'A' }] });
    await t.api('GET', '/api/acp-agents/gemini/models');
    expect(seen.news).toBe(1);
    const member = await t.person('ayse');
    expect((await member.api('GET', '/api/acp-agents/gemini/models')).status).toBe(403);
    await t.dispose();

    t = await testServer({ onUserComputer: false });
    expect((await t.api('GET', '/api/acp-agents/gemini/models')).status).toBe(400);
  });
});
