import { PassThrough } from 'node:stream';
import { createInterface } from 'node:readline';
import { describe, expect, it } from 'vitest';
import { cuaClient, type CuaProcess } from './cua-client';

/** A fake driver on two pipes: `handler` answers each message the client writes. */
function fakeDriver(handler: (m: Record<string, unknown>) => Record<string, unknown> | null) {
  const toDriver = new PassThrough();
  const fromDriver = new PassThrough();
  const seen: Record<string, unknown>[] = [];
  createInterface({ input: toDriver }).on('line', (line) => {
    const m = JSON.parse(line) as Record<string, unknown>;
    seen.push(m);
    const answer = handler(m);
    if (answer) fromDriver.write(`${JSON.stringify({ jsonrpc: '2.0', id: m.id, ...answer })}\n`);
  });
  let killed = false;
  const process: CuaProcess = {
    stdin: toDriver,
    stdout: fromDriver,
    kill: () => {
      killed = true;
    },
    on: () => undefined,
  };
  return { process, seen, killed: () => killed };
}

describe('the driver over MCP', () => {
  it('starts with initialize, then calls tools and tidies the result', async () => {
    const d = fakeDriver((m) => {
      if (m.method === 'initialize') return { result: { protocolVersion: '2025-06-18' } };
      if (m.method === 'tools/call')
        return {
          result: {
            content: [
              { type: 'text', text: 'hello' },
              { type: 'image', data: 'AAAA', mimeType: 'image/png' },
            ],
            structuredContent: { width: 3 },
          },
        };
      return null;
    });
    const client = cuaClient({ start: () => d.process });
    const r = await client.call('get_screen_size', { session: 's' });
    expect(r).toEqual({
      structured: { width: 3 },
      text: 'hello',
      images: [{ data: 'AAAA', mimeType: 'image/png' }],
      isError: false,
    });
    expect(d.seen.map((m) => m.method)).toEqual(['initialize', 'notifications/initialized', 'tools/call']);
    expect(d.seen[2]).toMatchObject({ params: { name: 'get_screen_size', arguments: { session: 's' } } });
  });

  it('starts only once for many calls', async () => {
    let starts = 0;
    const d = fakeDriver((m) =>
      m.method === 'initialize'
        ? { result: {} }
        : m.method === 'tools/call'
          ? { result: { content: [] } }
          : null,
    );
    const client = cuaClient({
      start: () => {
        starts++;
        return d.process;
      },
    });
    await client.call('a', {});
    await client.call('b', {});
    expect(starts).toBe(1);
  });

  it('reports a tool error as an error result with its text', async () => {
    const d = fakeDriver((m) =>
      m.method === 'initialize'
        ? { result: {} }
        : { result: { isError: true, content: [{ type: 'text', text: 'stale_element_token' }] } },
    );
    const r = await cuaClient({ start: () => d.process }).call('click', {});
    expect(r).toMatchObject({ isError: true, text: 'stale_element_token' });
  });

  it('gives up on a driver that never answers, and stops it', async () => {
    const d = fakeDriver(() => null);
    const client = cuaClient({ start: () => d.process, timeoutMs: 20 });
    const r = await client.call('click', {});
    expect(r.isError).toBe(true);
    expect(d.killed()).toBe(true);
  });
});
