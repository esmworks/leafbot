import type { QueryClient } from '@tanstack/react-query';

/** How long after a refetch of a list every turn touches the next one waits, for the other turns to come too. */
export const COALESCE_MS = 300;

export interface CoalescedInvalidate {
  (...queryKey: unknown[]): void;
  /** Drops the refetches still waiting, as the socket that asked for them closes. */
  cancel(): void;
}

/**
 * Invalidates a query, as `qc.invalidateQueries` does. A key whose first part is in `keys` is
 * invalidated at once, and the asks that follow within `ms` are made once, at the end of that time.
 * With many bots at work each turn's start and end would otherwise refetch the whole sidebar summary.
 */
export function coalescedInvalidate(
  qc: QueryClient,
  keys: ReadonlySet<string>,
  ms = COALESCE_MS,
): CoalescedInvalidate {
  const windows = new Map<string, { timer: ReturnType<typeof setTimeout>; again: boolean }>();
  const open = (id: string, queryKey: unknown[]) => {
    void qc.invalidateQueries({ queryKey });
    const burst = {
      again: false,
      timer: setTimeout(() => {
        windows.delete(id);
        if (burst.again) open(id, queryKey);
      }, ms),
    };
    windows.set(id, burst);
  };
  const inv = (...queryKey: unknown[]) => {
    if (!keys.has(String(queryKey[0]))) return void qc.invalidateQueries({ queryKey });
    const id = JSON.stringify(queryKey);
    const burst = windows.get(id);
    if (burst) burst.again = true;
    else open(id, queryKey);
  };
  inv.cancel = () => {
    for (const { timer } of windows.values()) clearTimeout(timer);
    windows.clear();
  };
  return inv;
}
