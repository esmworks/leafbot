import { createHash } from 'node:crypto';
import {
  decodeFrame,
  encodeAck,
  encodeFrame,
  FRAME,
  MAX_FRAME_PAYLOAD,
  STREAM_WINDOW_LARGE,
  type FrameType,
} from '@leafbot/shared/tunnel';
import { describe, expect, it } from 'vitest';
import type { Channel } from './channel';
import { download, DownloadError, downloadBlob } from './download';
import { HttpStreams, TunnelIntegrityError, tunnelFetch } from './http';

// ---- A server end that speaks the frames, with the faults a connection can have ---------------

const FILE = new Uint8Array(3 * 1024 * 1024 + 123).map((_, i) => (i * 31 + (i >> 8)) & 255);
const sha = (b: Uint8Array) => new Uint8Array(createHash('sha256').update(b).digest());
const ETAG = '"v1"';

interface Faults {
  /** Break the first response after this many body bytes. */
  dropAfter?: number;
  /** Change one byte of the first response in flight, after its digest was taken. */
  corrupt?: boolean;
  /** The file is another version by the time the rest is asked for. */
  changedFile?: boolean;
}

function pair(): { client: Channel; server: Channel } {
  const make = (label: string) => {
    const message: ((d: string | Uint8Array) => void)[] = [];
    const close: (() => void)[] = [];
    let closed = false;
    const ch: Channel & { other?: Channel; deliver: (d: Uint8Array) => void; shut: () => void } = {
      label,
      bufferedAmount: 0,
      send(d) {
        if (closed) throw new Error('closed');
        const copy = typeof d === 'string' ? d : new Uint8Array(d);
        setImmediate(() => (ch.other as typeof ch).deliver(copy as Uint8Array));
      },
      close() {
        (ch.other as typeof ch).shut();
        ch.shut();
      },
      onMessage: (cb) => void message.push(cb),
      onClose: (cb) => void close.push(cb),
      onDrain: () => {},
      deliver: (d) => {
        if (!closed) for (const cb of message) cb(d);
      },
      shut: () => {
        if (closed) return;
        closed = true;
        for (const cb of close) cb();
      },
    };
    return ch;
  };
  const client = make('http');
  const server = make('http');
  client.other = server;
  server.other = client;
  return { client, server };
}

function fakeServer(
  ch: Channel,
  faults: Faults,
  log: { ranges: string[]; uploads: { length: number; ok: boolean }[] },
) {
  const out = (t: FrameType, id: number, p?: Uint8Array) => ch.send(encodeFrame(t, id, p));
  const uploads = new Map<number, { chunks: Uint8Array[]; digest: Uint8Array | null; ack: number }>();
  let firstDone = false;
  const sending = new Map<
    number,
    { at: number; end: number; total: number; inflight: number; stop: number; bad: boolean }
  >();
  const text = (o: unknown) => new TextEncoder().encode(JSON.stringify(o));

  function pump(id: number) {
    const s = sending.get(id);
    if (!s) return;
    while (s.at < s.end && s.inflight < STREAM_WINDOW_LARGE) {
      const n = Math.min(MAX_FRAME_PAYLOAD, s.end - s.at, s.stop - s.at);
      if (n <= 0) {
        sending.delete(id);
        return out(FRAME.RESET, id);
      }
      const part = FILE.slice(s.at, s.at + n);
      if (s.bad && s.at + n > 1_000_000 && s.at <= 1_000_000)
        part[1_000_000 - s.at] = ~part[1_000_000 - s.at]! & 0xff;
      out(FRAME.DATA, id, part);
      s.at += n;
      s.inflight += n;
    }
    if (s.at >= s.end) {
      sending.delete(id);
      out(FRAME.DIGEST, id, sha(FILE.subarray(s.end - s.total, s.end)));
      out(FRAME.END, id);
    }
  }

  ch.onMessage((m) => {
    const f = decodeFrame(m as Uint8Array);
    if (!f) return;
    if (f.type === FRAME.REQUEST) {
      const head = JSON.parse(new TextDecoder().decode(f.payload)) as {
        method: string;
        path: string;
        headers: Record<string, string>;
      };
      if (head.method === 'POST') return void uploads.set(f.stream, { chunks: [], digest: null, ack: 0 });
      const range = head.headers.range;
      if (range) log.ranges.push(range);
      const start = range ? Number(/bytes=(\d+)-/.exec(range)![1]) : 0;
      const tag = range && faults.changedFile ? '"v2"' : ETAG;
      const partial = !!range && head.headers['if-range'] === tag;
      const from = partial ? start : 0;
      const first = !firstDone;
      firstDone = true;
      const body = FILE.length - from;
      out(
        FRAME.RESPONSE,
        f.stream,
        text({
          status: partial ? 206 : 200,
          headers: {
            'content-length': String(body),
            'accept-ranges': 'bytes',
            etag: tag,
            ...(partial && { 'content-range': `bytes ${from}-${FILE.length - 1}/${FILE.length}` }),
          },
        }),
      );
      const s = {
        at: from,
        end: FILE.length,
        total: body,
        inflight: 0,
        stop: first && faults.dropAfter !== undefined ? from + faults.dropAfter : Infinity,
        bad: first && !!faults.corrupt,
      };
      sending.set(f.stream, s);
      return pump(f.stream);
    }
    const up = uploads.get(f.stream);
    if (f.type === FRAME.ACK) {
      const s = sending.get(f.stream);
      if (s) {
        s.inflight -= new DataView(f.payload.buffer, f.payload.byteOffset, 4).getUint32(0);
        pump(f.stream);
      }
    } else if (up && f.type === FRAME.DATA) {
      up.chunks.push(f.payload.slice());
      out(FRAME.ACK, f.stream, encodeAck(f.payload.byteLength));
    } else if (up && f.type === FRAME.DIGEST) up.digest = f.payload.slice();
    else if (up && f.type === FRAME.END) {
      const all = Buffer.concat(up.chunks);
      log.uploads.push({ length: all.length, ok: !!up.digest && Buffer.compare(sha(all), up.digest) === 0 });
      out(FRAME.RESPONSE, f.stream, text({ status: 200, headers: { 'content-type': 'application/json' } }));
      out(FRAME.DATA, f.stream, text({ length: all.length }));
      out(FRAME.DIGEST, f.stream, sha(text({ length: all.length })));
      out(FRAME.END, f.stream);
    }
  });
}

