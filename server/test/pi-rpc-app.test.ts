import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AcpEngine } from '../src/engine/acp';
import { piAgent, piOptions, piStep } from '../src/engine/pi-rpc-app';
import type { AppTool, PermissionAnswer, PermissionAsk, TurnRequest } from '../src/engine/types';

type Msg = Record<string, unknown> & { id?: string; type: string };

const MODELS = [
  { id: 'sonnet', name: 'Sonnet', provider: 'anthropic' },
  { id: 'gpt-x', name: 'GPT X', provider: 'openai' },
  { id: 'haiku', name: 'Haiku', provider: 'anthropic' },
];

/**
 * pi's RPC mode in this process: answers the adapter's commands, and plays a run with `onRun`,
 * which can ask before a step as the app's extension does.
 */
function fakePi(
  o: {
    models?: typeof MODELS;
    /** False for a pi that did not load the app's extension: its command goes to the model. */
    extension?: boolean;
    sessions?: string[];
    onRun?: (c: {
      emit(event: Record<string, unknown>): void;
      confirm(toolName: string, input: unknown): Promise<unknown>;
      dialog(request: Record<string, unknown>): Promise<unknown>;
      settle(aborted?: boolean): void;
      aborted: Promise<void>;
    }) => Promise<void> | void;
  } = {},
) {
  const toPi = new PassThrough();
  const fromPi = new PassThrough();
  const seen: Msg[] = [];
  const answers = new Map<string, (v: unknown) => void>();
  let ui = 0;
  let onAbort = () => {};
  let model = { id: 'sonnet', provider: 'anthropic' };
  let level = 'medium';
  const send = (m: Record<string, unknown>) => fromPi.write(`${JSON.stringify(m)}\n`);
  const emit = (e: Record<string, unknown>) => send(e);
  let buf = '';
  toPi.setEncoding('utf8');
  toPi.on('data', (chunk: string) => {
    buf += chunk;
    let at: number;
    while ((at = buf.indexOf('\n')) >= 0) {
      const m = JSON.parse(buf.slice(0, at)) as Msg;
      buf = buf.slice(at + 1);
      seen.push(m);
      if (m.type === 'extension_ui_response') {
        answers.get(m.id!)?.(m);
        continue;
      }
      const ok = (data: unknown = {}) =>
        send({ id: m.id, type: 'response', command: m.type, success: true, data });
      const no = (error: string) =>
        send({ id: m.id, type: 'response', command: m.type, success: false, error });
      switch (m.type) {
        case 'get_state':
          ok({ model, thinkingLevel: level, sessionFile: '/s/one.jsonl', sessionId: 'one' });
          break;
        case 'get_available_models':
          ok({ models: o.models ?? MODELS });
          break;
        case 'get_available_thinking_levels':
          ok({ levels: ['off', 'low', 'medium', 'high'] });
          break;
        case 'set_model':
          model = { id: m.modelId as string, provider: m.provider as string };
          ok();
          break;
        case 'set_thinking_level':
          level = m.level as string;
          ok();
          break;
        case 'switch_session':
          if (o.sessions?.includes(m.sessionPath as string)) ok({ cancelled: false });
          else no('no such file');
          break;
        case 'abort':
          ok();
          onAbort();
          break;
        case 'prompt': {
          if (o.extension !== false && /^\/leafbot-mcp( |$)/.test(String(m.message))) {
            send({
              type: 'extension_ui_request',
              id: `n${ui++}`,
              method: 'notify',
              message: 'leafbot:ready',
            });
            ok({ disposition: 'handled' });
            break;
          }
          ok({ disposition: 'started' });
          const aborted = new Promise<void>((r) => (onAbort = r));
          const settle = (a = false) => emit({ type: 'agent_settled', aborted: a });
          const dialog = (request: Record<string, unknown>) =>
            new Promise<unknown>((resolve) => {
              const id = `ui${ui++}`;
              answers.set(id, resolve);
              send({ type: 'extension_ui_request', id, ...request });
            });
          const confirm = (toolName: string, input: unknown) =>
            dialog({
              method: 'confirm',
              title: 'leafbot:step',
              message: JSON.stringify({ toolCallId: `tc-ui${ui}`, toolName, input }),
            });
          void Promise.resolve(
            (
              o.onRun ??
              ((c) => {
                c.emit({
                  type: 'message_update',
                  assistantMessageEvent: { type: 'text_delta', delta: 'Merhaba' },
                });
                c.settle();
              })
            )({ emit, confirm, dialog, settle, aborted }),
          );
          break;
        }
        default:
          no(`unknown ${m.type}`);
      }
    }
  });
  return { app: piAgent({ stdin: toPi, stdout: fromPi }), seen };
}

