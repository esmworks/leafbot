/**
 * A file from the server that survives the connection dropping partway. The body is read as a
 * stream with its progress reported; when the connection breaks (or the tunnel is replaced by a
 * reconnect), the rest is asked for with a `Range` from the last byte received instead of starting
 * over. A body that arrives whole but fails its SHA-256 check is not retried: the error says so.
 */
import { TunnelIntegrityError } from './http';

export interface DownloadOptions {
  signal?: AbortSignal | undefined;
  /** Bytes received so far and the file's size when the server said it. */
  onProgress?: ((received: number, total: number | null) => void) | undefined;
  /** How many times in a row a broken connection is asked again before giving up. */
  retries?: number;
  /** Waits between those tries; given the try number from 1. Tests pass a short one. */
  wait?: (attempt: number) => Promise<void>;
  /** Extra request headers (the page's language, say). */
  headers?: Record<string, string>;
}

export interface Download {
  headers: Headers;
  /** The file's whole size, from the first answer; null when the server did not say. */
  total: number | null;
  /** The file's bytes in order, however many connections it took. */
  body: ReadableStream<Uint8Array>;
}

/** The download could not be finished: the server refused it, or every retry failed. */
export class DownloadError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

type Fetch = (path: string, init?: RequestInit) => Promise<Response>;

const DEFAULT_RETRIES = 5;
const backoff = (attempt: number) =>
  new Promise<void>((r) => setTimeout(r, Math.min(8000, 500 * 2 ** (attempt - 1))));

function contentRange(h: Headers): { start: number; total: number | null } | null {
  const m = /^bytes (\d+)-\d+\/(\d+|\*)$/.exec(h.get('content-range') ?? '');
  return m ? { start: Number(m[1]), total: m[2] === '*' ? null : Number(m[2]) } : null;
}

/**
 * Starts a download. `fetchPart` is asked afresh for every try, so a page that reconnects its
 * tunnel in between reaches the new one. Resolves once the first answer is in; rejects with
 * {@link DownloadError} when the server refuses it.
 */
export async function download(
  fetchPart: Fetch,
  path: string,
  opts: DownloadOptions = {},
): Promise<Download> {
  const retries = opts.retries ?? DEFAULT_RETRIES;
  const wait = opts.wait ?? backoff;
  const signal = opts.signal ? { signal: opts.signal } : {};
  const first = await fetchPart(path, { headers: opts.headers ?? {}, ...signal });
  if (!first.ok || !first.body) throw new DownloadError(`status ${first.status}`, first.status);
  const length = first.headers.get('content-length');
  const total = length !== null && Number.isFinite(Number(length)) ? Number(length) : null;
  // Asking for the rest is only safe when the file is known to be the same one.
  const validator = first.headers.get('etag');
  const resumable = first.headers.get('accept-ranges') === 'bytes' && total !== null && validator !== null;

  let reader = first.body.getReader();
  let received = 0;
  let failures = 0;

  async function reconnect(cause: unknown): Promise<void> {
    if (cause instanceof TunnelIntegrityError || opts.signal?.aborted) throw cause;
    if (!resumable) throw new DownloadError('connection lost');
    for (;;) {
      if (++failures > retries) throw new DownloadError('connection lost');
      await wait(failures);
      if (opts.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      let res: Response;
      try {
        res = await fetchPart(path, {
          headers: { ...opts.headers, range: `bytes=${received}-`, 'if-range': validator! },
          ...signal,
        });
      } catch (err) {
        if (opts.signal?.aborted) throw err;
        continue;
      }
      const range = contentRange(res.headers);
      // Anything but the bytes from where we stopped of the same file means it changed or the
      // server cannot resume: stitching would corrupt it.
      if (res.status !== 206 || !range || range.start !== received || range.total !== total || !res.body) {
        void res.body?.cancel();
        if (res.status >= 500) continue;
        throw new DownloadError('file changed', res.status);
      }
      reader = res.body.getReader();
      return;
    }
  }

  const body = new ReadableStream<Uint8Array>(
    {
      async pull(c) {
        for (;;) {
          try {
            const r = await reader.read();
            if (r.done) {
              // A body that ended short of the size the server gave is a dropped connection too.
              if (total !== null && received < total) throw new TypeError('short');
              c.close();
              return;
            }
            received += r.value.byteLength;
            failures = 0;
            opts.onProgress?.(received, total);
            c.enqueue(r.value);
            return;
          } catch (err) {
            if (opts.signal?.aborted) throw err;
            await reconnect(err);
          }
        }
      },
      cancel: (reason) => reader.cancel(reason),
    },
    { highWaterMark: 0 },
  );
  opts.onProgress?.(0, total);
  return { headers: first.headers, total, body };
}

/** Reads a whole download into one Blob, whose pieces the browser may keep out of the page's memory. */
export async function downloadBlob(d: Download, type = 'application/octet-stream'): Promise<Blob> {
  const parts: Uint8Array<ArrayBuffer>[] = [];
  const reader = d.body.getReader();
  for (;;) {
    const r = await reader.read();
    if (r.done) break;
    parts.push(r.value as Uint8Array<ArrayBuffer>);
  }
  return new Blob(parts, { type });
}
