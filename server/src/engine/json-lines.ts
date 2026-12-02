import type { Readable, Writable } from 'node:stream';

/** An error a JSON-RPC peer answered with, its code kept. */
export class RpcError extends Error {
  constructor(
    message: string,
    readonly code: number,
    readonly data?: unknown,
  ) {
    super(message);
  }
}

type Handlers = {
  /** A request from the other side; what it resolves to is the answer, what it throws an error. */
  request(method: string, params: unknown): Promise<unknown>;
  notification(method: string, params: unknown): void;
};

/**
 * JSON-RPC over a child process's standard streams, one JSON object per line. Lines split on LF
 * only: a reader that also splits on U+2028 and U+2029 would cut strings that hold them.
 * `jsonrpc` is sent only when the other side wants it; some tools speak the shape without it.
 */
export class JsonLines {
  private next = 1;
  private waiting = new Map<number | string, { resolve(v: unknown): void; reject(e: Error): void }>();
  private buffer = '';
  private ended: Error | null = null;
  /** Rejects once the other side's output ends. */
  readonly closed: Promise<never>;

  constructor(
    private input: Readable,
    private output: Writable,
    private handlers: Handlers,
    private o: { jsonrpc?: boolean } = {},
  ) {
    this.closed = new Promise<never>((_, reject) => {
      const end = () => {
        this.ended ??= new Error('closed');
        for (const w of this.waiting.values()) w.reject(this.ended);
        this.waiting.clear();
        reject(this.ended);
      };
      input.on('end', end);
      input.on('close', end);
      input.on('error', end);
      // A write to a process that already quit fails with EPIPE on its input stream: the same end,
      // and with no listener there it would bring the whole server down.
      output.on('error', end);
    });
    this.closed.catch(() => {});
    input.setEncoding('utf8');
    input.on('data', (chunk: string) => {
      this.buffer += chunk;
      let at: number;
      while ((at = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, at).replace(/\r$/, '');
        this.buffer = this.buffer.slice(at + 1);
        if (line.trim()) this.take(line);
      }
    });
  }

  private write(message: Record<string, unknown>) {
    if (this.ended) return;
    this.output.write(`${JSON.stringify(this.o.jsonrpc ? { jsonrpc: '2.0', ...message } : message)}\n`);
  }

  private take(line: string) {
    let m: Record<string, unknown>;
    try {
      m = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }
    const id = m.id as number | string | undefined;
    if (typeof m.method === 'string' && id !== undefined) {
      this.handlers.request(m.method, m.params).then(
        (result) => this.write({ id, result: result ?? null }),
        (err: unknown) => {
          const e = err as { message?: unknown; code?: unknown };
          this.write({
            id,
            error: {
              code: typeof e.code === 'number' ? e.code : -32603,
              message: typeof e.message === 'string' ? e.message : 'error',
            },
          });
        },
      );
      return;
    }
    if (typeof m.method === 'string') {
      this.handlers.notification(m.method, m.params);
      return;
    }
    if (id === undefined) return;
    const w = this.waiting.get(id);
    if (!w) return;
    this.waiting.delete(id);
    const error = m.error as { message?: unknown; code?: unknown; data?: unknown } | undefined;
    if (error)
      w.reject(
        new RpcError(
          typeof error.message === 'string' ? error.message : 'error',
          typeof error.code === 'number' ? error.code : -32603,
          error.data,
        ),
      );
    else w.resolve(m.result);
  }

  request<T = unknown>(method: string, params?: unknown): Promise<T> {
    if (this.ended) return Promise.reject(this.ended);
    const id = this.next++;
    return new Promise<T>((resolve, reject) => {
      this.waiting.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.write({ id, method, ...(params !== undefined && { params }) });
    });
  }

  notify(method: string, params?: unknown) {
    this.write({ method, ...(params !== undefined && { params }) });
  }
}
