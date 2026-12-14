import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as LoginPath from '../src/engine/login-path';

const calls: { options: Record<string, unknown> }[] = [];
vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  createSdkMcpServer: () => ({}),
  tool: () => ({}),
  query: (args: { options: Record<string, unknown> }) => {
    calls.push(args);
    return {
      interrupt: async () => {},
      close: () => {},
      accountInfo: async () => ({ tokenSource: 'none', apiKeySource: 'ANTHROPIC_API_KEY' }),
      async *[Symbol.asyncIterator]() {
        yield { type: 'result', subtype: 'success', is_error: false, result: 'ok', total_cost_usd: 0 };
      },
    };
  },
}));

// The owner's own login shell is not opened in a test; its PATH is stood in for.
vi.mock('../src/engine/login-path', async (real) => ({
  ...(await real<typeof LoginPath>()),
  loginPath: async () => '/opt/kendi/bin',
}));

const { ClaudeEngine } = await import('../src/engine/claude');

const request = () => ({
  turnId: 't',
  threadId: 'th',
  botId: 'b',
  model: '',
  effort: 'high' as const,
  prompt: 'merhaba',
  sessionId: null,
  systemPrompt: '',
  locale: 'tr' as const,
  sandbox: { cwd: '/tmp/x', additionalDirectories: [], writable: [], internet: true, readOnly: false },
  shell: 'sandbox' as const,
  tools: [],
  canUseTool: async () => ({ behavior: 'allow' as const }),
  onText: () => {},
  onSession: () => {},
  signal: new AbortController().signal,
});

describe('Claude motorunun ortamı', () => {
  afterEach(() => {
    calls.length = 0;
    delete process.env.ANTHROPIC_API_KEY;
  });

  const envOf = () => calls.at(-1)!.options.env as Record<string, string>;

  it('sunucunun kendi API anahtarını geçirmez; komutların ortamını temizletir', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-ant-api03-sunucunun';
    await new ClaudeEngine().run(request());
    expect(envOf().ANTHROPIC_API_KEY).toBeUndefined();
    expect(envOf().CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
    expect(envOf().CLAUDE_CODE_SUBPROCESS_ENV_SCRUB).toBe('1');
    // Nothing is left running in the background after the turn closes the CLI.
    expect(envOf().CLAUDE_CODE_DISABLE_BACKGROUND_TASKS).toBe('1');
    expect(calls.at(-1)!.options.effort).toBe('high');
  });

  it('sonraki isteği olmayan rutin koşusunda önbelleği beş dakikalık ister', async () => {
    await new ClaudeEngine().run(request());
    expect(envOf().CLAUDE_CODE_PROMPT_CACHE_TTL).toBeUndefined();

    await new ClaudeEngine().run({ ...request(), shortPromptCache: true });
    expect(envOf()).toMatchObject({
      CLAUDE_CODE_PROMPT_CACHE_TTL: '5m',
      CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL: '5m',
    });

    // A lifetime the owner chose for the server stays.
    await new ClaudeEngine({ env: { ENABLE_PROMPT_CACHING_1H: '1' } }).run({
      ...request(),
      shortPromptCache: true,
    });
    expect(envOf().ENABLE_PROMPT_CACHING_1H).toBe('1');
    expect(envOf().CLAUDE_CODE_PROMPT_CACHE_TTL).toBeUndefined();
  });

  it('hesabı botun kimliğiyle ister, böylece her bot kendi hesabıyla çalışır', async () => {
    const asked: (string | undefined)[] = [];
    const engine = new ClaudeEngine({
      credential: async (botId) => {
        asked.push(botId);
        return { kind: 'token', value: botId === 'b' ? 'sk-ant-oat01-is' : 'sk-ant-oat01-varsayilan' };
      },
    });
    await engine.run(request());
    expect(asked).toEqual(['b']);
    expect(envOf().CLAUDE_CODE_OAUTH_TOKEN).toBe('sk-ant-oat01-is');
  });

  it('kayıtlı belirteci ya da anahtarı tek başına geçirir', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-ant-api03-sunucunun';
    await new ClaudeEngine({ credential: async () => ({ kind: 'token', value: 'sk-ant-oat01-x' }) }).run(
      request(),
    );
    expect(envOf()).toMatchObject({ CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat01-x' });
    expect(envOf().ANTHROPIC_API_KEY).toBeUndefined();

    await new ClaudeEngine({ credential: async () => ({ kind: 'apiKey', value: 'sk-ant-api03-y' }) }).run(
      request(),
    );
    expect(envOf()).toMatchObject({ ANTHROPIC_API_KEY: 'sk-ant-api03-y' });
    expect(envOf().CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
    expect(envOf().ANTHROPIC_BASE_URL).toBeUndefined();

    // A key set with a gateway goes there.
    await new ClaudeEngine({
      credential: async () => ({ kind: 'apiKey', value: 'sk-ant-api03-y', baseUrl: 'https://llm.ornek.com' }),
    }).run(request());
    expect(envOf()).toMatchObject({
      ANTHROPIC_API_KEY: 'sk-ant-api03-y',
      ANTHROPIC_BASE_URL: 'https://llm.ornek.com',
    });
  });

  it('internet kapalıyken web araçlarını vermez; komutlara hiçbir siteyi önceden açmaz', async () => {
    await new ClaudeEngine().run(request());
    const on = calls.at(-1)!.options;
    expect(on.disallowedTools).not.toContain('WebFetch');
    expect((on.sandbox as { network: { allowedDomains: string[] } }).network.allowedDomains).toEqual([]);

    const off = request();
    off.sandbox.internet = false;
    await new ClaudeEngine().run(off);
    expect(calls.at(-1)!.options.disallowedTools).toEqual(expect.arrayContaining(['WebFetch', 'WebSearch']));
  });

  it('API anahtarı yalnızca Ayarlar’da seçildiyse sorun sayılmaz', async () => {
    expect(await new ClaudeEngine().account()).toMatchObject({ status: 'error', reason: 'api-key' });
    const withKey = new ClaudeEngine({
      credential: async () => ({ kind: 'apiKey', value: 'sk-ant-api03-y' }),
    });
    expect(await withKey.account()).toMatchObject({ status: 'ok' });
  });

  it('sandbox dışında her Bash komutunu, okuma sayılanı da, canUseTool’a gönderir', async () => {
    type Hook = (input: Record<string, unknown>) => Promise<Record<string, unknown>>;
    const preHook = () =>
      (calls.at(-1)!.options.hooks as { PreToolUse: { hooks: Hook[] }[] }).PreToolUse[0]!.hooks[0]!;
    const bash = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls' } };

    await new ClaudeEngine().run({ ...request(), shell: 'host' as const });
    expect(await preHook()(bash)).toMatchObject({ hookSpecificOutput: { permissionDecision: 'ask' } });
    expect(await preHook()({ ...bash, tool_name: 'Read', tool_input: {} })).toEqual({});
    expect(envOf().PATH?.startsWith('/opt/kendi/bin')).toBe(true);

    // In the sandbox the CLI's own judgement of a read stays.
    await new ClaudeEngine().run(request());
    expect(await preHook()(bash)).toEqual({});
  });
});
