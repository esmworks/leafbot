import { PERSON_PICTURE_MAX } from '@leafbot/shared';

/** The middle square of a picture, drawn at `size` pixels and encoded as a data URL. */
export async function downscale(
  f: Blob,
  size: number,
  type: 'image/webp' | 'image/jpeg' = 'image/webp',
  quality = 0.9,
): Promise<string> {
  const bitmap = await createImageBitmap(f);
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  // JPEG has no transparency: a transparent PNG would come out black.
  if (type === 'image/jpeg') {
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, size, size);
  }
  const s = Math.min(bitmap.width, bitmap.height);
  ctx.drawImage(bitmap, (bitmap.width - s) / 2, (bitmap.height - s) / 2, s, s, 0, 0, size, size);
  bitmap.close?.();
  return canvas.toDataURL(type, quality);
}

/** Steps tried until the picture fits what the server keeps: larger and sharper first. */
const PERSON_STEPS: readonly (readonly [number, number])[] = [
  [192, 0.85],
  [128, 0.8],
  [96, 0.7],
];

/**
 * A person's picture as the server takes it: a small JPEG square (every browser can write one),
 * shrunk until it fits. Null when even the smallest does not.
 */
export async function personPicture(f: Blob): Promise<string | null> {
  for (const [size, quality] of PERSON_STEPS) {
    const url = await downscale(f, size, 'image/jpeg', quality);
    if (url.length <= PERSON_PICTURE_MAX) return url;
  }
  return null;
}