function setup(faults: Faults = {}) {
  const log = { ranges: [] as string[], uploads: [] as { length: number; ok: boolean }[] };
  const make = () => {
    const { client, server } = pair();
    fakeServer(server, faults, log);
    return new HttpStreams(client, STREAM_WINDOW_LARGE);
  };
  let http = make();
  const fetchPart = (path: string, init?: RequestInit) => tunnelFetch(async () => http, path, init);
  return { log, fetchPart, reconnect: () => (http = make()), http: () => http };
}

const now = () => Promise.resolve();

describe('bodies over the tunnel', () => {
  it('streams a multi-megabyte download whole, with progress, and checks its digest', async () => {
    const t = setup();
    const seen: number[] = [];
    const d = await download(t.fetchPart, '/f', { onProgress: (n) => seen.push(n) });
    expect(d.total).toBe(FILE.length);
    const blob = await downloadBlob(d);
    expect(Buffer.from(await blob.arrayBuffer()).equals(Buffer.from(FILE))).toBe(true);
    expect(seen.at(-1)).toBe(FILE.length);
    expect(seen.length).toBeGreaterThan(100);
  });

  it('fails a body that does not match its digest, and says why', async () => {
    const t = setup({ corrupt: true });
    const d = await download(t.fetchPart, '/f', { wait: now });
    await expect(downloadBlob(d)).rejects.toBeInstanceOf(TunnelIntegrityError);
    expect(t.log.ranges).toEqual([]);
  });

  it('asks for the rest from the last byte when the connection breaks, and finishes the file', async () => {
    const t = setup({ dropAfter: 1_500_000 });
    const d = await download(t.fetchPart, '/f', { wait: now });
    const blob = await downloadBlob(d);
    expect(blob.size).toBe(FILE.length);
    expect(Buffer.from(await blob.arrayBuffer()).equals(Buffer.from(FILE))).toBe(true);
    expect(t.log.ranges).toHaveLength(1);
    const from = Number(/bytes=(\d+)-/.exec(t.log.ranges[0]!)![1]);
    expect(from).toBeGreaterThan(0);
    expect(from).toBeLessThanOrEqual(1_500_000);
  });

  it('reaches a reconnected tunnel for the rest', async () => {
    const t = setup({ dropAfter: 400_000 });
    const d = await download(t.fetchPart, '/f', {
      wait: async () => {
        t.reconnect();
      },
    });
    expect((await downloadBlob(d)).size).toBe(FILE.length);
  });

  it('does not stitch two versions of a file together', async () => {
    const t = setup({ dropAfter: 400_000, changedFile: true });
    const d = await download(t.fetchPart, '/f', { wait: now });
    // The file changed while the connection was down: the server answers the rest with a whole file.
    await expect(downloadBlob(d)).rejects.toMatchObject({ message: 'file changed' });
  });

  it('gives up after its retries when the file cannot be resumed', async () => {
    const t = setup({ dropAfter: 400_000 });
    let calls = 0;
    const d = await download(
      (path, init) => {
        if (++calls > 1) return Promise.reject(new TypeError('offline'));
        return t.fetchPart(path, init);
      },
      '/f',
      { wait: now, retries: 3 },
    );
    await expect(downloadBlob(d)).rejects.toBeInstanceOf(DownloadError);
    expect(calls).toBe(4);
  });

  it('uploads a multi-megabyte file as a stream, reports progress and sends its digest', async () => {
    const t = setup();
    const file = new Blob([FILE]);
    const progress: number[] = [];
    const res = await t.fetchPart('/up', {
      method: 'POST',
      body: file,
      headers: { 'content-type': 'application/octet-stream' },
      onUpload: (n: number) => progress.push(n),
    } as RequestInit);
    expect(await res.json()).toEqual({ length: FILE.length });
    expect(t.log.uploads).toEqual([{ length: FILE.length, ok: true }]);
    expect(progress.at(-1)).toBe(FILE.length);
    expect(progress).toEqual([...progress].sort((a, b) => a - b));
  });
});
