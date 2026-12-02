/** Where a picture sits in its frame: scaled, and moved from the frame's top left corner. */
export interface View {
  scale: number;
  x: number;
  y: number;
}

export const MIN_SCALE = 0.1;
export const MAX_SCALE = 12;

const clamp = (n: number) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, n));

/** Zooms by `factor` around a point of the frame, which stays under the pointer. */
export function zoomAt(v: View, factor: number, px: number, py: number): View {
  const scale = clamp(v.scale * factor);
  const k = scale / v.scale;
  return { scale, x: px - (px - v.x) * k, y: py - (py - v.y) * k };
}

/** The whole picture in the frame, centred, with `margin` around it; never larger than `max` times its size. */
export function fitView(
  frame: { width: number; height: number },
  content: { width: number; height: number },
  margin = 24,
  max = 4,
): View {
  if (!content.width || !content.height || !frame.width || !frame.height) return { scale: 1, x: 0, y: 0 };
  const scale = clamp(
    Math.min((frame.width - margin * 2) / content.width, (frame.height - margin * 2) / content.height, max),
  );
  return {
    scale,
    x: (frame.width - content.width * scale) / 2,
    y: (frame.height - content.height * scale) / 2,
  };
}

/** The factor a wheel turn zooms by; a pinch on a trackpad arrives as a wheel with Ctrl and turns finer. */
export function wheelFactor(deltaY: number, pinch: boolean): number {
  return Math.exp(-deltaY * (pinch ? 0.01 : 0.002));
}
