import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { AcpEngine } from '../src/engine/acp';
import { codexAgent, codexOptions, mcpConfig, modelsKey, stepOf } from '../src/engine/codex-app';
import type { PermissionAnswer, PermissionAsk, TurnRequest } from '../src/engine/types';

type Msg = {
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: unknown;
};

const MODELS = [
  {
    id: 'gpt-a',
    model: 'gpt-a',
    displayName: 'GPT A',
    description: 'Fast',
    hidden: false,
    isDefault: true,
    supportedReasoningEfforts: [
      { reasoningEffort: 'low' },
      { reasoningEffort: 'medium' },
      { reasoningEffort: 'high' },
    ],
    defaultReasoningEffort: 'medium',
  },
  {
    id: 'gpt-b',
    model: 'gpt-b',
    displayName: 'GPT B',
    hidden: false,
    supportedReasoningEfforts: [{ reasoningEffort: 'low' }],
    defaultReasoningEffort: 'low',
  },
  { id: 'old', model: 'old', displayName: 'Old', hidden: true },
];

/**
 * A Codex app server in this process: answers the requests the adapter makes, and plays a turn
 * with `onTurn`, which can ask the client as Codex does.
 */
function fakeCodex(
  o: {
    signedIn?: boolean;
    resumable?: string[];
    sandbox?: 'workspace-write' | 'danger-full-access';
    modelsKey?: string;
    /** Codex's own version, as its user agent names it. */
    codexVersion?: string;
    onTurn?: (c: {
      notify(method: string, params: Record<string, unknown>): void;
      ask(method: string, params: Record<string, unknown>): Promise<unknown>;
      complete(status?: string, error?: unknown): void;
      interrupted: Promise<void>;
    }) => Promise<void> | void;
  } = {},
) {
  const toCodex = new PassThrough();
  const fromCodex = new PassThrough();
  const seen: Msg[] = [];
  const answers = new Map<number | string, (v: unknown) => void>();
  let next = 1000;
  let onInterrupt = () => {};
  const send = (m: Msg) => fromCodex.write(`${JSON.stringify(m)}\n`);
  const ask = (method: string, params: Record<string, unknown>) =>
    new Promise<unknown>((resolve) => {
      const id = next++;
      answers.set(id, resolve);
      send({ id, method, params });
    });
  let buf = '';
  toCodex.setEncoding('utf8');
  toCodex.on('data', (chunk: string) => {
    buf += chunk;
    let at: number;
    while ((at = buf.indexOf('\n')) >= 0) {
      const m = JSON.parse(buf.slice(0, at)) as Msg;
      buf = buf.slice(at + 1);
      seen.push(m);
      if (m.method === undefined && m.id !== undefined) {
        answers.get(m.id)?.(m.result ?? { error: m.error });
        continue;
      }
      const p = m.params ?? {};
      const reply = (result: unknown) => send({ id: m.id, result });
      switch (m.method) {
        case 'initialize':
          reply({ userAgent: `leafbot/${o.codexVersion ?? '0.172.0'} (Mac OS; arm64) unknown (leafbot; t)` });
          break;
        case 'account/read':
          reply(
            o.signedIn === false
              ? { account: null, requiresOpenaiAuth: true }
              : { account: { type: 'chatgpt', email: null }, requiresOpenaiAuth: true },
          );
          break;
        case 'model/list':
          reply({ data: MODELS, nextCursor: null });
          break;
        case 'thread/start':
          reply({ thread: { id: 'th-1' }, model: 'gpt-a', reasoningEffort: null });
          break;
        case 'thread/resume':
          if (o.resumable?.includes(p.threadId as string))
            reply({ thread: { id: p.threadId }, model: 'gpt-b', reasoningEffort: 'low' });
          else send({ id: m.id, error: { code: -32600, message: 'thread not found' } });
          break;
        case 'turn/start': {
          reply({ turn: { id: 'turn-1' } });
          const notify = (method: string, params: Record<string, unknown>) =>
            send({ method, params: { threadId: p.threadId, turnId: 'turn-1', ...params } });
          const complete = (status = 'completed', error: unknown = null) =>
            notify('turn/completed', { turn: { id: 'turn-1', status, error } });
          const interrupted = new Promise<void>((r) => (onInterrupt = r));
          void Promise.resolve(
            (o.onTurn ?? ((c) => (c.notify('item/agentMessage/delta', { delta: 'Merhaba' }), c.complete())))({
              notify,
              ask: (method, params) => ask(method, { threadId: p.threadId, turnId: 'turn-1', ...params }),
              complete,
              interrupted,
            }),
          );
          break;
        }
        case 'turn/interrupt':
          reply({});
          onInterrupt();
          break;
        case 'initialized':
          break;
        default:
          if (m.id !== undefined) send({ id: m.id, error: { code: -32601, message: 'no' } });
      }
    }
  });
  const app = codexAgent(
    { stdin: toCodex, stdout: fromCodex },
    { version: 't', sandbox: o.sandbox, ...(o.modelsKey && { modelsKey: o.modelsKey }) },
  );
  return { app, seen, ask };
}

