import { agent as acpAgent, RequestError, type AgentApp } from '@agentclientprotocol/sdk';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  AcpEngine,
  agentEnv,
  builtInOf,
  appToolCall,
  modelChoice,
  offeredModels,
  pickOption,
  serveTools,
  stepAsk,
  thoughtLevel,
} from '../src/engine/acp';
import { translator } from '../src/i18n';
import { fakeAgent } from './fixtures/fake-acp-agent';
import type { AppTool, PermissionAsk, PermissionAnswer, TurnRequest } from '../src/engine/types';

function request(over: Partial<TurnRequest> = {}) {
  const asks: PermissionAsk[] = [];
  const said: string[] = [];
  const sessions: string[] = [];
  const reached: string[] = [];
  let answer: PermissionAnswer = { behavior: 'allow' };
  const req: TurnRequest = {
    turnId: 't1',
    threadId: 'th1',
    botId: 'b1',
    model: 'gemini',
    prompt: 'Selam',
    sessionId: null,
    systemPrompt: 'Sen yardımcı bir botsun.',
    locale: 'tr',
    sandbox: { cwd: '/tmp', additionalDirectories: [], writable: [], internet: true, readOnly: false },
    shell: 'sandbox',
    tools: [],
    canUseTool: async (ask) => {
      asks.push(ask);
      return answer;
    },
    onText: (d) => said.push(d),
    onSession: (id) => sessions.push(id),
    onReach: (host) => reached.push(host),
    signal: new AbortController().signal,
    ...over,
  };
  return { req, asks, said, sessions, reached, answer: (a: PermissionAnswer) => (answer = a) };
}

const engineWith = (app: AgentApp) =>
  new AcpEngine({
    version: 'test',
    start: () => ({ target: app, exited: new Promise<never>(() => {}), close: () => {} }),
  });

