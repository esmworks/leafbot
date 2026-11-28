import { OBJECT_AVATARS } from '@leafbot/shared';
import { useState } from 'react';
import { MASCOT_COLOR } from '@/components/AppMascot';
import { BotAvatar } from '@/components/BotAvatar';

/** How many run in: one row that still fits a narrow window. */
export const ARRIVING_COUNT = 9;

/** Colours that read well on the light and the dark page, one per bot. */
const COLORS = [
  '#2b8152',
  '#f97316',
  '#0ea5c6',
  '#4f5bd5',
  '#1f8a70',
  '#7c4dff',
  '#e91e7a',
  '#d4a017',
  '#e5484d',
  '#3b82f6',
  '#14b8a6',
  '#a855f7',
];

interface Runner {
  id: string;
  avatar: string;
  color: string;
}

/** `count` different objects in different colours, picked at random. */
export function pickRunners(count = ARRIVING_COUNT, random: () => number = Math.random): Runner[] {
  const shuffle = <T,>(list: readonly T[]) => {
    const out = [...list];
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [out[i], out[j]] = [out[j]!, out[i]!];
    }
    return out;
  };
  // The round bot is the wordmark's own; it does not run in as well.
  const objects = shuffle(OBJECT_AVATARS.filter((id) => id !== 'circle'));
  const colors = shuffle(COLORS);
  return objects.slice(0, Math.min(count, objects.length)).map((id, i) => ({
    id,
    avatar: `object:${id}`,
    color: colors[i % colors.length]!,
  }));
}

/** How long one bot takes to run in, and how far apart they set off. */
const RUN_MS = 950;
const GAP_MS = 110;
/** How large a bot is drawn at most and at least; the space between them is a quarter of that. */
const MAX_SIZE = 96;
const MIN_SIZE = 40;

/** As large as the row lets them be across the window, up to `MAX_SIZE`. */
export function arrivingSize(count: number, width: number): number {
  if (count <= 0) return MAX_SIZE;
  // n bots and n - 1 gaps of a quarter bot, inside the page's side padding.
  const fit = Math.floor((width - 64) / (count + (count - 1) / 4));
  return Math.max(MIN_SIZE, Math.min(MAX_SIZE, fit));
}

/**
 * While a server opens: the bots run in from the left and stop side by side in the middle, the one
 * going furthest setting off first so that none runs through another. They are any bots, picked at
 * random, so nothing has to be read before they set off. Once there they breathe and
 * blink as they do in the app. With reduced motion they are simply there. They say nothing: what the
 * page is waiting for is told only to a screen reader.
 */
/**
 * The name in heavy, tight letters, with the app's own round green bot, the one on its icon,
 * standing in for the "o". Still while the bots run, it fades in as they come, so the eye stays on them.
 */
function Wordmark({ size }: { size: number }) {
  return (
    <div
      className="bot-sign font-extrabold whitespace-nowrap text-foreground select-none"
      style={{ fontSize: size, lineHeight: 0.8, letterSpacing: '-0.025em' }}
      aria-hidden="true"
    >
      Leaf B
      <span
        className="inline-block"
        style={{ width: '0.7em', height: '0.7em', margin: '0 -0.07em 0 -0.06em', verticalAlign: '-0.1em' }}
      >
        <BotAvatar
          avatar="object:circle"
          color={MASCOT_COLOR}
          seed="wordmark"
          activity="idle"
          size={Math.round(size * 0.7)}
        />
      </span>
      t
    </div>
  );
}

export function ArrivingBots({ text }: { text: string }) {
  // Picked once: the same bots stay on screen while the page goes from the account to the server.
  const [row] = useState(() => pickRunners());
  const size = arrivingSize(row.length, window.innerWidth);
  return (
    <div className="flex w-full flex-col items-center" role="status" style={{ gap: Math.round(size * 0.7) }}>
      <Wordmark size={Math.round(size * 1.1)} />
      <div
        className="flex max-w-full items-end justify-center"
        style={{ gap: Math.round(size / 4), minHeight: size }}
      >
        {row.map((bot, i) => (
          <span
            key={bot.id}
            className="bot-arrive inline-flex"
            style={{ animationDuration: `${RUN_MS}ms`, animationDelay: `${(row.length - 1 - i) * GAP_MS}ms` }}
          >
            <span
              className="bot-run inline-flex"
              style={{
                animationDuration: `${RUN_MS}ms`,
                animationDelay: `${(row.length - 1 - i) * GAP_MS}ms`,
              }}
            >
              <BotAvatar avatar={bot.avatar} color={bot.color} seed={bot.id} activity="idle" size={size} />
            </span>
          </span>
        ))}
      </div>
      <span className="sr-only">{text}</span>
    </div>
  );
}
