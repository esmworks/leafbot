/**
 * A client of the cua-driver's MCP server over its standard input and output: JSON-RPC messages,
 * one to a line. The driver on Linux runs its whole runtime inside this process and ends when its
 * input does, so one process serves all the steps of a use, and the element tokens it gives out
 * live as long as it (or its idle session, which the helper treats as a stale id) does.
 */
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import type { Cua, CuaResult } from './linux-computer';

/** The two ends of a started driver; what `spawn` gives, and what a test supplies in its place. */
export interface CuaProcess {
  stdin: Writable;
  stdout: Readable;
  kill(): void;
  on(event: 'exit' | 'error', listener: () => void): unknown;
}

export interface CuaClientOptions {
  start: () => CuaProcess;
  /** The longest one call may take; the helper answers `failed` after it, within the app's own limit. */
  timeoutMs?: number;
}

/** The MCP revision this helper speaks. */
const PROTOCOL = '2025-06-18';

export function cuaClient(o: CuaClientOptions): Cua & { close(): void } {
  const timeoutMs = o.timeoutMs ?? 25_000;
  let child: CuaProcess | null = null;
  let ready: Promise<CuaProcess> | null = null;
  let next = 1;
  const waiting = new Map<number, (message: Record<string, unknown>) => void>();

  const send = (c: CuaProcess, message: Record<string, unknown>) =>
    c.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);

  const request = (c: CuaProcess, method: string, params: unknown) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      const id = next++;
      const timer = setTimeout(() => {
        waiting.delete(id);
        reject(new Error('timeout'));
      }, timeoutMs);
      waiting.set(id, (m) => {
        clearTimeout(timer);
        resolve(m);
      });
      send(c, { id, method, params });
    });

  const closeChild = () => {
    child?.kill();
    child = null;
    ready = null;
  };

  const connect = async (): Promise<CuaProcess> => {
    const c = o.start();
    child = c;
    createInterface({ input: c.stdout }).on('line', (line) => {
      try {
        const m = JSON.parse(line) as Record<string, unknown>;
        const done = typeof m.id === 'number' ? waiting.get(m.id) : undefined;
        if (done) {
          waiting.delete(m.id as number);
          done(m);
        }
      } catch {
        // A line that is not a message (a log) is ignored.
      }
    });
    const gone = () => {
      for (const done of waiting.values()) done({ error: { message: 'driver ended' } });
      waiting.clear();
      if (child === c) {
        child = null;
        ready = null;
      }
    };
    c.on('exit', gone);
    c.on('error', gone);
    c.stdin.on('error', gone);
    const init = await request(c, 'initialize', {
      protocolVersion: PROTOCOL,
      capabilities: {},
      clientInfo: { name: 'leafbot-person-computer', version: '1' },
    });
    if (init.error) throw new Error('initialize failed');
    send(c, { method: 'notifications/initialized' });
    return c;
  };

  return {
    async call(tool, args): Promise<CuaResult> {
      const failed: CuaResult = { structured: null, text: '', images: [], isError: true };
      try {
        ready ??= connect();
        const c = await ready;
        const m = await request(c, 'tools/call', { name: tool, arguments: args });
        if (m.error || !m.result || typeof m.result !== 'object') {
          return { ...failed, text: String((m.error as { message?: unknown } | undefined)?.message ?? '') };
        }
        const r = m.result as { content?: unknown; structuredContent?: unknown; isError?: unknown };
        const text: string[] = [];
        const images: CuaResult['images'] = [];
        for (const part of Array.isArray(r.content) ? r.content : []) {
          if (!part || typeof part !== 'object') continue;
          const p = part as Record<string, unknown>;
          if (p.type === 'text' && typeof p.text === 'string') text.push(p.text);
          if (p.type === 'image' && typeof p.data === 'string') {
            images.push({
              data: p.data,
              mimeType: typeof p.mimeType === 'string' ? p.mimeType : 'image/png',
            });
          }
        }
        return {
          structured: r.structuredContent ?? null,
          text: text.join('\n'),
          images,
          isError: r.isError === true,
        };
      } catch (err) {
        // A driver that hung or never started is started again by the next call.
        closeChild();
        return { ...failed, text: (err as Error).message };
      }
    },
    close: closeChild,
  };
}

/** Starts the driver at `file` as an MCP server on its standard input and output. */
export function spawnCua(file: string): CuaProcess {
  return spawn(file, ['mcp'], { stdio: ['pipe', 'pipe', 'ignore'] }) as unknown as CuaProcess;
}