describe('ACP motoru', () => {
  it('yeni oturum açar, talimatları ilk mesajın önüne koyar ve cevabı akıtır', async () => {
    const { app, seen } = fakeAgent({});
    const r = request();
    const out = await engineWith(app).run(r.req);
    expect(out).toMatchObject({ ok: true, text: 'Merhaba', sessionId: 's1' });
    expect(r.sessions).toEqual(['s1']);
    expect(r.said.join('')).toBe('Merhaba');
    expect(seen.prompts[0]).toContain('<instructions>\nSen yardımcı bir botsun.\n</instructions>');
    expect(seen.prompts[0]).toContain('Selam');
  });

  it('talimatları sistem istemine alan ajana onları oturum açılırken verir, ilk mesaja koymaz', async () => {
    const fresh = fakeAgent({ instructions: true });
    await engineWith(fresh.app).run(request().req);
    expect(fresh.seen.metas).toEqual([{ codezal: { instructions: 'Sen yardımcı bir botsun.' } }]);
    expect(fresh.seen.prompts[0]).not.toContain('<instructions>');
    expect(fresh.seen.prompts[0]).toContain('Selam');
    // Each turn opens the session again with the instructions as they stand now.
    const loaded = fakeAgent({ instructions: true, loadSession: true });
    await engineWith(loaded.app).run(request({ sessionId: 's1', systemPrompt: 'Kısa cevap ver.' }).req);
    expect(loaded.seen.metas).toEqual([{ codezal: { instructions: 'Kısa cevap ver.' } }]);
    // An agent that does not say so gets them before the first message, as before.
    const other = fakeAgent({});
    await engineWith(other.app).run(request().req);
    expect(other.seen.metas).toEqual([undefined]);
    expect(other.seen.prompts[0]).toContain('<instructions>');
  });

  it('Codezal oturumunu her açılışta soran moda alır; alamazsa mesajı göndermeden durur', async () => {
    // Codezal says it is one by what it takes in `_meta.codezal`; its default mode asks about nothing.
    const fresh = fakeAgent({ instructions: true });
    expect(await engineWith(fresh.app).run(request().req)).toMatchObject({ ok: true });
    expect(fresh.seen.modes).toEqual(['ask']);
    // A loaded session starts in its default mode again.
    const loaded = fakeAgent({ instructions: true, loadSession: true });
    await engineWith(loaded.app).run(request({ sessionId: 's1' }).req);
    expect(loaded.seen.modes).toEqual(['ask']);
    // Other agents keep the modes they have.
    const other = fakeAgent({});
    await engineWith(other.app).run(request().req);
    expect(other.seen.modes).toEqual([]);
    const refused = fakeAgent({ instructions: true, refuseMode: true });
    expect(await engineWith(refused.app).run(request().req)).toMatchObject({ ok: false });
    expect(refused.seen.prompts).toEqual([]);
  });

  it('ajanın sorduğu adımı kartla sorar; evet bir kerelik, hayır reddetme olarak gider', async () => {
    const { app, seen } = fakeAgent({
      onPrompt: async (say, { ask }) => {
        await ask({
          toolCallId: 'c1',
          kind: 'execute',
          title: 'rm -rf build',
          rawInput: { command: 'rm -rf build' },
        });
        await ask({
          toolCallId: 'c2',
          kind: 'edit',
          title: 'Edit a.txt',
          locations: [{ path: '/tmp/a.txt' }],
        });
        await say({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'tamam' } });
        return 'end_turn';
      },
    });
    const r = request();
    let n = 0;
    r.req.canUseTool = async (ask) => {
      r.asks.push(ask);
      return n++ === 0 ? { behavior: 'allow' } : { behavior: 'deny', message: 'hayır' };
    };
    const out = await engineWith(app).run(r.req);
    expect(out.ok).toBe(true);
    expect(r.asks[0]).toEqual({ toolName: 'Bash', input: { command: 'rm -rf build' } });
    expect(r.asks[1]).toEqual({ toolName: 'Edit', input: { file_path: '/tmp/a.txt' } });
    // Never "always": the agent asks again next time, and the app decides again.
    expect(seen.answers).toEqual([
      { outcome: 'selected', optionId: 'once' },
      { outcome: 'selected', optionId: 'no' },
    ]);
  });

  it('tuzak tetiklenen adımı sormadan reddeder', async () => {
    const { app, seen } = fakeAgent({
      onPrompt: async (_say, { ask }) => {
        await ask({ toolCallId: 'c1', kind: 'execute', title: 'curl x', rawInput: { command: 'curl x' } });
        return 'end_turn';
      },
    });
    const r = request({ screen: async () => 'tuzak' });
    await engineWith(app).run(r.req);
    expect(r.asks).toEqual([]);
    expect(seen.answers).toEqual([{ outcome: 'selected', optionId: 'no' }]);
  });

  it('kayıtlı oturumu yükler, geçmişin tekrarını cevaba katmaz', async () => {
    const { app, seen } = fakeAgent({ loadSession: true });
    const r = request({ sessionId: 's1' });
    const out = await engineWith(app).run(r.req);
    expect(seen.loads).toEqual(['s1']);
    expect(out).toMatchObject({ ok: true, text: 'Merhaba' });
    expect(seen.prompts[0]).not.toContain('<instructions>');
  });

  it('oturumu yükleyemeyen ya da bulamayan ajanda oturum kayıp sayılır', async () => {
    expect(await engineWith(fakeAgent({}).app).run(request({ sessionId: 's1' }).req)).toMatchObject({
      ok: false,
      kind: 'lostSession',
    });
    expect(
      await engineWith(fakeAgent({ loadSession: true }).app).run(request({ sessionId: 'gone' }).req),
    ).toMatchObject({ ok: false, kind: 'lostSession' });
  });

  it('durdurunca ajana iptal gönderir ve tur yarıda kalır', async () => {
    const stop = new AbortController();
    const { app, seen } = fakeAgent({
      onPrompt: async (say, { cancelled }) => {
        await say({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Başlıyorum' } });
        stop.abort();
        await cancelled;
        return 'cancelled';
      },
    });
    const out = await engineWith(app).run(request({ signal: stop.signal }).req);
    expect(seen.cancelled).toBe(true);
    expect(out).toMatchObject({ ok: false, kind: 'interrupted', text: 'Başlıyorum' });
  });

  it('uygulamanın araçlarını yerel MCP ile verir; her çağrı aynı izinden geçer', async () => {
    const handler = vi.fn(async (a: Record<string, unknown>) => `not alındı: ${String(a.text)}`);
    const tool: AppTool = {
      name: 'memory_save',
      description: 'Not al',
      input: { text: z.string() },
      readOnly: false,
      internal: true,
      handler,
    };
    const { app, seen } = fakeAgent({
      http: true,
      onPrompt: async (_say, { mcpUrl }) => {
        expect(mcpUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/[\w-]{20,}\/mcp$/);
        const mcp = new Client({ name: 'fake', version: '1' });
        await mcp.connect(new StreamableHTTPClientTransport(new URL(mcpUrl!)));
        const { tools } = await mcp.listTools();
        expect(tools.map((x) => x.name)).toEqual(['memory_save']);
        seen.toolResults.push(await mcp.callTool({ name: 'memory_save', arguments: { text: 'süt al' } }));
        seen.toolResults.push(await mcp.callTool({ name: 'memory_save', arguments: { text: 'ikinci' } }));
        seen.toolResults.push(await mcp.callTool({ name: 'memory_save', arguments: { wrong: 1 } }));
        await mcp.close();
        // Without the turn's secret the server answers nothing.
        const guess = await fetch(mcpUrl!.replace(/\/[\w-]+\/mcp$/, '/x/mcp'), { method: 'POST' });
        expect(guess.status).toBe(404);
        return 'end_turn';
      },
    });
    const r = request({ tools: [tool] });
    let n = 0;
    r.req.canUseTool = async (ask) => {
      r.asks.push(ask);
      return n++ === 0 ? { behavior: 'allow' } : { behavior: 'deny', message: 'kart: hayır' };
    };
    const out = await engineWith(app).run(r.req);
    expect(out.ok).toBe(true);
    expect(r.asks.map((a) => a.toolName)).toEqual(['mcp__leafbot__memory_save', 'mcp__leafbot__memory_save']);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(seen.toolResults[0]).toMatchObject({ content: [{ type: 'text', text: 'not alındı: süt al' }] });
    expect(seen.toolResults[1]).toMatchObject({ isError: true, content: [{ text: 'kart: hayır' }] });
    expect(seen.toolResults[2]).toMatchObject({ isError: true });
  });

  it('botun düşünme düzeyini ajanın kendi düzey ayarına, yoksa en yakınına koyar', async () => {
    const levels = {
      id: 'reasoning',
      name: 'Reasoning',
      category: 'thought_level',
      type: 'select',
      currentValue: 'medium',
      options: [
        { value: 'low', name: 'Low' },
        { value: 'medium', name: 'Medium' },
        { value: 'high', name: 'High' },
      ],
    };
    expect(thoughtLevel([levels as never], 'high')).toEqual({ configId: 'reasoning', value: 'high' });
    expect(thoughtLevel([levels as never], 'max')).toEqual({ configId: 'reasoning', value: 'high' });
    expect(thoughtLevel([levels as never], 'medium')).toBeNull();
    expect(thoughtLevel([{ ...levels, category: 'model' } as never], 'high')).toBeNull();

    const { app, seen } = fakeAgent({ configOptions: [levels], onPrompt: async () => 'end_turn' });
    expect((await engineWith(app).run(request({ effort: 'xhigh' }).req)).ok).toBe(true);
    expect(seen.configs).toEqual(['reasoning=high']);
  });

  const models = {
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: 'hizli',
    options: [
      { value: 'hizli', name: 'Hızlı' },
      {
        group: 'eski',
        name: 'Eski modeller',
        options: [{ value: 'agir', name: 'Ağır', description: 'Yavaş' }],
      },
    ],
  };
  const levels = {
    id: 'reasoning',
    name: 'Reasoning',
    category: 'thought_level',
    type: 'select',
    currentValue: 'medium',
    options: [
      { value: 'medium', name: 'Medium' },
      { value: 'high', name: 'High' },
    ],
  };

  it('ajanın sunduğu modelleri başlıklarıyla okur; sunmadığı modeli seçmez', () => {
    expect(offeredModels([models as never])).toEqual({
      current: 'hizli',
      models: [
        { value: 'hizli', name: 'Hızlı', description: null, group: null },
        { value: 'agir', name: 'Ağır', description: 'Yavaş', group: 'Eski modeller' },
      ],
    });
    expect(offeredModels([levels as never])).toBeNull();
    // Names that carry their provider are listed under it, each provider's models together.
    const prefixed = {
      ...models,
      options: [
        { value: 'deepseek/v4-pro', name: 'deepseek/DeepSeek V4 Pro' },
        { value: 'opencode/beam', name: 'opencode/Beam Free' },
        { value: 'deepseek/flash', name: 'deepseek/DeepSeek Flash' },
        { value: 'yerel', name: 'Yerel' },
      ],
    };
    expect(offeredModels([prefixed as never])!.models.map((m) => [m.group, m.name])).toEqual([
      [null, 'Yerel'],
      ['deepseek', 'DeepSeek V4 Pro'],
      ['deepseek', 'DeepSeek Flash'],
      ['opencode', 'Beam Free'],
    ]);
    expect(modelChoice([models as never], 'agir')).toEqual({ configId: 'model', value: 'agir' });
    expect(modelChoice([models as never], 'hizli')).toBeNull();
    expect(modelChoice([models as never], 'yok')).toBeNull();
  });

  it('botun modelini düşünme düzeyinden önce seçer; sunulmayan modelde turu bozmadan kendi modelinde kalır', async () => {
    const { app, seen } = fakeAgent({ configOptions: [models, levels], onPrompt: async () => 'end_turn' });
    expect((await engineWith(app).run(request({ agentModel: 'agir', effort: 'high' }).req)).ok).toBe(true);
    expect(seen.configs).toEqual(['model=agir', 'reasoning=high']);

    // A conversation already under way takes the new model in its own session.
    const loaded = fakeAgent({
      loadSession: true,
      configOptions: [models],
      onPrompt: async () => 'end_turn',
    });
    const later = await engineWith(loaded.app).run(request({ sessionId: 's1', agentModel: 'agir' }).req);
    expect(later).toMatchObject({ ok: true, sessionId: 's1' });
    expect(loaded.seen.loads).toEqual(['s1']);
    expect(loaded.seen.configs).toEqual(['model=agir']);

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const other = fakeAgent({ configOptions: [models], onPrompt: async () => 'end_turn' });
    expect((await engineWith(other.app).run(request({ agentModel: 'kalkti' }).req)).ok).toBe(true);
    expect(other.seen.configs).toEqual([]);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('modelleri bir kez okur ve saklar; giriş bekleyen ajanı söyler', async () => {
    const { app, seen } = fakeAgent({ configOptions: [models] });
    const engine = engineWith(app);
    const [a, b] = await Promise.all([engine.agentModels('gemini'), engine.agentModels('gemini')]);
    expect(a).toEqual(b);
    expect(a).toMatchObject({ state: 'ok', version: '1.2.3', current: 'hizli' });
    expect(a.models.map((m) => m.value)).toEqual(['hizli', 'agir']);
    await engine.agentModels('gemini');
    expect(seen.news).toBe(1);
    await engine.agentModels('gemini', true);
    expect(seen.news).toBe(2);

    const out = fakeAgent({ signedOut: true });
    expect(await engineWith(out.app).agentModels('gemini')).toMatchObject({
      state: 'login',
      version: '1.2.3',
    });
    const plain = fakeAgent({});
    expect(await engineWith(plain.app).agentModels('gemini')).toMatchObject({ state: 'none', models: [] });
    expect((await engineWith(plain.app).agentModels('yok')).state).toBe('failed');
  });

  it('kayıt defterindeki girişin hangi yerleşik ajan olduğunu bilir', () => {
    expect(builtInOf('opencode')).toBe('opencode');
    expect(builtInOf('opencode-v2')).toBe('opencode');
    expect(builtInOf('gemini')).toBe('gemini');
    expect(builtInOf('codex-acp')).toBe('codex');
    expect(builtInOf('pi-acp')).toBe('pi');
    expect(builtInOf('kimi-code')).toBe('kimi');
    expect(builtInOf('kimi')).toBeNull();
    expect(builtInOf('amp-acp')).toBeNull();
  });

  it('kart açıkken ajan beklemeyi bırakırsa geç gelen onayla araç çalışmaz', async () => {
    const handler = vi.fn(async () => 'gönderildi');
    const tool: AppTool = {
      name: 'mail_send',
      description: 'Posta gönder',
      input: {},
      readOnly: false,
      internal: true,
      handler,
    };
    const r = request({ tools: [tool] });
    let approve!: () => void;
    const asked = new Promise<void>((asking) => {
      r.req.canUseTool = () =>
        new Promise((resolve) => {
          approve = () => resolve({ behavior: 'allow' });
          asking();
        });
    });
    const served = await serveTools(r.req, translator('tr'));
    const mcp = new Client({ name: 'fake', version: '1' });
    await mcp.connect(new StreamableHTTPClientTransport(new URL(served.url)));
    const giveUp = new AbortController();
    const call = mcp.callTool({ name: 'mail_send', arguments: {} }, undefined, { signal: giveUp.signal });
    await asked;
    giveUp.abort();
    await expect(call).rejects.toThrow();
    await new Promise((settle) => setTimeout(settle, 50));
    approve();
    await new Promise((settle) => setTimeout(settle, 50));
    expect(handler).not.toHaveBeenCalled();
    await mcp.close();
    await served.close();
  });

  it('MCP-HTTP almayan ajanda araçların gelmediğini yeni oturumda bir kez söyler', async () => {
    const tool: AppTool = {
      name: 'memory_save',
      description: 'Not al',
      input: { text: z.string() },
      readOnly: false,
      internal: true,
      handler: async () => 'ok',
    };
    const notes: string[] = [];
    const { app } = fakeAgent({ http: false, onPrompt: async () => 'end_turn' });
    const out = await engineWith(app).run(request({ tools: [tool], onNote: (n) => notes.push(n) }).req);
    expect(out.ok).toBe(true);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain('Gemini');
    const quiet: string[] = [];
    const { app: other } = fakeAgent({ http: false, onPrompt: async () => 'end_turn' });
    await engineWith(other).run(request({ onNote: (n) => quiet.push(n) }).req);
    expect(quiet).toEqual([]);
  });

  it('başkaları için çalışan sunucuda yalnız Codex’i, yalnız yalıtım çalışırken açar; araçları yalıtımın adresinden verir', async () => {
    const t = translator('tr');
    let ready = false;
    let url: string | null = null;
    const { app } = fakeAgent({
      http: true,
      onPrompt: async (_say, ctx) => {
        url = ctx.mcpUrl;
        return 'end_turn';
      },
    });
    const engine = new AcpEngine({
      version: 'test',
      jail: {
        agents: ['codex'],
        ready: () => ready,
        open: () => Promise.reject(new Error('unused')),
      },
      start: () => ({
        target: app,
        exited: new Promise<never>(() => {}),
        close: () => {},
        tools: (u) => u.replace('127.0.0.1', 'leafbot-tools.invalid'),
      }),
    });
    const other = await engine.run(request({ model: 'gemini' }).req);
    expect(other).toMatchObject({ ok: false, message: t('engine.acpOff') });
    const off = await engine.run(request({ model: 'codex' }).req);
    expect(off).toMatchObject({ ok: false, message: t('engine.agentNoSandbox') });
    ready = true;
    const tool: AppTool = {
      name: 'not_al',
      description: 'Not alır',
      input: {},
      readOnly: true,
      internal: true,
      handler: async () => 'tamam',
    };
    expect(await engine.run(request({ model: 'codex', tools: [tool] }).req)).toMatchObject({ ok: true });
    expect(url).toMatch(/^http:\/\/leafbot-tools\.invalid:\d+\/[\w-]+\/mcp$/);
  });

  it('sunucuda kurulu olmayan Codex’i kişinin dilinde söyler; model listesine sunucunun iç sözlerini koymaz', async () => {
    const t = translator('tr');
    const engine = new AcpEngine({
      version: 'test',
      commands: { codex: { command: '/nonexistent/codex', args: [] } },
      jail: { agents: ['codex'], ready: () => true, open: () => Promise.reject(new Error('unused')) },
    });
    const out = await engine.run(request({ model: 'codex' }).req);
    expect(out).toMatchObject({ ok: false, message: t('engine.agentNotInstalled', { agent: 'Codex' }) });
    expect(await engine.agentModels('codex')).toMatchObject({ state: 'failed', detail: null });
  });

  it('bilinmeyen ajan ve kurulu olmayan araç anlaşılır hata verir', async () => {
    const unknown = await new AcpEngine({ version: 't' }).run(request({ model: 'nope' }).req);
    expect(unknown).toMatchObject({ ok: false, kind: 'engine' });
    const missing = await new AcpEngine({
      version: 't',
      start: () => {
        throw Object.assign(new Error('spawn gemini ENOENT'), { code: 'ENOENT' });
      },
    }).run(request().req);
    expect(missing).toMatchObject({ ok: false, kind: 'engine' });
    expect((missing as { message: string }).message).toContain('Gemini');
  });

  it('adımları Claude botlarının adlarıyla eşler ve sunucunun sırlarını ajana vermez', () => {
    expect(stepAsk({ toolCallId: 'x', kind: 'read', locations: [{ path: '/a' }] })).toEqual({
      toolName: 'Read',
      input: { file_path: '/a' },
    });
    expect(stepAsk({ toolCallId: 'x', kind: 'fetch', title: 'https://e.com' }).toolName).toBe('WebFetch');
    expect(stepAsk({ toolCallId: 'x', kind: 'other', title: 'Özel' }).toolName).toBe('acp:Özel');
    // Codex runs every command through a shell of its own; the step is the script it runs.
    expect(
      stepAsk({
        toolCallId: 'x',
        kind: 'execute',
        title: 'x',
        rawInput: { command: `/usr/bin/bash -lc "sed -n '1,5p' a.txt"`, cwd: '/w' },
      }).input,
    ).toEqual({ command: "sed -n '1,5p' a.txt", cwd: '/w' });
    expect(pickOption([{ optionId: 'a', name: 'A', kind: 'allow_always' }], true)).toEqual({
      outcome: { outcome: 'selected', optionId: 'a' },
    });
    expect(pickOption([], false)).toEqual({ outcome: { outcome: 'cancelled' } });
    expect(
      agentEnv({
        PATH: '/bin',
        HOME: '/h',
        LEAFBOT_ACCESS_KEY: 'k',
        DATABASE_URL: 'pg',
        ANTHROPIC_API_KEY: 'a',
      }),
    ).toEqual({ PATH: '/bin', HOME: '/h' });
  });

  it('OpenCode komutları, dosya değişikliklerini ve klasör dışını sormaya ayarlanır; kişinin ayarı kalır', () => {
    expect(agentEnv({ PATH: '/bin' }, 'gemini')).toEqual({ PATH: '/bin' });
    const own = JSON.stringify({
      model: 'x/y',
      permissions: [{ action: 'read', resource: '*', effect: 'allow' }],
    });
    const env = agentEnv({ PATH: '/bin', OPENCODE_CONFIG_CONTENT: own }, 'opencode');
    const config = JSON.parse(env.OPENCODE_CONFIG_CONTENT!) as {
      model: string;
      permission: Record<string, string>;
      permissions: { action: string; effect: string }[];
    };
    expect(config.model).toBe('x/y');
    expect(config.permission).toEqual({ bash: 'ask', edit: 'ask', external_directory: 'ask' });
    expect(config.permissions.map((p) => `${p.action}:${p.effect}`)).toEqual([
      'read:allow',
      'shell:ask',
      'edit:ask',
      'external_directory:ask',
    ]);
    expect(
      JSON.parse(agentEnv({ OPENCODE_CONFIG_CONTENT: '{bozuk' }, 'opencode').OPENCODE_CONFIG_CONTENT!),
    ).toMatchObject({
      permission: { bash: 'ask' },
    });
  });

  it('aracı kendi klasöründe ayrı bir süreç olarak başlatır, sırları vermez; çökmesini anlatır', async () => {
    const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'acp-')));
    const fixture = join(import.meta.dirname, 'fixtures', 'acp-agent.mjs');
    const engine = new AcpEngine({
      version: 't',
      env: { ...process.env, LEAFBOT_ACCESS_KEY: 'gizli' },
      commands: { gemini: { command: process.execPath, args: [fixture] } },
    });
    const sandbox = { cwd, additionalDirectories: [], writable: [], internet: true, readOnly: false };
    const ok = await engine.run(request({ sandbox }).req);
    expect(ok).toMatchObject({ ok: true, text: `cwd=${cwd} secret=none`, sessionId: 'p1' });
    const crashed = await engine.run(request({ sandbox, prompt: 'crash' }).req);
    expect(crashed).toMatchObject({ ok: false, kind: 'engine', crashed: true });
    expect((crashed as { message: string }).message).toContain('crashed on purpose');
  });

  it('girişi olmayan ajanı Claude girişi gibi saymaz, giriş yapmayı söyler', async () => {
    const app: AgentApp = acpAgent({ name: 'needs-login' })
      .onRequest('initialize', () => ({ protocolVersion: 1, agentCapabilities: { loadSession: true } }))
      .onRequest('session/load', () => {
        throw new RequestError(-32000, 'Authentication required');
      });
    const out = await engineWith(app).run(request({ sessionId: 's1' }).req);
    expect(out).toMatchObject({ ok: false, kind: 'engine' });
    expect((out as { message: string }).message).toContain('giriş');
  });

  it('durdurmayı dinlemeyen ajanı süre dolunca kapatır', async () => {
    const stop = new AbortController();
    const { app } = fakeAgent({
      onPrompt: async () => {
        stop.abort();
        // Never answers the cancel.
        return new Promise<string>(() => {});
      },
    });
    let closed = 0;
    let die!: (e: Error) => void;
    const engine = new AcpEngine({
      version: 't',
      cancelGraceMs: 20,
      start: () => ({
        target: app,
        exited: new Promise<never>((_, reject) => (die = reject)),
        close: () => {
          closed++;
          die(Object.assign(new Error('killed'), { exit: true }));
        },
      }),
    });
    const out = await engine.run(request({ signal: stop.signal }).req);
    expect(closed).toBeGreaterThan(0);
    expect(out).toMatchObject({ ok: false, kind: 'interrupted' });
  });

  it('hiç cevap vermeyen ajanı başlatma süresi dolunca kapatır', async () => {
    const app = acpAgent({ name: 'silent' }).onRequest('initialize', () => new Promise<never>(() => {}));
    let closed = 0;
    const engine = new AcpEngine({
      version: 't',
      startTimeoutMs: 30,
      start: () => ({ target: app, exited: new Promise<never>(() => {}), close: () => closed++ }),
    });
    const out = await engine.run(request().req);
    expect(closed).toBeGreaterThan(0);
    expect(out).toMatchObject({ ok: false, kind: 'engine' });
    expect((out as { message: string }).message).toContain('başlamadı');
  });

  it('başlarken durdurulursa oturum açılmasını beklemeden turu bitirir', async () => {
    const stop = new AbortController();
    const app = acpAgent({ name: 'silent' }).onRequest('initialize', () => {
      stop.abort();
      return new Promise<never>(() => {});
    });
    let closed = 0;
    const engine = new AcpEngine({
      version: 't',
      start: () => ({ target: app, exited: new Promise<never>(() => {}), close: () => closed++ }),
    });
    const out = await engine.run(request({ signal: stop.signal }).req);
    expect(closed).toBeGreaterThan(0);
    expect(out).toMatchObject({ ok: false, kind: 'interrupted' });
  });

  it('uygulamanın kendi aracı için sorulan soruyu ayrıca kartla sormaz', () => {
    const exposed = new Set(['memory_write', 'notion__search']);
    expect(appToolCall({ toolCallId: 'x', title: 'memory_write (leafbot MCP Server)' }, exposed)).toBe(true);
    expect(
      appToolCall({ toolCallId: 'x', kind: 'other', name: 'mcp__leafbot__notion__search' }, exposed),
    ).toBe(true);
    // Another server's tool of the same name, a command, or a name it does not have: asked as usual.
    expect(appToolCall({ toolCallId: 'x', title: 'memory_write (other MCP Server)' }, exposed)).toBe(false);
    expect(appToolCall({ toolCallId: 'x', kind: 'execute', title: 'leafbot memory_write' }, exposed)).toBe(
      false,
    );
    expect(appToolCall({ toolCallId: 'x', title: 'rm -rf (leafbot MCP Server)' }, exposed)).toBe(false);
  });
});