const engineOf = (app: ReturnType<typeof fakeCodex>['app']) =>
  new AcpEngine({
    version: 't',
    start: () => ({ target: app, exited: new Promise<never>(() => {}), close: () => {} }),
  });

function request(over: Partial<TurnRequest> = {}) {
  const asks: PermissionAsk[] = [];
  const said: string[] = [];
  let answer: PermissionAnswer = { behavior: 'allow' };
  const req: TurnRequest = {
    turnId: 't1',
    threadId: 'th1',
    botId: 'b1',
    model: 'codex',
    prompt: 'Selam',
    sessionId: null,
    systemPrompt: 'Talimat',
    locale: 'tr',
    sandbox: { cwd: '/tmp', additionalDirectories: [], writable: [], internet: true, readOnly: false },
    shell: 'sandbox',
    tools: [],
    canUseTool: async (ask) => {
      asks.push(ask);
      return answer;
    },
    onText: (d) => said.push(d),
    onSession: () => {},
    signal: new AbortController().signal,
    ...over,
  };
  return { req, asks, said, answer: (a: PermissionAnswer) => (answer = a) };
}

describe('Codex uygulama sunucusu', () => {
  it('Codex’in adımlarını ve ayarlarını protokolün diline çevirir', () => {
    expect(stepOf({ type: 'commandExecution', id: 'i1', command: 'ls', status: 'inProgress' })).toMatchObject(
      {
        kind: 'execute',
        title: 'ls',
        status: 'in_progress',
        rawInput: { command: 'ls' },
      },
    );
    expect(
      stepOf({ type: 'fileChange', id: 'i2', changes: [{ path: '/a.ts' }], status: 'declined' }),
    ).toMatchObject({ kind: 'edit', status: 'failed', locations: [{ path: '/a.ts' }] });
    expect(
      stepOf({ type: 'webSearch', id: 'i3', action: { type: 'openPage', url: 'https://x.dev/a' } }),
    ).toMatchObject({ kind: 'fetch', rawInput: { url: 'https://x.dev/a' } });
    expect(stepOf({ type: 'reasoning', id: 'i4' })).toBeNull();

    const opts = codexOptions(MODELS, { model: 'gpt-a', effort: null });
    expect(opts[0]).toMatchObject({ category: 'model', currentValue: 'gpt-a' });
    expect((opts[0] as { options: { value: string }[] }).options.map((x) => x.value)).toEqual([
      'gpt-a',
      'gpt-b',
    ]);
    expect(opts[1]).toMatchObject({ category: 'thought_level', currentValue: 'medium' });
    // A hidden model the session already uses stays listed.
    expect(
      (codexOptions(MODELS, { model: 'old', effort: null })[0] as { options: unknown[] }).options,
    ).toHaveLength(3);
    expect(
      mcpConfig([{ type: 'http', name: 'leafbot', url: 'http://127.0.0.1:1/mcp', headers: [] }]),
    ).toEqual({
      mcp_servers: { leafbot: { url: 'http://127.0.0.1:1/mcp' } },
    });
    expect(mcpConfig([])).toBeNull();
  });

  it('modelleri listeler; giriş yoksa giriş ister', async () => {
    const listed = await engineOf(fakeCodex().app).agentModels('codex');
    expect(listed).toMatchObject({ state: 'ok', version: '0.172.0', current: 'gpt-a' });
    expect(listed.models.map((m) => m.value)).toEqual(['gpt-a', 'gpt-b']);
    const out = await engineOf(fakeCodex({ signedIn: false }).app).agentModels('codex');
    expect(out.state).toBe('login');
    const turn = await engineOf(fakeCodex({ signedIn: false }).app).run(request().req);
    expect(turn).toMatchObject({ ok: false, kind: 'engine' });
    expect((turn as { message: string }).message).toContain('giriş');
  });

  it('model listesini sonraki turların Codex süreçleriyle paylaşır; başka hesap kendi listesini okur', async () => {
    const lists = (codex: ReturnType<typeof fakeCodex>) =>
      codex.seen.filter((m) => m.method === 'model/list').length;
    const key = modelsKey('0.172.0', { HOME: '/h', CODEX_HOME: '/h/hesap-a' });
    const first = fakeCodex({ modelsKey: key });
    await engineOf(first.app).run(request().req);
    expect(lists(first)).toBe(1);
    const next = fakeCodex({ modelsKey: key });
    await engineOf(next.app).run(request().req);
    expect(lists(next)).toBe(0);
    const other = fakeCodex({ modelsKey: modelsKey('0.172.0', { HOME: '/h', CODEX_HOME: '/h/hesap-b' }) });
    await engineOf(other.app).run(request().req);
    expect(lists(other)).toBe(1);
    const updated = fakeCodex({ modelsKey: key, codexVersion: '0.173.0' });
    await engineOf(updated.app).run(request().req);
    expect(lists(updated)).toBe(1);
    expect(modelsKey('t', { OPENAI_API_KEY: 'sk-bir' })).not.toBe(
      modelsKey('t', { OPENAI_API_KEY: 'sk-iki' }),
    );
    expect(modelsKey('t', { OPENAI_API_KEY: 'sk-bir' })).not.toContain('sk-bir');
  });

  it('model listesini Codex’te yeniden oturum açılınca ayrı tutar', async () => {
    const home = await mkdtemp(join(tmpdir(), 'codex-auth-'));
    try {
      const auth = join(home, 'auth.json');
      await writeFile(auth, '{}');
      await utimes(auth, new Date('2026-12-01T00:00:00Z'), new Date('2026-12-01T00:00:00Z'));
      const before = modelsKey('t', { CODEX_HOME: home });
      await utimes(auth, new Date('2026-12-02T00:00:00Z'), new Date('2026-12-02T00:00:00Z'));
      expect(modelsKey('t', { CODEX_HOME: home })).not.toBe(before);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it('turu oynatır: metni akıtır, komut onayını kartla sorar, kararı Codex’e iletir', async () => {
    const decisions: unknown[] = [];
    const { app, seen } = fakeCodex({
      onTurn: async (c) => {
        c.notify('item/started', {
          item: { type: 'commandExecution', id: 'c1', command: 'rm -rf x', status: 'inProgress' },
        });
        decisions.push(
          await c.ask('item/commandExecution/requestApproval', { itemId: 'c1', command: 'rm -rf x' }),
        );
        decisions.push(await c.ask('item/fileChange/requestApproval', { itemId: 'f1' }));
        // A request the app has no use for is answered, so the turn goes on.
        decisions.push(await c.ask('attestation/generate', {}));
        c.notify('turn/plan/updated', { plan: [{ step: 'Bak', status: 'inProgress' }] });
        c.notify('item/agentMessage/delta', { delta: 'Bitti' });
        c.complete();
      },
    });
    const r = request({ agentModel: 'gpt-b', effort: 'high' });
    let n = 0;
    r.req.canUseTool = async (ask) => {
      r.asks.push(ask);
      return n++ === 0 ? { behavior: 'allow' } : { behavior: 'deny', message: 'no' };
    };
    const out = await engineOf(app).run(r.req);
    expect(out).toMatchObject({ ok: true, text: 'Bitti', sessionId: 'th-1' });
    expect(r.asks[0]).toMatchObject({ toolName: 'Bash', input: { command: 'rm -rf x' } });
    expect(r.asks[1]?.toolName).toBe('Edit');
    expect(decisions[0]).toEqual({ decision: 'accept' });
    expect(decisions[1]).toEqual({ decision: 'decline' });
    expect(decisions[2]).toMatchObject({ error: { code: -32601 } });
    const start = seen.find((m) => m.method === 'thread/start');
    expect(start?.params).toMatchObject({ approvalPolicy: 'untrusted', sandbox: 'workspace-write' });
    const turnStart = seen.find((m) => m.method === 'turn/start');
    // gpt-b takes only `low`: the level is left to it.
    expect(turnStart?.params).toMatchObject({ model: 'gpt-b' });
    expect(JSON.stringify(turnStart?.params)).toContain('Talimat');
  });

  it('uygulamanın kendi yalıtımında Codex’in iç içe sandbox’ını açmaz, onay kuralını korur', async () => {
    const { app, seen } = fakeCodex({ sandbox: 'danger-full-access' });
    expect(await engineOf(app).run(request().req)).toMatchObject({ ok: true });
    const start = seen.find((m) => m.method === 'thread/start');
    expect(start?.params).toMatchObject({ approvalPolicy: 'untrusted', sandbox: 'danger-full-access' });
  });

  it('durdurulan turu Codex’te keser', async () => {
    const stop = new AbortController();
    const { app, seen } = fakeCodex({
      onTurn: async (c) => {
        c.notify('item/agentMessage/delta', { delta: 'Yazıyorum' });
        stop.abort();
        await c.interrupted;
        c.complete('interrupted');
      },
    });
    const out = await engineOf(app).run(request({ signal: stop.signal }).req);
    expect(out).toMatchObject({ ok: false, kind: 'interrupted' });
    expect(seen.some((m) => m.method === 'turn/interrupt')).toBe(true);
  });

  it('başarısız turu hata olarak, artık olmayan konuşmayı kayıp oturum olarak söyler', async () => {
    const failed = await engineOf(
      fakeCodex({
        onTurn: (c) => c.complete('failed', { message: 'quota', codexErrorInfo: 'usageLimitExceeded' }),
      }).app,
    ).run(request().req);
    expect(failed).toMatchObject({ ok: false, kind: 'engine' });
    expect((failed as { message: string }).message).toContain('quota');
    const lost = await engineOf(fakeCodex().app).run(request({ sessionId: 'gone' }).req);
    expect(lost).toMatchObject({ ok: false, kind: 'lostSession' });
    const kept = await engineOf(fakeCodex({ resumable: ['th-9'] }).app).run(
      request({ sessionId: 'th-9' }).req,
    );
    expect(kept).toMatchObject({ ok: true, sessionId: 'th-9' });
  });
});
