import { describeAction, questionItems, type Approval, type Locale } from '@leafbot/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import type { QuickCard } from '@/lib/quick';

/**
 * The cards the bots wait on the person for, as the small windows of the desktop app show them:
 * the quick window and the strip at the top of the screen. Both list the same cards and answer them
 * the same way, so it is kept here once.
 */

/** How a card can be answered in place; cards that need more (sign-ins, several questions, ticking several options) open the chat. */
export function cardOf(a: Approval): QuickCard {
  if (a.kind === 'tool') return { kind: 'tool' };
  if (a.kind === 'question') {
    const { items } = questionItems(a);
    const only = items.length === 1 ? items[0]! : null;
    if (only && !only.secret && !only.multi)
      return { kind: 'question', options: Math.min(only.options.length, 9) };
  }
  return { kind: 'open' };
}

/** What waits, oldest first. A step that has its first yes waits for a second person, not for these buttons. */
export function waitingOf(approvals: Approval[] | undefined): Approval[] {
  return (approvals ?? [])
    .filter((a) => a.status === 'pending' && !(a.needsSecond && a.firstAt))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** The cards that wait, fetched every `every` ms; these windows keep no live connection of their own. */
export function useWaitingCards(every: number) {
  const query = useQuery({ queryKey: ['approvals'], queryFn: api.approvals, refetchInterval: every });
  const waiting = useMemo(() => waitingOf(query.data), [query.data]);
  return { waiting, loaded: query.data !== undefined, refetch: query.refetch };
}

/** `answers` holds one answer per question on a card that asks several. */
export type CardAnswer = { id: string; decision: 'allow' | 'deny'; answer?: string; answers?: string[] };

/** Answers a card; the list is fetched again once the server took it. A failure is a toast unless `onError` shows it. */
export function useAnswerCard(onDone?: () => void, onError?: (e: Error) => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (d: CardAnswer) =>
      api.answer(d.id, {
        decision: d.decision,
        ...(d.answer !== undefined && { answer: d.answer }),
        ...(d.answers !== undefined && { answers: d.answers }),
      }),
    onSuccess: () => {
      onDone?.();
      return qc.invalidateQueries({ queryKey: ['approvals'] });
    },
    onError: (e) => (onError ? onError(e as Error) : toast.error((e as Error).message)),
  });
}

/** The line a card is shown by: the step a tool would take, the sign-in asked for, or the question. */
export function cardText(
  a: Approval,
  botName: string,
  locale: Locale,
  login: (summary: string) => string,
): string {
  if (a.kind === 'tool') return describeAction(a.toolName, a.input, { bot: botName, locale }).want;
  if (a.kind === 'login') return login(a.summary);
  return (a.kind === 'question' ? questionItems(a).items[0]?.question : undefined) ?? a.summary;
}
