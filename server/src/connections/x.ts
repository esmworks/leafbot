import { open } from 'node:fs/promises';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { StoredConnectionTool } from '../db/schema';
import { fetchSignedIn, type ClientTarget } from './client';

/**
 * The X tools an X connection's MCP server does not list. Its own `media_upload` takes the file
 * as base64 text inside the call, which a bot cannot fill from a file in its folder, and it has
 * no way to upload a video for a post. The sign-in already holds `media.write`, so this server
 * reads the file from the bot's folder itself and uploads it through X's media API. Once the
 * server lists a tool by the same name, the added one goes and the server's is used.
 */
const X_MCP_HOST = 'api.x.com';
const MEDIA = 'https://api.x.com/2/media/upload';

/**
 * Each part of an upload. X takes up to 8 MB a part and advises 5 MB or less; a smaller part
 * also keeps the server's memory low while a long video goes.
 */
const SEGMENT_BYTES = 4 * 1024 * 1024;
/** How long a video may take on X's side before the bot is told to try again later. */
const MAX_PROCESSING_MS = 3 * 60_000;
/** How often a video's state is asked for when X does not say. */
const DEFAULT_CHECK_SECS = 2;

type Category = 'tweet_image' | 'tweet_gif' | 'tweet_video';

/** The kinds of file a post takes, by their first bytes, and X's limit on each. */
interface Kind {
  type: string;
  category: Category;
  maxBytes: number;
}
const MB = 1024 * 1024;
const IMAGE = 5 * MB;
const GIF = 15 * MB;
/** X allows far larger videos; past this a bot is surely sending the wrong file. */
const VIDEO = 512 * MB;

/** What a file is, by its first bytes rather than its name, which may not match. */
export function mediaKind(head: Buffer): Kind | null {
  const ascii = (from: number, to: number) => head.subarray(from, to).toString('latin1');
  if (
    head.length >= 8 &&
    head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  )
    return { type: 'image/png', category: 'tweet_image', maxBytes: IMAGE };
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff)
    return { type: 'image/jpeg', category: 'tweet_image', maxBytes: IMAGE };
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP')
    return { type: 'image/webp', category: 'tweet_image', maxBytes: IMAGE };
  if (ascii(0, 6) === 'GIF87a' || ascii(0, 6) === 'GIF89a')
    return { type: 'image/gif', category: 'tweet_gif', maxBytes: GIF };
  if (ascii(4, 8) === 'ftyp')
    return {
      type: ascii(8, 12) === 'qt  ' ? 'video/quicktime' : 'video/mp4',
      category: 'tweet_video',
      maxBytes: VIDEO,
    };
  return null;
}

// ---------------------------------------------------------------------------------------------
// Errors

/** X refused a call: its status and its own words. */
class XError extends Error {
  constructor(
    readonly status: number,
    readonly body: string,
  ) {
    super(`HTTP ${status}`);
  }
}

/** The input or the file cannot be uploaded; nothing was sent. */
class InputError extends Error {}

/** X refused one step of the upload; the step is named. */
class StepError extends Error {
  constructor(
    readonly step: string,
    readonly refusal: XError,
  ) {
    super(step);
  }
}

async function step<T>(name: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof XError) throw new StepError(name, err);
    throw err;
  }
}

// ---------------------------------------------------------------------------------------------
// The API

interface MediaData {
  id?: string;
  media_key?: string;
  processing_info?: { state?: string; check_after_secs?: number; progress_percent?: number };
}

async function call(
  target: ClientTarget,
  url: string,
  init: RequestInit,
  signal?: AbortSignal,
): Promise<MediaData> {
  const res = await fetchSignedIn(target, url, { ...init, ...(signal ? { signal } : {}) });
  const text = await res.text();
  if (!res.ok) throw new XError(res.status, text);
  try {
    return ((JSON.parse(text) as { data?: MediaData }).data ?? {}) as MediaData;
  } catch {
    return {};
  }
}

// ---------------------------------------------------------------------------------------------
// The tool