const engineOf = (app: ReturnType<typeof fakePi>['app']) =>
  new AcpEngine({
    version: 't',
    start: () => ({ target: app, exited: new Promise<never>(() => {}), close: () => {} }),
  });

function request(over: Partial<TurnRequest> = {}) {
  const asks: PermissionAsk[] = [];
  const said: string[] = [];
  const req: TurnRequest = {
    turnId: 't1',
    threadId: 'th1',
    botId: 'b1',
    model: 'pi',
    prompt: 'Selam',
    sessionId: null,
    systemPrompt: 'Talimat',
    locale: 'tr',
    sandbox: { cwd: '/tmp', additionalDirectories: [], writable: [], internet: true, readOnly: false },
    shell: 'sandbox',
    tools: [],
    canUseTool: async (ask): Promise<PermissionAnswer> => {
      asks.push(ask);
      return { behavior: 'allow' };
    },
    onText: (d) => said.push(d),
    onSession: () => {},
    signal: new AbortController().signal,
    ...over,
  };
  return { req, asks, said };
}

describe('pi RPC kipi', () => {
  it('pi’nin adımlarını ve ayarlarını protokolün diline çevirir', () => {
    expect(piStep('a', 'bash', { command: 'ls -la' })).toMatchObject({ kind: 'execute', title: 'ls -la' });
    expect(piStep('b', 'edit', { path: '/x.ts' })).toMatchObject({
      kind: 'edit',
      locations: [{ path: '/x.ts' }],
    });
    expect(piStep('c', 'grep', { pattern: 'x', path: '/src' })).toMatchObject({ kind: 'search' });
    expect(piStep('d', 'web', {})).toMatchObject({ kind: 'other', title: 'web' });

    const [model, thinking] = piOptions(MODELS, 'openai/gpt-x', ['off', 'low', 'high'], 'low');
    expect(model).toMatchObject({ category: 'model', currentValue: 'openai/gpt-x' });
    const groups = (model as { options: { name: string; options: { value: string }[] }[] }).options;
    expect(groups.map((g) => g.name)).toEqual(['anthropic', 'openai']);
    expect(groups[0]!.options.map((x) => x.value)).toEqual(['anthropic/sonnet', 'anthropic/haiku']);
    expect(thinking).toMatchObject({ category: 'thought_level', currentValue: 'low' });
    expect(piOptions([], null, ['off'], 'off')).toEqual([]);
  });

  it('modelleri sağlayıcıya göre listeler; hiç model yoksa giriş ister', async () => {
    const listed = await engineOf(fakePi().app).agentModels('pi');
    expect(listed).toMatchObject({ state: 'ok', current: 'anthropic/sonnet' });
    expect(listed.models.map((m) => [m.group, m.value])).toEqual([
      ['anthropic', 'anthropic/sonnet'],
      ['anthropic', 'anthropic/haiku'],
      ['openai', 'openai/gpt-x'],
    ]);
    expect((await engineOf(fakePi({ models: [] }).app).agentModels('pi')).state).toBe('login');
    const turn = await engineOf(fakePi({ models: [] }).app).run(request().req);
    expect(turn).toMatchObject({ ok: false, kind: 'engine' });
    expect((turn as { message: string }).message).toContain('giriş');
  });

  it('turu oynatır: metni akıtır, adımı kartla sorar, kararı pi’ye iletir, araçları bağlar', async () => {
    const replies: unknown[] = [];
    const { app, seen } = fakePi({
      onRun: async (c) => {
        replies.push(await c.confirm('bash', { command: 'rm -rf x' }));
        replies.push(await c.confirm('write', { path: '/a.ts', content: 'x' }));
        c.emit({
          type: 'tool_execution_start',
          toolCallId: 'tc-ui0',
          toolName: 'bash',
          args: { command: 'rm -rf x' },
        });
        c.emit({ type: 'tool_execution_end', toolCallId: 'tc-ui0', isError: false });
        c.emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'Bitti' } });
        c.settle();
      },
    });
    const tool: AppTool = {
      name: 'memory_save',
      description: 'Not al',
      input: { text: z.string() },
      readOnly: false,
      internal: true,
      handler: async () => 'ok',
    };
    const r = request({ agentModel: 'openai/gpt-x', effort: 'high', tools: [tool] });
    let n = 0;
    r.req.canUseTool = async (ask) => {
      r.asks.push(ask);
      return n++ === 0 ? { behavior: 'allow' } : { behavior: 'deny', message: 'no' };
    };
    const engine = engineOf(app);
    const out = await engine.run(r.req);
    expect(out).toMatchObject({ ok: true, text: 'Bitti', sessionId: '/s/one.jsonl' });
    expect(r.asks[0]).toMatchObject({ toolName: 'Bash', input: { command: 'rm -rf x' } });
    expect(r.asks[1]?.toolName).toBe('Edit');
    expect(replies[0]).toMatchObject({ type: 'extension_ui_response', confirmed: true });
    expect(replies[1]).toMatchObject({ type: 'extension_ui_response', confirmed: false });
    expect(seen.find((m) => m.type === 'set_model')).toMatchObject({ provider: 'openai', modelId: 'gpt-x' });
    expect(seen.find((m) => m.type === 'set_thinking_level')).toMatchObject({ level: 'high' });
    const prompts = seen.filter((m) => m.type === 'prompt').map((m) => String(m.message));
    // The app's tools are connected for the session before the person's message goes in.
    expect(prompts[0]).toMatch(/^\/leafbot-mcp http:\/\/127\.0\.0\.1:\d+\//);
    expect(prompts.at(-1)).toContain('Selam');
  });

  it('başka eklentilerin sorularını kişiye sormadan geri çevirir', async () => {
    const replies: unknown[] = [];
    const r = request();
    const { app } = fakePi({
      onRun: async (c) => {
        replies.push(await c.dialog({ method: 'select', title: 'Pick', options: ['a'] }));
        replies.push(await c.dialog({ method: 'confirm', title: 'Sure?', message: 'x' }));
        c.settle();
      },
    });
    expect(await engineOf(app).run(r.req)).toMatchObject({ ok: true });
    expect(replies).toEqual([
      expect.objectContaining({ cancelled: true }),
      expect.objectContaining({ cancelled: true }),
    ]);
    expect(r.asks).toHaveLength(0);
  });

  it('eklentisini yüklemeyen pi’de oturum açmaz; komutun başlattığı turu keser', async () => {
    const { app, seen } = fakePi({ extension: false, onRun: () => {} });
    const turn = await engineOf(app).run(request().req);
    expect(turn).toMatchObject({ ok: false, kind: 'engine' });
    expect((turn as { message: string }).message).toContain('güncelle');
    expect(seen.some((m) => m.type === 'abort')).toBe(true);
    // The person's message never went in.
    expect(seen.filter((m) => m.type === 'prompt').map((m) => String(m.message))).toEqual(['/leafbot-mcp']);
  });

  it('durdurulan turu pi’de keser; hatayla biten turu ve olmayan oturumu söyler', async () => {
    const stop = new AbortController();
    const { app, seen } = fakePi({
      onRun: async (c) => {
        c.emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'Yazıyorum' } });
        stop.abort();
        await c.aborted;
        c.settle(true);
      },
    });
    const stopped = await engineOf(app).run(request({ signal: stop.signal }).req);
    expect(stopped).toMatchObject({ ok: false, kind: 'interrupted' });
    expect(seen.some((m) => m.type === 'abort')).toBe(true);

    const failed = await engineOf(
      fakePi({
        onRun: (c) => {
          c.emit({
            type: 'message_end',
            message: { role: 'assistant', stopReason: 'error', errorMessage: 'quota' },
          });
          c.settle();
        },
      }).app,
    ).run(request().req);
    expect(failed).toMatchObject({ ok: false, kind: 'engine' });
    expect((failed as { message: string }).message).toContain('quota');

    const lost = await engineOf(fakePi().app).run(request({ sessionId: '/s/gone.jsonl' }).req);
    expect(lost).toMatchObject({ ok: false, kind: 'lostSession' });
    const kept = await engineOf(fakePi({ sessions: ['/s/two.jsonl'] }).app).run(
      request({ sessionId: '/s/two.jsonl' }).req,
    );
    expect(kept).toMatchObject({ ok: true });
  });
});
