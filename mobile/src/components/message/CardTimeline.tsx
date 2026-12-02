import {
  CHART_COLORS,
  cardTotal,
  eventTime,
  timelineLayout,
  totalAmount,
  type CardNode,
  type CardValues,
  type ChartColor,
} from '@leafbot/shared';
import { INTL_LOCALE } from '@leafbot/shared/i18n';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View, type DimensionValue } from 'react-native';
import { locale, t } from '@/i18n';
import { useIsDark, type Colors } from '@/lib/theme';

const LANE = 40;

const pct = (share: number): DimensionValue => `${(share * 100).toFixed(3)}%`;

/** A color with this much of it showing over the card, as an 8-digit hex. */
const tint = (hex: string, alpha: number) =>
  `${hex}${Math.round(alpha * 255)
    .toString(16)
    .padStart(2, '0')}`;

const flexOf = (node: CardNode) => (typeof node.flex === 'number' ? { flex: node.flex } : undefined);

/**
 * A day on an hour track, as the web draws it: a block per event, overlapping ones in lanes, and a
 * touch on a block opens its time, caption and detail under the track without sending anything.
 */
export function CardTimeline({ node, c }: { node: CardNode; c: Colors }) {
  const dark = useIsDark();
  const viz = (color: ChartColor) => CHART_COLORS[color][dark ? 'dark' : 'light'];
  const layout = timelineLayout(node);
  const [open, setOpen] = useState<number | null>(null);
  const chosen = layout.events.find((e) => e.index === open);
  return (
    <View style={[styles.wrap, flexOf(node)]}>
      <View
        style={[
          styles.track,
          { height: layout.lanes * LANE + 8, borderColor: c.border, backgroundColor: c.background },
        ]}
      >
        {layout.ticks.map((tick) => (
          <View key={tick.at} style={[styles.grid, { left: pct(tick.left), backgroundColor: c.border }]} />
        ))}
        {layout.events.map((e) => {
          const color = viz(e.color);
          const time = eventTime(e);
          const on = open === e.index;
          return (
            <Pressable
              key={e.index}
              accessibilityRole="button"
              accessibilityLabel={`${time} ${e.label}`}
              accessibilityState={{ expanded: on }}
              onPress={() => setOpen(on ? null : e.index)}
              style={[
                styles.block,
                {
                  left: pct(e.left),
                  width: pct(e.width),
                  top: e.lane * LANE + 4,
                  height: LANE - 4,
                  borderLeftColor: color,
                  backgroundColor: tint(color, on ? 0.3 : 0.16),
                },
              ]}
            >
              <Text numberOfLines={1} style={[styles.label, { color: c.foreground }]}>
                {e.label}
              </Text>
              {e.timed ? (
                <Text numberOfLines={1} style={[styles.time, { color: c.mutedForeground }]}>
                  {time}
                </Text>
              ) : null}
            </Pressable>
          );
        })}
        {layout.now !== undefined ? (
          <View
            accessible
            accessibilityLabel={t('card.now')}
            style={[styles.now, { left: pct(layout.now), backgroundColor: c.destructive }]}
          />
        ) : null}
      </View>
      <View style={styles.ticks}>
        {layout.ticks.map((tick) => (
          <Text
            key={tick.at}
            style={[
              styles.tick,
              { color: c.mutedForeground, left: pct(tick.left) },
              tick.left > 0.02 && { transform: [{ translateX: tick.left >= 0.98 ? -14 : -7 }] },
            ]}
          >
            {tick.label}
          </Text>
        ))}
      </View>
      {chosen ? (
        <View style={[styles.detail, { borderColor: c.border, backgroundColor: c.background }]}>
          <View style={[styles.bar, { backgroundColor: viz(chosen.color) }]} />
          <View style={styles.detailText}>
            <Text style={[styles.detailLabel, { color: c.foreground }]}>{chosen.label}</Text>
            <Text style={[styles.time, { color: c.mutedForeground }]}>
              {[eventTime(chosen), chosen.caption].filter(Boolean).join(' · ')}
            </Text>
            {chosen.detail ? (
              <Text style={[styles.detailBody, { color: c.foreground }]}>{chosen.detail}</Text>
            ) : null}
          </View>
        </View>
      ) : null}
    </View>
  );
}

/** The sum of the card's number fields as they stand, in its currency or with its unit. */
export function CardTotal({ node, values, c }: { node: CardNode; values: CardValues; c: Colors }) {
  const amount = totalAmount(node, cardTotal(node, values), INTL_LOCALE[locale]);
  return (
    <View style={[styles.total, { borderTopColor: c.border }, flexOf(node)]}>
      <View style={styles.totalLine}>
        <Text style={[styles.totalLabel, { color: c.mutedForeground }]}>{String(node.label)}</Text>
        <Text accessibilityLiveRegion="polite" style={[styles.totalAmount, { color: c.foreground }]}>
          {amount}
        </Text>
      </View>
      {typeof node.caption === 'string' ? (
        <Text style={[styles.time, { color: c.mutedForeground }]}>{node.caption}</Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 6, minWidth: 0 },
  track: { position: 'relative', overflow: 'hidden', borderRadius: 8, borderWidth: StyleSheet.hairlineWidth },
  grid: { position: 'absolute', top: 0, bottom: 0, width: StyleSheet.hairlineWidth },
  block: {
    position: 'absolute',
    justifyContent: 'center',
    overflow: 'hidden',
    borderRadius: 6,
    borderLeftWidth: 2,
    paddingHorizontal: 5,
    marginHorizontal: 2,
  },
  label: { fontSize: 12, fontWeight: '600' },
  time: { fontSize: 11, fontVariant: ['tabular-nums'] },
  now: { position: 'absolute', top: 0, bottom: 0, width: 2, marginLeft: -1 },
  ticks: { position: 'relative', height: 14 },
  tick: { position: 'absolute', top: 0, fontSize: 11, fontVariant: ['tabular-nums'] },
  detail: {
    flexDirection: 'row',
    gap: 10,
    padding: 10,
    borderRadius: 8,
    borderWidth: StyleSheet.hairlineWidth,
  },
  bar: { width: 3, borderRadius: 2 },
  detailText: { flex: 1, minWidth: 0, gap: 2 },
  detailLabel: { fontSize: 15, fontWeight: '600' },
  detailBody: { fontSize: 14, marginTop: 4 },
  total: { gap: 2, borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 10 },
  totalLine: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: 12 },
  totalLabel: { fontSize: 14 },
  totalAmount: { fontSize: 18, fontWeight: '600', fontVariant: ['tabular-nums'] },
});
