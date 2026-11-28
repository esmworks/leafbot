import { PlanWindow, planHeadline, planWindowKey, planWindowMs } from '@leafbot/shared';
import { describe, expect, it } from 'vitest';
import {
  chatgptAccountId,
  chatgptWindowsFromHeaders,
  chatgptWindowsFromUsage,
  fetchChatgptWindows,
} from './chatgptPlan';

const NOW = Date.parse('2026-11-18T00:00:00.000Z');

describe('ChatGPT planının kullanım penceresi', () => {
  it('kullanım yanıtındaki iki pencereyi 0–1 ve yenilenme zamanıyla eşler', () => {
    const w = chatgptWindowsFromUsage(
      {
        plan_type: 'plus',
        rate_limit: {
          primary_window: { used_percent: 42, limit_window_seconds: 18000, reset_after_seconds: 3600 },
          secondary_window: { used_percent: 12.5, limit_window_seconds: 604800, reset_at: 1_795_000_000 },
        },
      },
      NOW,
    );
    expect(w).toEqual([
      { provider: 'chatgpt', kind: 'five_hour', used: 0.42, resetsAt: '2026-11-18T01:00:00.000Z' },
      {
        provider: 'chatgpt',
        kind: 'seven_day',
        used: 0.125,
        resetsAt: new Date(1_795_000_000_000).toISOString(),
      },
    ]);
  });

  it('eksik alanlarla ve garip yanıtla çökmez, bilinmeyeni atar', () => {
    expect(chatgptWindowsFromUsage(null)).toEqual([]);
    expect(chatgptWindowsFromUsage('x')).toEqual([]);
    expect(chatgptWindowsFromUsage({ rate_limit: 5 })).toEqual([]);
    expect(chatgptWindowsFromUsage({ rate_limit: { primary_window: { used_percent: 'çok' } } })).toEqual([]);
    const partial = chatgptWindowsFromUsage({ rate_limit: { secondary_window: { used_percent: 250 } } }, NOW);
    // Without a length it is taken for the weekly window; use over 100% is cut to the full bar.
    expect(partial).toEqual([{ provider: 'chatgpt', kind: 'seven_day', used: 1, resetsAt: null }]);
  });

  it('başka uzunluktaki pencereyi dakikasıyla adlandırır', () => {
    const [w] = chatgptWindowsFromUsage(
      { rate_limit: { primary_window: { used_percent: 10, limit_window_seconds: 5400 } } },
      NOW,
    );
    expect(w!.kind).toBe('minutes:90');
    expect(planWindowMs(w!.kind)).toBe(90 * 60_000);
  });

  it('x-codex başlıklarından da aynı pencereleri okur', () => {
    const w = chatgptWindowsFromHeaders(
      {
        'X-Codex-Primary-Used-Percent': '30',
        'x-codex-primary-window-minutes': '300',
        'x-codex-primary-reset-after-seconds': '60',
        'x-codex-secondary-used-percent': '5',
        'x-codex-secondary-window-minutes': '10080',
        'x-codex-secondary-reset-at': '1795000000',
      },
      NOW,
    );
    expect(w.map((x) => [x.kind, x.used])).toEqual([
      ['five_hour', 0.3],
      ['seven_day', 0.05],
    ]);
    expect(w[0]!.resetsAt).toBe('2026-11-18T00:01:00.000Z');
    expect(chatgptWindowsFromHeaders(new Headers({ 'x-codex-primary-used-percent': 'abc' }), NOW)).toEqual(
      [],
    );
    expect(chatgptWindowsFromHeaders({}, NOW)).toEqual([]);
  });

  it('hesap kimliğini belirteçten alır, bozuk belirteçte null döner', () => {
    const body = Buffer.from(
      JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: 'acc-1' } }),
    ).toString('base64url');
    expect(chatgptAccountId(`a.${body}.c`)).toBe('acc-1');
    expect(chatgptAccountId('sk-nope')).toBeNull();
    expect(chatgptAccountId('a.%%%.c')).toBeNull();
  });

  it('belirteci yalnızca başlıkta yollar; hata, ağ kopması ve bozuk gövdede boş döner', async () => {
    let seen: { url: string; headers: Record<string, string> } | undefined;
    const ok = (async (url: string, init: RequestInit) => {
      seen = { url, headers: init.headers as Record<string, string> };
      return new Response(
        JSON.stringify({ rate_limit: { primary_window: { used_percent: 20, limit_window_seconds: 18000 } } }),
      );
    }) as unknown as typeof fetch;
    const body = Buffer.from(
      JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: 'acc-1' } }),
    ).toString('base64url');
    const token = `a.${body}.c`;
    expect((await fetchChatgptWindows(token, ok, 'https://example.test/backend-api'))[0]!.used).toBe(0.2);
    expect(seen!.url).toBe('https://example.test/backend-api/wham/usage');
    expect(seen!.headers.Authorization).toBe(`Bearer ${token}`);
    expect(seen!.headers['chatgpt-account-id']).toBe('acc-1');

    const denied = (async () => new Response('no', { status: 403 })) as unknown as typeof fetch;
    const down = (async () => {
      throw new Error('ağ yok');
    }) as unknown as typeof fetch;
    const junk = (async () => new Response('<html>')) as unknown as typeof fetch;
    for (const f of [denied, down, junk]) expect(await fetchChatgptWindows(token, f)).toEqual([]);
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
