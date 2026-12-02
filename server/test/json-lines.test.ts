import { PassThrough, Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { JsonLines } from '../src/engine/json-lines';

describe('JSON-RPC over a process’s streams', () => {
  it('a write to a process that already quit ends the talk instead of throwing', async () => {
    const input = new PassThrough();
    const output = new Writable({
      write(_chunk, _enc, done) {
        done(Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
      },
    });
    const rpc = new JsonLines(input, output, {
      request: async () => null,
      notification: () => {},
    });
    await expect(rpc.request('initialize')).rejects.toThrow();
    await expect(rpc.closed).rejects.toThrow();
    // Once ended, nothing more is written.
    await expect(rpc.request('again')).rejects.toThrow();
  });
});