/** What the tool may use besides X. */
export interface XToolContext {
  /**
   * The file at a path the bot gave, in its own folder or its group's; throws, with words for the
   * bot, when the path leads anywhere else. Absent where there is no bot folder to read from.
   */
  openFile?: (path: string) => Promise<{ full: string }>;
  /** Waits between checks on a video; tests pass one that does not wait. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** The size of each part; tests pass a small one to see several parts go. */
  segmentBytes?: number;
}

const UploadInput = z.object({
  path: z.string().trim().min(1).max(2000),
});

const sleeping = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stop);
      resolve();
    }, ms);
    const stop = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    signal?.addEventListener('abort', stop, { once: true });
  });

async function uploadFile(
  target: ClientTarget,
  args: Record<string, unknown>,
  signal: AbortSignal | undefined,
  ctx: XToolContext,
): Promise<Record<string, unknown>> {
  const parsed = UploadInput.safeParse(args);
  if (!parsed.success) {
    throw new InputError(
      parsed.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; '),
    );
  }
  if (!ctx.openFile) throw new InputError('there is no folder to read the file from in this conversation');
  let full: string;
  try {
    ({ full } = await ctx.openFile(parsed.data.path));
  } catch (err) {
    throw new InputError(err instanceof Error ? err.message : String(err));
  }

  const file = await open(full, 'r');
  try {
    const { size } = await file.stat();
    const head = Buffer.alloc(16);
    const { bytesRead } = await file.read(head, 0, head.length, 0);
    const kind = mediaKind(head.subarray(0, bytesRead));
    if (!kind) {
      throw new InputError(
        'X takes a PNG, JPEG, WEBP or GIF picture, or an MP4 or MOV video; this file is none of them',
      );
    }
    if (size === 0) throw new InputError('the file is empty');
    if (size > kind.maxBytes) {
      throw new InputError(
        `the file is ${Math.ceil(size / MB)} MB; X takes a ${kind.type} of ${kind.maxBytes / MB} MB at most for a post`,
      );
    }

    const started = await step('starting the upload', () =>
      call(
        target,
        `${MEDIA}/initialize`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ media_type: kind.type, total_bytes: size, media_category: kind.category }),
        },
        signal,
      ),
    );
    const id = started.id;
    if (!id || !/^\d{1,19}$/.test(id)) throw new Error('X started the upload but gave no media id');

    const part = ctx.segmentBytes ?? SEGMENT_BYTES;
    const buf = Buffer.alloc(Math.min(part, size));
    let index = 0;
    for (let at = 0; at < size; at += part, index++) {
      const { bytesRead: n } = await file.read(buf, 0, Math.min(part, size - at), at);
      // A copy: the form is sent again as it is when the sign-in is renewed, and the buffer is reused.
      const form = new FormData();
      form.set('segment_index', String(index));
      form.set('media', new Blob([new Uint8Array(buf.subarray(0, n))], { type: kind.type }), 'media');
      await step(`sending part ${index + 1}`, () =>
        call(target, `${MEDIA}/${id}/append`, { method: 'POST', body: form }, signal),
      );
    }

    let done = await step('finishing the upload', () =>
      call(target, `${MEDIA}/${id}/finalize`, { method: 'POST' }, signal),
    );
    const sleep = ctx.sleep ?? sleeping;
    const until = Date.now() + MAX_PROCESSING_MS;
    // A picture is ready at once; a video is ready when X has processed it.
    while (done.processing_info && done.processing_info.state !== 'succeeded') {
      const state = done.processing_info.state;
      if (state === 'failed') {
        return {
          error: `X could not process the ${kind.type} (media id ${id}); it cannot be used in a post. Check that the video plays and is at least half a second long.`,
        };
      }
      if (Date.now() >= until) {
        return {
          media_id: id,
          state,
          note: 'X is still processing the video. Wait a minute and ask again before posting with this media_id; a post with it fails until processing ends.',
        };
      }
      const wait = Math.max(1, done.processing_info.check_after_secs ?? DEFAULT_CHECK_SECS);
      await sleep(Math.min(wait * 1000, until - Date.now()), signal);
      const status = await step('checking the upload', () =>
        call(target, `${MEDIA}?command=STATUS&media_id=${id}`, { method: 'GET' }, signal),
      );
      // An answer without processing_info is ready: the earlier state must not linger.
      done = { media_key: done.media_key, ...status };
    }

    return {
      media_id: id,
      ...((done.media_key ?? started.media_key) ? { media_key: done.media_key ?? started.media_key } : {}),
      media_type: kind.type,
      media_category: kind.category,
      size,
      note: 'Put media_id in media.media_ids when creating the post.',
    };
  } finally {
    await file.close();
  }
}

