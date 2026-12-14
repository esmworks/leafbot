import type SharpModule from 'sharp';
import type { ToolImage, ToolResult } from './types';

/**
 * The longest side a picture keeps when it goes to a model. Models see little more detail above
 * it, while each extra pixel costs tokens, and some providers refuse much larger pictures.
 */
export const IMAGE_MAX_SIDE = 1568;
/** A picture at or under this many bytes and side goes as it is. */
const SMALL_BYTES = 1024 * 1024;

type Sharp = typeof SharpModule;
let loaded: Promise<Sharp | null> | null = null;

/** The image library, loaded once; null where it cannot load, and pictures then go as they are. */
export function library(): Promise<Sharp | null> {
  loaded ??= import('sharp')
    .then((m) => m.default)
    .catch((err: unknown) => {
      console.warn(`Pictures go to models at full size: ${String(err)}`);
      return null;
    });
  return loaded;
}

/** Whether pictures can be made smaller here; without the library they go at full size. */
export async function canFitImages(): Promise<boolean> {
  return (await library()) !== null;
}

/**
 * A picture made small enough for a model: no side over {@link IMAGE_MAX_SIDE}, a photo as JPEG.
 * A small picture, an animation and one the library cannot read are returned unchanged.
 */
export async function fitImage(image: ToolImage): Promise<ToolImage> {
  if (image.mimeType === 'image/gif') return image;
  const sharp = await library();
  if (!sharp) return image;
  try {
    const input = Buffer.from(image.data, 'base64');
    const meta = await sharp(input).metadata();
    const side = Math.max(meta.width ?? 0, meta.height ?? 0);
    if (!side || (side <= IMAGE_MAX_SIDE && input.length <= SMALL_BYTES)) return image;
    const resized = sharp(input)
      .rotate()
      .resize({ width: IMAGE_MAX_SIDE, height: IMAGE_MAX_SIDE, fit: 'inside', withoutEnlargement: true });
    // A screenshot with sharp edges stays PNG while that keeps it small; a photo goes as JPEG.
    if (image.mimeType === 'image/png') {
      const png = await resized.clone().png({ compressionLevel: 9 }).toBuffer();
      if (png.length <= SMALL_BYTES * 1.5) return { data: png.toString('base64'), mimeType: 'image/png' };
    }
    const jpeg = await resized.flatten({ background: '#ffffff' }).jpeg({ quality: 82 }).toBuffer();
    return jpeg.length < input.length ? { data: jpeg.toString('base64'), mimeType: 'image/jpeg' } : image;
  } catch {
    return image;
  }
}

/** The longest side of a picture's small copy in a conversation: twice what it is shown at. */
export const THUMB_SIDE = 512;
/** A picture under this size is sent whole: making a copy would save little. */
const THUMB_WORTH_BYTES = 200 * 1024;

/**
 * A small WebP copy of a picture for showing in a conversation, so a phone on a joined server does
 * not download every photo at full size. Null when the picture is small already, an animation, or
 * cannot be read here; the caller then sends the file itself.
 */
export async function thumbnail(input: Buffer): Promise<Buffer | null> {
  if (input.length <= THUMB_WORTH_BYTES) return null;
  const sharp = await library();
  if (!sharp) return null;
  try {
    const meta = await sharp(input).metadata();
    if ((meta.pages ?? 1) > 1) return null;
    return await sharp(input)
      .rotate()
      .resize({ width: THUMB_SIDE, height: THUMB_SIDE, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 78 })
      .toBuffer();
  } catch {
    return null;
  }
}

/** How much the copies made for conversations may take in memory, newest kept. */
const KEPT_THUMBS_BYTES = 32 * 1024 * 1024;
const keptThumbs = new Map<string, Buffer>();
let keptThumbsBytes = 0;

/**
 * `thumbnail`, kept in memory under `key` (the file and its version), so the pictures of a
 * conversation opened again on another device are not read and resized again. Null as for
 * `thumbnail`; that answer is not kept, since the file itself is sent then.
 */
export async function keptThumbnail(key: string, read: () => Promise<Buffer>): Promise<Buffer | null> {
  const kept = keptThumbs.get(key);
  if (kept) {
    keptThumbs.delete(key);
    keptThumbs.set(key, kept);
    return kept;
  }
  const small = await thumbnail(await read());
  if (!small || small.length > KEPT_THUMBS_BYTES) return small;
  // Two devices asking at once both make the copy; it is counted once.
  keptThumbsBytes += small.length - (keptThumbs.get(key)?.length ?? 0);
  keptThumbs.delete(key);
  keptThumbs.set(key, small);
  for (const [oldest, copy] of keptThumbs) {
    if (keptThumbsBytes <= KEPT_THUMBS_BYTES) break;
    keptThumbs.delete(oldest);
    keptThumbsBytes -= copy.length;
  }
  return small;
}

/**
 * A screenshot of a desktop for the model as JPEG: it is a photo of a screen, and a PNG of one
 * costs several times the bytes for no more that the model can read. The size is kept exactly,
 * because the bot clicks by coordinates in this picture. Where the library cannot load, or
 * cannot read it, it goes as the PNG it was.
 */
export async function screenshotImage(
  data: string,
  mimeType: 'image/png' | 'image/jpeg' = 'image/png',
): Promise<ToolImage> {
  const png: ToolImage = { data, mimeType };
  // A picture that is JPEG already is sent as it is.
  if (mimeType === 'image/jpeg') return png;
  const sharp = await library();
  if (!sharp) return png;
  try {
    const jpeg = await sharp(Buffer.from(data, 'base64'))
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 80 })
      .toBuffer();
    return { data: jpeg.toString('base64'), mimeType: 'image/jpeg' };
  } catch {
    return png;
  }
}

/** A tool's result with its pictures made to fit; text is left alone. */
export async function fitResult(r: ToolResult): Promise<ToolResult> {
  if (typeof r === 'string' || !r.images.length) return r;
  return { text: r.text, images: await Promise.all(r.images.map(fitImage)) };
}
