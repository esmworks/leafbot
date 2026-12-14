import type { QueryClient } from '@tanstack/react-query';

/** How long a refetch of a list every turn touches waits for the other turns that touch it too. */
export const COALESCE_MS = 300;

export interface CoalescedInvalidate {
  (...queryKey: unknown[]): void;
  /** Drops the refetches still waiting, as the socket that asked for them closes. */
  cancel(): void;
}

/**
 * Invalidates a query, as `qc.invalidateQueries` does; a key whose first part is in `keys` waits up
 * to `ms` and is invalidated once for every ask in that time. With many bots at work each turn's
 * start and end would otherwise refetch the whole sidebar summary.
 */
export function coalescedInvalidate(
  qc: QueryClient,
  keys: ReadonlySet<string>,
  ms = COALESCE_MS,
): CoalescedInvalidate {
  const waiting = new Map<string, ReturnType<typeof setTimeout>>();
  const inv = (...queryKey: unknown[]) => {
    if (!keys.has(String(queryKey[0]))) return void qc.invalidateQueries({ queryKey });
    const id = JSON.stringify(queryKey);
    if (waiting.has(id)) return;
    waiting.set(
      id,
      setTimeout(() => {
        waiting.delete(id);
        void qc.invalidateQueries({ queryKey });
      }, ms),
    );
  };
  inv.cancel = () => {
    for (const timer of waiting.values()) clearTimeout(timer);
    waiting.clear();
  };
  return inv;
}