interface LocalTool {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  kind: 'read' | 'write';
  run: typeof uploadFile;
}

const TOOLS: LocalTool[] = [
  {
    name: 'media_upload_file',
    title: 'Upload media from a file',
    description:
      "Uploads a picture (PNG, JPEG, WEBP, GIF) or a video (MP4, MOV) from a file in this bot's folders to X and returns its media_id, for media.media_ids when creating a post. Give the file's `path`: relative to the conversation folder, or absolute inside the bot's own or its group's folders. The type is read from the file; a video is sent in parts and the tool waits until X has processed it. Limits: 5 MB a picture, 15 MB a GIF, 512 MB a video. Nothing is posted: only the upload is made.",
    inputSchema: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description:
            "The file's path, relative to the conversation folder or absolute inside the bot's folders.",
        },
      },
      required: ['path'],
      additionalProperties: false,
    },
    kind: 'write',
    run: uploadFile,
  },
];
const BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

// ---------------------------------------------------------------------------------------------
// Joining a connection

export function isXMcp(url: string): boolean {
  try {
    return new URL(url).hostname === X_MCP_HOST;
  } catch {
    return false;
  }
}

/**
 * The tools of a connection after a refresh: for X, this server's for each one the server does
 * not list. `kept` is the list before the refresh, whose switch on an added tool stays.
 */
export function withXTools(
  url: string,
  listed: StoredConnectionTool[],
  kept: StoredConnectionTool[],
): StoredConnectionTool[] {
  if (!isXMcp(url)) return listed;
  const own = new Set(listed.map((t) => t.name));
  const added = TOOLS.filter((t) => !own.has(t.name)).map((t): StoredConnectionTool => ({
    name: t.name,
    title: t.title,
    description: t.description,
    inputSchema: t.inputSchema,
    hinted: t.kind,
    kind: null,
    enabled: kept.find((k) => k.name === t.name && k.local === 'x')?.enabled ?? true,
    local: 'x',
  }));
  return [...listed, ...added];
}

/** Whether one of the tools this server adds for X only reads; null for a name it does not add. */
export function xToolKind(name: string): 'read' | 'write' | null {
  return BY_NAME.get(name)?.kind ?? null;
}

const fail = (text: string): CallToolResult => ({ isError: true, content: [{ type: 'text', text }] });

/**
 * Runs one of the tools this server adds for X. What X refuses comes back with its status, its
 * own words and the step it refused, so the bot can see why (a missing scope, a file X rejects).
 */
export async function runXTool(
  target: ClientTarget,
  name: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
  ctx: XToolContext = {},
): Promise<CallToolResult> {
  const tool = BY_NAME.get(name);
  if (!tool) return fail(`No such X tool: ${name}`);
  try {
    const out = await tool.run(target, args, signal, ctx);
    if (typeof out.error === 'string') return fail(out.error);
    return { content: [{ type: 'text', text: JSON.stringify(out) }] };
  } catch (err) {
    if (err instanceof InputError) return fail(`Nothing was uploaded: ${err.message}`);
    if (err instanceof StepError) {
      const x = err.refusal;
      return fail(
        `X refused ${err.step} (HTTP ${x.status}), so the upload did not finish: ${x.body.slice(0, 2000)}`,
      );
    }
    throw err;
  }
}
