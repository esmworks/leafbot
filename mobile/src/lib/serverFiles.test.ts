import { beforeEach, describe, expect, it, vi } from 'vitest';

const { disk, serverFetch } = vi.hoisted(() => ({
  disk: new Map<string, string | Uint8Array>(),
  serverFetch: vi.fn(),
}));

vi.mock('./connection', () => ({ serverFetch }));
vi.mock('expo-file-system', () => {
  const join = (parts: unknown[]) =>
    parts.map((p) => (typeof p === 'string' ? p : (p as { uri: string }).uri)).join('/');
  class Directory {
    uri: string;
    constructor(...parts: unknown[]) {
      this.uri = join(parts);
    }
    get exists() {
      return [...disk.keys()].some((k) => k.startsWith(`${this.uri}/`));
    }
    create() {}
    delete() {
      for (const k of [...disk.keys()]) if (k.startsWith(`${this.uri}/`)) disk.delete(k);
    }
  }
  class File {
    uri: string;
    constructor(...parts: unknown[]) {
      this.uri = join(parts);
    }
    get exists() {
      return disk.has(this.uri);
    }
    create() {
      disk.set(this.uri, '');
    }
    async write(v: string | Uint8Array) {
      disk.set(this.uri, v);
    }
    async text() {
      return String(disk.get(this.uri));
    }
    delete() {
      disk.delete(this.uri);
    }
  }
  return { Directory, File, Paths: { cache: 'cache' } };
});

const { saveServerFile } = await import('./serverFiles');

const PATH = '/api/bots/b1/library/file?path=notes%2Fplan.txt&inline=1';
const bytes = (text: string) => new TextEncoder().encode(text);

function answer(status: number, body = '', etag?: string) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(etag ? { etag } : {}),
    bytes: vi.fn(async () => bytes(body)),
    text: async () => body,
    cancel: vi.fn(),
  };
}
const sentTag = (call: number) =>
  (serverFetch.mock.calls[call]![1] as { headers?: Record<string, string> }).headers?.['if-none-match'];

describe('saveServerFile', () => {
  beforeEach(() => {
    disk.clear();
    serverFetch.mockReset();
  });

  it('asks about the copy it has and keeps it while the server says it is the same', async () => {
    serverFetch.mockResolvedValueOnce(answer(200, 'first', '"v1"'));
    const uri = await saveServerFile(PATH);
    const unchanged = answer(304);
    serverFetch.mockResolvedValueOnce(unchanged);
    expect(await saveServerFile(PATH)).toBe(uri);
    expect(sentTag(0)).toBeUndefined();
    expect(sentTag(1)).toBe('"v1"');
    expect(unchanged.bytes).not.toHaveBeenCalled();
    expect(new TextDecoder().decode(disk.get(uri) as Uint8Array)).toBe('first');
  });

  it('takes the new file and its tag when the server has another version', async () => {
    serverFetch.mockResolvedValueOnce(answer(200, 'first', '"v1"'));
    const uri = await saveServerFile(PATH);
    serverFetch.mockResolvedValueOnce(answer(200, 'second', '"v2"'));
    await saveServerFile(PATH);
    serverFetch.mockResolvedValueOnce(answer(304));
    await saveServerFile(PATH);
    expect(sentTag(2)).toBe('"v2"');
    expect(new TextDecoder().decode(disk.get(uri) as Uint8Array)).toBe('second');
  });

  it('never takes the tag of the same path kept under another name', async () => {
    serverFetch.mockResolvedValueOnce(answer(200, 'old', '"v1"'));
    await saveServerFile(PATH);
    serverFetch.mockResolvedValueOnce(answer(200, 'new', '"v2"'));
    await saveServerFile(PATH, 'Plan to share.txt');
    serverFetch.mockResolvedValueOnce(answer(200, 'new', '"v2"'));
    await saveServerFile(PATH);
    expect(sentTag(1)).toBeUndefined();
    expect(sentTag(2)).toBe('"v1"');
  });

  it('keeps no tag without an etag, so the next look reads the whole file', async () => {
    serverFetch.mockResolvedValueOnce(answer(200, 'first'));
    await saveServerFile(PATH);
    serverFetch.mockResolvedValueOnce(answer(200, 'first'));
    await saveServerFile(PATH);
    expect(sentTag(1)).toBeUndefined();
  });
});
