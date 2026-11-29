import { planProviderOf, type PlanProvider, type PlanTone, type PlanWindow } from '@leafbot/shared';
import type { useT } from '@/i18n';

const PLAN_LABELS = ['five_hour', 'seven_day', 'seven_day_opus', 'seven_day_sonnet'] as const;

/** A plan window's bar colour by how its use reads, the same in Settings and beside the chat. */
export const PLAN_TONE_BAR: Record<PlanTone, string> = {
  fine: 'bg-emerald-500',
  ahead: 'bg-amber-500',
  near: 'bg-red-500',
};

/** The same, for a mark drawn in the text colour. */
export const PLAN_TONE_TEXT: Record<PlanTone, string> = {
  fine: 'text-emerald-600 dark:text-emerald-400',
  ahead: 'text-amber-600 dark:text-amber-400',
  near: 'text-red-600 dark:text-red-400',
};

/** A plan window's name: the account's own, a known one translated, else its kind as given. */
export function planLabel(w: PlanWindow, t: ReturnType<typeof useT>): string {
  if (w.label) return w.label;
  const known = PLAN_LABELS.find((k) => k === w.kind);
  if (known) return t(`usage.plan.${known}`);
  const minutes = /^minutes:(\d+)$/.exec(w.kind);
  return minutes ? t('usage.plan.window', { minutes: Number(minutes[1]) }) : w.kind;
}

/** The plan's windows of one provider, in the order they were kept. */
export function windowsOf(windows: readonly PlanWindow[], provider: PlanProvider): PlanWindow[] {
  return windows.filter((w) => planProviderOf(w) === provider);
}

/** When a provider's windows were last read: the latest of theirs, else when the payload was kept. */
export function seenAtOf(windows: readonly PlanWindow[], fallback: string): string {
  let latest = '';
  for (const w of windows) if (w.seenAt && w.seenAt > latest) latest = w.seenAt;
  return latest || fallback;
}
