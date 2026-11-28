import { BotAvatar } from '@/components/BotAvatar';
import type { KeptBot } from '@/lib/keptQueries';

/** At most this many come; more would no longer fit one row of a narrow window. */
export const ARRIVING_MAX = 9;

/** The team the website introduces, for a page that has not seen this person's own bots yet. */
export const TEAM: readonly KeptBot[] = [
  { id: 'team-chat', avatar: 'object:chat', color: '#2b8152' },
  { id: 'team-controller', avatar: 'object:controller', color: '#f97316' },
  { id: 'team-mug', avatar: 'object:mug', color: '#0ea5c6' },
  { id: 'team-star', avatar: 'object:star', color: '#4f5bd5' },
  { id: 'team-sprout', avatar: 'object:sprout', color: '#1f8a70' },
  { id: 'team-lightbulb', avatar: 'object:lightbulb', color: '#7c4dff' },
  { id: 'team-diamond', avatar: 'object:diamond', color: '#e91e7a' },
  { id: 'team-cloud', avatar: 'object:cloud', color: '#d4a017' },
  { id: 'team-heart', avatar: 'object:heart', color: '#e5484d' },
];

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
 * going furthest setting off first so that none runs through another. Once there they breathe and
 * blink as they do in the app. With reduced motion they are simply there. They say nothing: what the
 * page is waiting for is told only to a screen reader.
 */
export function ArrivingBots({ bots, text }: { bots: readonly KeptBot[]; text: string }) {
  const row = bots.slice(0, ARRIVING_MAX);
  const size = arrivingSize(row.length, window.innerWidth);
  return (
    <div className="flex w-full flex-col items-center" role="status">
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
              <BotAvatar
                avatar={bot.avatar}
                color={bot.color}
                material={bot.material}
                seed={bot.id}
                activity="idle"
                size={size}
              />
            </span>
          </span>
        ))}
      </div>
      <span className="sr-only">{text}</span>
    </div>
  );
}
