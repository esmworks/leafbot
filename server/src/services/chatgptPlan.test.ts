import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { PlanWindow, planHeadline, planWindowKey, planWindowMs } from '@leafbot/shared';
import { describe, expect, it } from 'vitest';
import { chatgptWindowsFromAnswer, readCodexWindows } from './chatgptPlan';

const NOW = Date.parse('2026-11-18T00:00:00.000Z');

/** A stand-in for the tool: it answers the lines it is sent as `reply` says. */
function fakeTool(reply: (msg: { id?: number; method: string }, say: (m: object) => void) => void) {
  const child = new EventEmitter() as EventEmitter & Record<string, unknown>;
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const sent: { id?: number; method: string; params?: unknown }[] = [];
  const say = (m: object) => stdout.write(`${JSON.stringify(m)}\n`);
  stdin.on('data', (d: Buffer) => {
    for (const line of d.toString().split('\n').filter(Boolean)) {
      const msg = JSON.parse(line) as { id?: number; method: string };
      sent.push(msg);
      reply(msg, say);
    }
  });
  let killed = false;
  Object.assign(child, {
    stdin,
    stdout,
    stderr: new PassThrough(),
    kill: () => {
      killed = true;
      return true;
    },
  });
  return {
    child: child as unknown as ChildProcessWithoutNullStreams,
    sent,
    env: { seen: undefined as NodeJS.ProcessEnv | undefined },
    wasKilled: () => killed,
  };
}

const answer = {
  rateLimits: { primary: { usedPercent: 1, windowDurationMins: 300, resetsAt: 1 } },
  rateLimitsByLimitId: {
    codex: {
      primary: { usedPercent: 42, windowDurationMins: 300, resetsAt: 1_795_000_000 },
      secondary: { usedPercent: 12, windowDurationMins: 10080, resetsAt: null },
    },
  },
};

const run = (tool: ReturnType<typeof fakeTool>, extra: object = {}) =>
  readCodexWindows({
    path: '/bin',
    installed: async () => true,
    spawnFn: (_c, _a, env) => {
      tool.env.seen = env;
      return tool.child;
    },
    ...extra,
  });

describe('Codex aracının plan penceresi', () => {
  it('karşılama, initialized bildirimi ve sorudan sonra pencereleri 0–1 olarak okur, süreci kapatır', async () => {
    const tool = fakeTool((m, say) => {
      if (m.method === 'initialize') say({ id: m.id, result: { userAgent: 'x' } });
      if (m.method === 'account/rateLimits/read') say({ id: m.id, result: answer });
    });
    const w = await run(tool);
    expect(w).toEqual([
      {
        provider: 'chatgpt',
        kind: 'five_hour',
        used: 0.42,
        resetsAt: new Date(1_795_000_000_000).toISOString(),
      },
      { provider: 'chatgpt', kind: 'seven_day', used: 0.12, resetsAt: null },
    ]);
    expect(tool.sent.map((m) => m.method)).toEqual(['initialize', 'initialized', 'account/rateLimits/read']);
    expect(tool.wasKilled()).toBe(true);
  });

  it('araca yalnızca gerekenleri verir, sunucunun gizlilerini vermez', async () => {
    const tool = fakeTool((m, say) => say({ id: m.id, error: { code: -1, message: 'x' } }));
    await run(tool, {
      env: { HOME: '/h', CODEX_HOME: '/c', LEAFBOT_SECRET: 's', ANTHROPIC_API_KEY: 'k', DATABASE_URL: 'd' },
    });
    expect(Object.keys(tool.env.seen!).sort()).toEqual(['CODEX_HOME', 'HOME', 'PATH']);
  });

  it('hata yanıtında boş döner ve süreci kapatır (örneğin oturum açılmamış)', async () => {
    const tool = fakeTool((m, say) => {
      if (m.method === 'initialize') say({ id: m.id, result: {} });
      else if (m.method === 'account/rateLimits/read')
        say({ id: m.id, error: { code: -32000, message: 'not signed in' } });
    });
    expect(await run(tool)).toEqual([]);
    expect(tool.wasKilled()).toBe(true);
  });

  it('süre dolunca boş döner ve süreci öldürür', async () => {
    const tool = fakeTool(() => {});
    expect(await run(tool, { timeoutMs: 30 })).toEqual([]);
    expect(tool.wasKilled()).toBe(true);
  });

  it('yüklü değilse aracı hiç başlatmaz; başlatılamıyorsa ya da hemen çıkıyorsa boş döner', async () => {
    let started = false;
    const spawnFn = () => {
      started = true;
      return fakeTool(() => {}).child;
    };
    expect(await readCodexWindows({ path: '/bin', installed: async () => false, spawnFn })).toEqual([]);
    expect(started).toBe(false);
    expect(
      await readCodexWindows({
        path: '/bin',
        installed: async () => true,
        spawnFn: () => {
          throw new Error('ENOENT');
        },
      }),
    ).toEqual([]);
    const dies = fakeTool(() => {});
    setTimeout(() => dies.child.emit('exit', 1), 5);
    expect(await run(dies)).toEqual([]);
  });

  it('çözümleme: kova yoksa tek görünümü alır, eksik ve garip yanıtta çökmez', () => {
    expect(chatgptWindowsFromAnswer({ rateLimits: answer.rateLimits })[0]!.used).toBe(0.01);
    expect(chatgptWindowsFromAnswer(null)).toEqual([]);
    expect(chatgptWindowsFromAnswer('x')).toEqual([]);
    expect(
      chatgptWindowsFromAnswer({ rateLimits: { primary: { usedPercent: 'çok' }, secondary: 4 } }),
    ).toEqual([]);
    // No length: taken for the weekly window when it is the secondary; use over 100% is cut to full.
    expect(chatgptWindowsFromAnswer({ rateLimits: { secondary: { usedPercent: 250 } } })).toEqual([
      { provider: 'chatgpt', kind: 'seven_day', used: 1, resetsAt: null },
    ]);
    const [w] = chatgptWindowsFromAnswer({
      rateLimits: { primary: { usedPercent: 10, windowDurationMins: 90 } },
    });
    expect(w!.kind).toBe('minutes:90');
    expect(planWindowMs(w!.kind)).toBe(90 * 60_000);
  });
});

describe('iki planın pencereleri bir arada', () => {
  it('eski (sağlayıcısız) veri Claude sayılır ve aynı türün iki planı ayrı anahtar alır', () => {
    const old = PlanWindow.parse({ kind: 'five_hour', used: 0.5, resetsAt: null });
    const gpt = PlanWindow.parse({ provider: 'chatgpt', kind: 'five_hour', used: 0.9, resetsAt: null });
    expect(planWindowKey(old)).toBe('claude:five_hour');
    expect(planWindowKey(gpt)).toBe('chatgpt:five_hour');
    expect(planHeadline([old, gpt], NOW)?.used).toBe(0.5);
    expect(planHeadline([old, gpt], NOW, 'chatgpt')?.used).toBe(0.9);
    expect(PlanWindow.safeParse({ kind: 'x', used: 0, resetsAt: null, provider: 'other' }).success).toBe(
      false,
    );
  });
});
