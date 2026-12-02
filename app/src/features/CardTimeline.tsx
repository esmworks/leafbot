import {
  cardTotal,
  totalUnread,
  eventTime,
  timelineLayout,
  totalAmount,
  type CardNode,
  type CardValues,
  type PlacedEvent,
} from '@leafbot/shared';
import { useId, useState, type CSSProperties } from 'react';
import { useLocale, useT } from '@/i18n';
import { cn } from '@/lib/utils';
import { VIZ, vizColor } from './CardChart';

const LANE = 40;

const flexStyle = (node: CardNode): CSSProperties | undefined =>
  typeof node.flex === 'number' ? { flex: node.flex } : undefined;

const pct = (share: number) => `${(share * 100).toFixed(3)}%`;

/**
 * A day on an hour track: each event a block in its own color, overlapping ones in lanes below.
 * Pressing a block opens its time, caption and detail under the track, on the card itself; nothing
 * is sent, so it works on an answered card and on a dashboard tile too.
 */
export function CardTimeline({ node }: { node: CardNode }) {
  const t = useT();
  const layout = timelineLayout(node);
  const [open, setOpen] = useState<number | null>(null);
  const detailId = useId();
  const chosen = [...layout.events, ...layout.more].find((e) => e.index === open);
  return (
    <div className="flex min-w-0 flex-col gap-1.5" style={flexStyle(node)}>
      <div
        // Blocks are placed by their share of the day from the left, so the track reads left to
        // right in every language; the words in a block keep their own direction.
        dir="ltr"
        className="relative overflow-hidden rounded-lg border bg-background/50"
        style={{ height: layout.lanes * LANE + 8 }}
      >
        {layout.ticks.map((tick) => (
          <div
            key={tick.at}
            aria-hidden
            className="absolute inset-y-0 w-px bg-border/70"
            style={{ left: pct(tick.left) }}
          />
        ))}
        {layout.events.map((e) => (
          <EventBlock
            key={e.index}
            e={e}
            open={open === e.index}
            controls={detailId}
            onPress={() => setOpen(open === e.index ? null : e.index)}
          />
        ))}
        {layout.now !== undefined && (
          <div
            role="img"
            aria-label={t('card.now')}
            className="absolute inset-y-0 w-0.5 -translate-x-1/2 bg-destructive"
            style={{ left: pct(layout.now) }}
          >
            <span className="absolute -top-0.5 left-1/2 size-2 -translate-x-1/2 rounded-full bg-destructive" />
          </div>
        )}
      </div>
      <div aria-hidden dir="ltr" className="relative h-4 text-[11px] text-muted-foreground tabular-nums">
        {layout.ticks.map((tick) => (
          <span
            key={tick.at}
            className={cn(
              'absolute top-0',
              tick.left <= 0.02 ? '' : tick.left >= 0.98 ? '-translate-x-full' : '-translate-x-1/2',
            )}
            style={{ left: pct(tick.left) }}
          >
            {tick.label}
          </span>
        ))}
      </div>
      {layout.more.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {layout.more.map((e) => (
            <button
              key={e.index}
              type="button"
              aria-expanded={open === e.index}
              aria-controls={detailId}
              onClick={() => setOpen(open === e.index ? null : e.index)}
              className={cn(
                'flex max-w-full items-center gap-1.5 rounded-md border-s-2 border-(--viz) bg-[color-mix(in_srgb,var(--viz)_16%,transparent)] px-2 py-1 text-xs hover:bg-[color-mix(in_srgb,var(--viz)_26%,transparent)] focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none',
                open === e.index && 'bg-[color-mix(in_srgb,var(--viz)_30%,transparent)]',
                VIZ,
              )}
              style={vizColor(e.color)}
            >
              <span className="text-muted-foreground tabular-nums">{eventTime(e)}</span>
              <span className="truncate font-medium">{e.label}</span>
            </button>
          ))}
        </div>
      )}
      <div id={detailId} aria-live="polite">
        {chosen && (
          <div
            className={cn('flex gap-3 rounded-lg border bg-background/50 p-3', VIZ)}
            style={vizColor(chosen.color)}
          >
            <span aria-hidden className="w-1 shrink-0 self-stretch rounded-full bg-(--viz)" />
            <div className="min-w-0">
              <div className="font-medium [overflow-wrap:anywhere]">{chosen.label}</div>
              <div className="text-xs text-muted-foreground tabular-nums">
                {[eventTime(chosen), chosen.caption].filter(Boolean).join(' · ')}
              </div>
              {chosen.detail && (
                <div className="mt-1.5 text-sm [overflow-wrap:anywhere]">{chosen.detail}</div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function EventBlock({
  e,
  open,
  controls,
  onPress,
}: {
  e: PlacedEvent;
  open: boolean;
  controls: string;
  onPress: () => void;
}) {
  const time = eventTime(e);
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-controls={controls}
      aria-label={`${time} ${e.label}`}
      title={`${time} ${e.label}`}
      onClick={onPress}
      className={cn(
        'absolute flex min-w-0 flex-col justify-center overflow-hidden rounded-md border-s-2 border-(--viz) bg-[color-mix(in_srgb,var(--viz)_16%,transparent)] px-1.5 text-start transition-colors hover:bg-[color-mix(in_srgb,var(--viz)_26%,transparent)] focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none',
        open && 'bg-[color-mix(in_srgb,var(--viz)_30%,transparent)]',
        VIZ,
      )}
      style={{
        ...vizColor(e.color),
        left: `calc(${pct(e.left)} + 2px)`,
        width: `calc(${pct(e.width)} - 4px)`,
        top: e.lane * LANE + 4,
        height: LANE - 4,
      }}
    >
      <span dir="auto" className="truncate text-xs font-medium leading-tight">
        {e.label}
      </span>
      {e.timed && (
        <span className="truncate text-[10px] leading-tight text-muted-foreground tabular-nums">{time}</span>
      )}
    </button>
  );
}

/** The sum of the card's number fields as they stand, in its currency or with its unit. */
export function CardTotal({ node, values }: { node: CardNode; values: CardValues }) {
  const intl = useLocale((s) => s.intl);
  const t = useT();
  const amount = totalAmount(node, cardTotal(node, values), intl);
  const skipped = totalUnread(node, values).length > 0;
  return (
    <div className="flex min-w-0 flex-col gap-0.5 border-t pt-3" style={flexStyle(node)}>
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-sm text-muted-foreground">{String(node.label)}</span>
        <span className="text-lg font-semibold tabular-nums" aria-live="polite">
          {amount}
        </span>
      </div>
      {typeof node.caption === 'string' && (
        <span className="text-xs text-muted-foreground">{node.caption}</span>
      )}
      {skipped && <span className="text-xs text-destructive">{t('card.totalSkipped')}</span>}
    </div>
  );
}
