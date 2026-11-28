import type { PlanWindow } from '@leafbot/shared';

/**
 * The usage windows of a ChatGPT plan, the ones its Codex service counts: a short one (five hours)
 * and a weekly one. They are read from the service's own usage answer with the person's sign-in,
 * so nothing but what the plan itself says is shown. Every field is optional: an answer of another
 * shape gives fewer windows, never an error.
 */

/** The service the sign-in's token is for. */
export const CHATGPT_BACKEND = 'https://chatgpt.com/backend-api';

const FIVE_HOURS_MIN = 300;
const WEEK_MIN = 10_080;

const num = (v: unknown): number | null => {
  const n = typeof v === 'string' && v.trim() ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
};

/** The window's kind from its length: the known two by name, any other by its minutes. */
export function chatgptKind(minutes: number | null, fallback: 'five_hour' | 'seven_day'): string {
  if (minutes === null || minutes <= 0) return fallback;
  if (Math.abs(minutes - FIVE_HOURS_MIN) <= 5) return 'five_hour';
  if (Math.abs(minutes - WEEK_MIN) <= 60) return 'seven_day';
  return `minutes:${Math.round(minutes)}`;
}

function window(
  usedPercent: unknown,
  minutes: unknown,
  resetAtSeconds: unknown,
  resetAfterSeconds: unknown,
  fallback: 'five_hour' | 'seven_day',
  now: number,
): PlanWindow | null {
  const percent = num(usedPercent);
  if (percent === null) return null;
  const mins = num(minutes);
  const at = num(resetAtSeconds);
  const after = num(resetAfterSeconds);
  const resetMs =
    at !== null && at > 0 ? at * 1000 : after !== null && after >= 0 ? now + after * 1000 : null;
  return {
    provider: 'chatgpt',
    kind: chatgptKind(mins, fallback),
    used: Math.min(1, Math.max(0, percent / 100)),
    resetsAt:
      resetMs !== null && Number.isFinite(new Date(resetMs).getTime())
        ? new Date(resetMs).toISOString()
        : null,
  };
}

/** The windows of the usage answer (`rate_limit.primary_window` and `secondary_window`). */
export function chatgptWindowsFromUsage(raw: unknown, now = Date.now()): PlanWindow[] {
  const limit = (raw as { rate_limit?: unknown } | null)?.rate_limit;
  if (!limit || typeof limit !== 'object') return [];
  const l = limit as Record<string, unknown>;
  const out: PlanWindow[] = [];
  for (const [key, fallback] of [
    ['primary_window', 'five_hour'],
    ['secondary_window', 'seven_day'],
  ] as const) {
    const w = l[key];
    if (!w || typeof w !== 'object') continue;
    const o = w as Record<string, unknown>;
    const seconds = num(o.limit_window_seconds);
    const parsed = window(
      o.used_percent,
      seconds === null ? null : seconds / 60,
      o.reset_at,
      o.reset_after_seconds,
      fallback,
      now,
    );
    if (parsed) out.push(parsed);
  }
  return out;
}

/** The windows of a response's `x-codex-primary-*` and `x-codex-secondary-*` headers. */
export function chatgptWindowsFromHeaders(
  headers: Record<string, string | undefined> | Headers,
  now = Date.now(),
): PlanWindow[] {
  const get = (name: string) =>
    headers instanceof Headers ? (headers.get(name) ?? undefined) : lowerGet(headers, name);
  const out: PlanWindow[] = [];
  for (const [side, fallback] of [
    ['primary', 'five_hour'],
    ['secondary', 'seven_day'],
  ] as const) {
    const w = window(
      get(`x-codex-${side}-used-percent`),
      get(`x-codex-${side}-window-minutes`),
      get(`x-codex-${side}-reset-at`),
      get(`x-codex-${side}-reset-after-seconds`),
      fallback,
      now,
    );
    if (w) out.push(w);
  }
  return out;
}

function lowerGet(headers: Record<string, string | undefined>, name: string): string | undefined {
  for (const [k, v] of Object.entries(headers)) if (k.toLowerCase() === name) return v;
  return undefined;
}

/** The account id the sign-in's token names, which the service wants beside the token; null if none. */
export function chatgptAccountId(token: string): string | null {
  try {
    const part = token.split('.')[1];
    if (!part) return null;
    const payload = JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as Record<string, unknown>;
    const auth = payload['https://api.openai.com/auth'] as { chatgpt_account_id?: unknown } | undefined;
    return typeof auth?.chatgpt_account_id === 'string' && auth.chatgpt_account_id
      ? auth.chatgpt_account_id
      : null;
  } catch {
    return null;
  }
}

/**
 * Asks the service for the plan's usage with the person's token; empty when it cannot say (the
 * token is not for this service, no answer in time, another shape). The token goes only into the
 * request's header, never into a message.
 */
export async function fetchChatgptWindows(
  token: string,
  fetchFn: typeof fetch = fetch,
  base = CHATGPT_BACKEND,
): Promise<PlanWindow[]> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: 'application/json' };
  const account = chatgptAccountId(token);
  if (account) headers['chatgpt-account-id'] = account;
  try {
    const res = await fetchFn(`${base}/wham/usage`, { headers, signal: AbortSignal.timeout(5000) });
    if (!res.ok) return [];
    return chatgptWindowsFromUsage(await res.json());
  } catch {
    return [];
  }
}
