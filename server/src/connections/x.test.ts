import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { StoredConnectionTool } from '../db/schema';

const fetchSignedIn = vi.fn();
vi.mock('./client', () => ({ fetchSignedIn: (...a: unknown[]) => fetchSignedIn(...a) }));

const { mediaKind, runXTool, withXTools } = await import('./x');
const { toolKind } = await import('./gmail');

const X = 'https://api.x.com/mcp';
const MEDIA = 'https://api.x.com/2/media/upload';
const target = {} as never;
const dir = mkdtempSync(join(tmpdir(), 'x-media-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => fetchSignedIn.mockReset());

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(200, 1),
]);
/** The start of an MP4 (an `ftyp` box) and some bytes after it, enough for several small parts. */
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), Buffer.alloc(1000, 2)]);
const file = (name: string, data: Buffer) => {
  const p = join(dir, name);
  writeFileSync(p, data);
  return p;
};
const pngPath = file('poster.png', PNG);
const mp4Path = file('clip.mp4', MP4);
const textPath = file('notes.txt', Buffer.from('hello'));

type Call = { method: string; url: string; json?: unknown; segment?: string; bytes?: number };

/** X's media API answering from a list per `METHOD path`, in turn; records what it was asked. */
function x(routes: Record<string, unknown[]>) {
  const calls: Call[] = [];
  fetchSignedIn.mockImplementation(async (_t: unknown, url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    const call: Call = { method, url };
    if (typeof init.body === 'string') call.json = JSON.parse(init.body);
    if (init.body instanceof FormData) {
      call.segment = String(init.body.get('segment_index'));
      call.bytes = (init.body.get('media') as Blob).size;
    }
    calls.push(call);
    const key = `${method} ${url
      .replace(MEDIA, '')
      .replace(/\/\d+\//, '/ID/')
      .replace(/media_id=\d+/, 'media_id=ID')}`;
    const list = routes[key];
    const v = list?.length ? (list.length > 1 ? list.shift() : list[0]) : undefined;
    if (v === undefined) return new Response(`no route ${key}`, { status: 404 });
    if (v instanceof Response) return v;
    return new Response(JSON.stringify({ data: v }));
  });
  return calls;
}

const open = async (path: string) => ({ full: path });
const ctx = { openFile: open, sleep: vi.fn(async () => {}), segmentBytes: 400 };
const textOf = (r: Awaited<ReturnType<typeof runXTool>>) => (r.content as { text: string }[])[0]!.text;
const started = { id: '1880028106020515840', media_key: '13_1880028106020515840' };

describe('mediaKind', () => {
  it('reads the kind from the first bytes, not the name', () => {
    expect(mediaKind(PNG)?.category).toBe('tweet_image');
    expect(mediaKind(MP4)).toMatchObject({ type: 'video/mp4', category: 'tweet_video' });
    expect(mediaKind(Buffer.from('GIF89a......'))?.category).toBe('tweet_gif');
    expect(mediaKind(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))?.type).toBe('image/jpeg');
    expect(mediaKind(Buffer.from('hello world!'))).toBeNull();
  });
});

