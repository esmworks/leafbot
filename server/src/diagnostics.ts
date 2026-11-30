import type { DatabaseSize, Diagnostics, FailureKind } from '@leafbot/shared';

/**
 * The diagnostics a person attaches to a bug report. It is built only from counts, versions, states
 * and booleans the server already holds, and `scrub` then removes any string that still looks like
 * something private, so a field added later by mistake cannot carry a path or an address out.
 */

/** What the server gathered; every field is already an aggregate, an enum or a number. */
export type DiagnosticsInput = Omit<Diagnostics, 'format' | 'scrubbed'>;

const MB = 1024 * 1024;

export function sizeClass(bytes: number | null): DatabaseSize {
  if (bytes === null || !Number.isFinite(bytes)) return 'unknown';
  if (bytes < 10 * MB) return 'under-10mb';
  if (bytes < 100 * MB) return '10-100mb';
  if (bytes < 1024 * MB) return '100mb-1gb';
  return 'over-1gb';
}

/** Sorts a failed turn's text into a kind; only the kind is kept. */
export function failureKind(text: string | null): FailureKind {
  const s = (text ?? '').toLowerCase();
  if (/usage limit|rate.?limit|too many requests|\b429\b|quota|kullanım sınırı/.test(s)) return 'usage-limit';
  if (/sign.?in|signed out|logged.?out|unauthori[sz]ed|\b401\b|oturum|giriş|credit|api key/.test(s))
    return 'signed-out';
  if (/stall|no output|yanıt vermedi|takıldı/.test(s)) return 'stalled';
  if (/timed? ?out|timeout|zaman aşımı/.test(s)) return 'timeout';
  if (/network|econn|enotfound|fetch failed|socket|dns/.test(s)) return 'network';
  if (/tool|araç/.test(s)) return 'tool';
  return 'other';
}

const PATH = /[\\/]|^~|[A-Za-z]:/;
const URL_LIKE = /[a-z][a-z0-9+.-]*:\/\/|\bwww\.|[a-z0-9]\.[a-z]{2,}\b/i;
const EMAIL = /@/;
const IPV4 = /\b\d{1,3}(?:\.\d{1,3}){3}\b/;
const IPV6 = /(?:\b[0-9a-f]{1,4}:){3,7}[0-9a-f]{0,4}\b|::/i;
const SECRET = /[A-Za-z0-9_+=-]{24,}|\b(?:sk|pk|ghp|gho|xox[a-z]|AKIA)[-_]?[A-Za-z0-9_-]{8,}/;

/** Whether a string looks like a path, address, email, machine address or a secret. */
export function looksPrivate(s: string): boolean {
  return [PATH, URL_LIKE, EMAIL, IPV4, IPV6, SECRET].some((re) => re.test(s));
}

const REMOVED = '[removed]';

/**
 * Walks every string and every key of a value and replaces the ones that look private. Returns the
 * cleaned copy and how many were replaced.
 */
export function scrub<T>(value: T): { value: T; removed: number } {
  let removed = 0;
  const clean = (v: unknown): unknown => {
    if (typeof v === 'string') {
      if (!looksPrivate(v)) return v;
      removed++;
      return REMOVED;
    }
    if (Array.isArray(v)) return v.map(clean);
    if (v && typeof v === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v)) {
        let key = k;
        if (looksPrivate(k)) {
          removed++;
          key = `${REMOVED}-${Object.keys(out).length}`;
        }
        out[key] = clean(x);
      }
      return out;
    }
    return v;
  };
  return { value: clean(value) as T, removed };
}

export function buildDiagnostics(input: DiagnosticsInput): Diagnostics {
  const { value, removed } = scrub(input);
  return { format: 1, ...value, scrubbed: removed };
}
