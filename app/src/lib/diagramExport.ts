import type { Picture } from '@/components/Mermaid';

/** The SVG text of a drawn diagram, as the picture holds it. */
export function pictureSvg(p: Picture): string {
  return decodeURIComponent(p.src.slice(p.src.indexOf(',') + 1));
}

/** The largest side, in pixels, a diagram is drawn at as a PNG; browsers refuse far bigger canvases. */
const MAX_SIDE = 8192;

/**
 * The diagram as a PNG, twice its size where the canvas allows it so its text stays sharp, on an
 * opaque background (a transparent one turns black in many viewers).
 */
export async function pictureToPng(p: Picture, background: string): Promise<Blob> {
  const img = new Image();
  await new Promise<void>((done, fail) => {
    img.onload = () => done();
    img.onerror = () => fail(new Error('diagram'));
    img.src = p.src;
  });
  const width = p.width ?? (img.naturalWidth || 800);
  const height = p.height ?? (img.naturalHeight || 600);
  const scale = Math.min(2, MAX_SIDE / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas');
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return new Promise<Blob>((done, fail) =>
    canvas.toBlob((b) => (b ? done(b) : fail(new Error('png'))), 'image/png'),
  );
}

/** Hands a file to the person's browser to save under `name`. */
export function saveBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
