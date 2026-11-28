import type { MacElement, MacRequest } from '@leafbot/shared/mac';

/**
 * The pointer a bot shows while it uses the person's computer: it glides to where a step is about
 * to land, so the person sees what the bot is about to do, and goes away when the use ends or the
 * bot has been quiet for a moment. This file decides when to show, move and hide it, and where to
 * aim; the window that draws it (`bot-cursor-window.ts`) only does what it is told.
 */

export interface Point {
  x: number;
  y: number;
}

/** How a bot is marked on its pointer: the initial of its name, on a colour its name gives. */
export interface BotMark {
  initial: string;
  color: string;
}

/** A bot's mark. The same name always gets the same colour, so the person learns who is who. */
export function botMark(name: string): BotMark {
  const trimmed = name.trim();
  const first = Array.from(trimmed)[0];
  let hash = 0;
  for (const ch of trimmed) hash = (hash * 31 + (ch.codePointAt(0) ?? 0)) >>> 0;
  return { initial: first ? first.toLocaleUpperCase() : '•', color: `hsl(${hash % 360} 60% 42%)` };
}

/**
 * Where a request is about to land on the screen, in the helper's coordinates: the point of a
 * click or scroll, both ends of a drag, the centre of the element a press or a text goes to (from
 * the last listing, `frames`). Null for a step that has no place: keys, typed text, pictures.
 */
export function aimPoints(req: MacRequest, frames: ReadonlyMap<string, MacElement>): Point[] | null {
  switch (req.op) {
    case 'click':
    case 'scroll':
      return [{ x: req.x, y: req.y }];
    case 'drag':
      return [
        { x: req.fromX, y: req.fromY },
        { x: req.toX, y: req.toY },
      ];
    case 'press':
    case 'set_text': {
      const e = frames.get(req.element);
      return e ? [{ x: e.x + e.width / 2, y: e.y + e.height / 2 }] : null;
    }
    default:
      return null;
  }
}

/** How long a glide of `distance` points takes: quick for a short one, never slow; none if the person asked for less motion. */
export function glideMs(distance: number, reducedMotion: boolean): number {
  if (reducedMotion) return 0;
  return Math.round(Math.min(520, Math.max(120, 120 + distance * 0.4)));
}

/** The index of the display that holds `p`; the nearest one when none does, and 0 for no displays. */
export function displayIndexFor(
  p: Point,
  displays: readonly { x: number; y: number; width: number; height: number }[],
): number {
  let best = 0;
  let bestDistance = Infinity;
  displays.forEach((d, i) => {
    const dx = Math.max(d.x - p.x, 0, p.x - (d.x + d.width - 1));
    const dy = Math.max(d.y - p.y, 0, p.y - (d.y + d.height - 1));
    const distance = Math.hypot(dx, dy);
    if (distance < bestDistance) {
      best = i;
      bestDistance = distance;
    }
  });
  return best;
}

/**
 * Whether a pointer can be drawn above other windows without showing up in the bot's own pictures:
 * macOS, and Windows 10 from version 2004 (build 19041), where a window can be kept out of screen
 * captures. Elsewhere there is none: the bot's step simply lands.
 */
export function cursorSupported(platform: string, release: string): boolean {
  if (platform === 'darwin') return true;
  if (platform !== 'win32') return false;
  const build = Number(release.split('.')[2]);
  return Number.isFinite(build) && build >= 19041;
}

/** What draws the pointer. */
export interface CursorView {
  /** Shows the pointer at `at`, marked as `mark`, with no glide. */
  show(at: Point, mark: BotMark): void;
  /** Moves it to `to` over `ms` milliseconds (0: at once). */
  glide(to: Point, ms: number): void;
  hide(): void;
}

export interface BotCursorOptions {
  /** Whether the person asked the system for less motion. */
  reducedMotion?: () => boolean;
  /** How long after its last aim the pointer stays; the bot is thinking, not gone, for a few seconds. */
  idleMs?: number;
}

/** Quiet for this long, a bot's pointer goes away by itself. */
export const CURSOR_IDLE_MS = 4000;

/** A moment on the target after the glide, so the eye sees where it landed before the step does. */
const SETTLE_MS = 80;

/**
 * Drives a pointer through a bot's steps. `aim` moves it and resolves once it is there, so the
 * step that follows lands after the person has seen where it goes; a view that fails never holds
 * a step back.
 */
export class BotCursor {
  private at: Point | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private view: CursorView,
    private o: BotCursorOptions = {},
  ) {}

  /** Whether the pointer is showing. */
  get visible(): boolean {
    return this.at !== null;
  }

  async aim(points: readonly Point[], bot: string): Promise<void> {
    if (!points.length) return;
    this.clearTimer();
    const reduced = this.o.reducedMotion?.() ?? false;
    try {
      for (const p of points) {
        if (!this.at) {
          this.view.show(p, botMark(bot));
        } else {
          const ms = glideMs(Math.hypot(p.x - this.at.x, p.y - this.at.y), reduced);
          this.view.glide(p, ms);
          if (ms > 0) await new Promise((r) => setTimeout(r, ms));
        }
        this.at = p;
      }
      if (!reduced) await new Promise((r) => setTimeout(r, SETTLE_MS));
    } catch {
      // A pointer that cannot be drawn is not a reason to stop the bot.
    }
    this.timer = setTimeout(() => this.end(), this.o.idleMs ?? CURSOR_IDLE_MS);
    this.timer.unref?.();
  }

  /** Hides the pointer: the use ended, or the bot has been quiet. */
  end(): void {
    this.clearTimer();
    if (!this.at) return;
    this.at = null;
    try {
      this.view.hide();
    } catch {
      // Nothing left to draw.
    }
  }

  private clearTimer() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