describe('media_upload_file', () => {
  it('uploads a PNG from its path and gives its media_id', async () => {
    const calls = x({
      'POST /initialize': [started],
      'POST /ID/append': [{ expires_at: 1 }],
      'POST /ID/finalize': [{ ...started, size: PNG.length }],
    });
    const r = await runXTool(target, 'media_upload_file', { path: pngPath }, undefined, ctx);
    expect(r.isError).toBeFalsy();
    expect(JSON.parse(textOf(r))).toMatchObject({
      media_id: started.id,
      media_category: 'tweet_image',
      media_type: 'image/png',
    });
    expect(calls[0]!.json).toEqual({
      media_type: 'image/png',
      total_bytes: PNG.length,
      media_category: 'tweet_image',
    });
    expect(calls.filter((c) => c.url.endsWith('/append'))).toHaveLength(1);
  });

  it('sends a video in parts and waits until X has processed it', async () => {
    const calls = x({
      'POST /initialize': [started],
      'POST /ID/append': [{ expires_at: 1 }],
      'POST /ID/finalize': [{ ...started, processing_info: { state: 'pending', check_after_secs: 1 } }],
      'GET ?command=STATUS&media_id=ID': [
        {
          id: started.id,
          processing_info: { state: 'in_progress', check_after_secs: 1, progress_percent: 50 },
        },
        { id: started.id, processing_info: { state: 'succeeded', progress_percent: 100 } },
      ],
    });
    const r = await runXTool(target, 'media_upload_file', { path: mp4Path }, undefined, ctx);
    expect(r.isError).toBeFalsy();
    expect(JSON.parse(textOf(r))).toMatchObject({ media_id: started.id, media_category: 'tweet_video' });
    expect(calls[0]!.json).toMatchObject({ media_type: 'video/mp4', total_bytes: MP4.length });
    const parts = calls.filter((c) => c.url.endsWith('/append'));
    expect(parts.map((p) => p.segment)).toEqual(['0', '1', '2']);
    expect(parts.reduce((n, p) => n + p.bytes!, 0)).toBe(MP4.length);
    expect(calls.filter((c) => c.method === 'GET')).toHaveLength(2);
  });

  it('says so when X cannot process the video', async () => {
    x({
      'POST /initialize': [started],
      'POST /ID/append': [{}],
      'POST /ID/finalize': [{ ...started, processing_info: { state: 'failed' } }],
    });
    const r = await runXTool(target, 'media_upload_file', { path: mp4Path }, undefined, ctx);
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/could not process/);
  });

  it("names the step X refused, with X's words", async () => {
    x({ 'POST /initialize': [new Response('{"title":"Forbidden"}', { status: 403 })] });
    const r = await runXTool(target, 'media_upload_file', { path: pngPath }, undefined, ctx);
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/starting the upload \(HTTP 403\).*Forbidden/);
  });

  it('refuses a path the folder check refuses, before anything is sent', async () => {
    const refuse = async () => {
      throw new Error('This path is outside the working folders: ../x');
    };
    const r = await runXTool(target, 'media_upload_file', { path: '../x' }, undefined, { openFile: refuse });
    expect(textOf(r)).toMatch(/Nothing was uploaded: This path is outside/);
    expect(fetchSignedIn).not.toHaveBeenCalled();
  });

  it('refuses a file that is no picture or video, before anything is sent', async () => {
    const r = await runXTool(target, 'media_upload_file', { path: textPath }, undefined, ctx);
    expect(textOf(r)).toMatch(/Nothing was uploaded: X takes/);
    expect(fetchSignedIn).not.toHaveBeenCalled();
  });
});

describe('joining an X connection', () => {
  const tool = (name: string, extra: Partial<StoredConnectionTool> = {}): StoredConnectionTool => ({
    name,
    title: null,
    description: '',
    inputSchema: { type: 'object' },
    hinted: 'write',
    kind: null,
    enabled: true,
    ...extra,
  });

  it('adds the upload tool to X alone, keeping its switch', () => {
    expect(withXTools('https://example.com/mcp', [tool('media_upload')], [])).toHaveLength(1);
    const added = withXTools(
      X,
      [tool('media_upload')],
      [tool('media_upload_file', { local: 'x', enabled: false })],
    );
    expect(added.map((t) => [t.name, t.local, t.enabled])).toEqual([
      ['media_upload', undefined, true],
      ['media_upload_file', 'x', false],
    ]);
  });

  it('leaves it out once X lists one by that name', () => {
    expect(withXTools(X, [tool('media_upload_file')], []).filter((t) => t.local)).toEqual([]);
  });

  it('counts the upload as a change whatever the person set', () => {
    expect(toolKind({ name: 'media_upload_file', local: 'x', kind: 'read', hinted: 'write' })).toBe('write');
  });
});
