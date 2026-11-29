import { useState } from 'react';
import { BotAvatar } from '@/components/BotAvatar';
import { arrivingSize, GAP_MS, MASCOT_COLOR, pickRunners, RUN_MS } from '@/lib/arriving';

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

/**
 * While a server opens: the bots run in from the left and stop side by side in the middle, the one
 * going furthest setting off first so that none runs through another. They are any bots, picked at
 * random, so nothing has to be read before they set off. Once there they breathe and
 * blink as they do in the app. With reduced motion they are simply there. They say nothing: what the
 * page is waiting for is told only to a screen reader.
 */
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
