/**
 * When and what to update among the coding agents added from the registry. Only decisions live here,
 * with no clock, disk or network, so they can be tested without waiting: `acp-agents.ts` does the work.
 */

/** How often the registry is looked at for newer versions of the agents already added. */
export const CHECK_EVERY_MS = 60 * 60 * 1000;

/** How long to wait before trying again to switch an agent that was busy. */
export const SWITCH_RETRY_MS = 30 * 1000;

const numbers = (v: string): number[] | null => {
  const core = v.trim().replace(/^v/i, '').split(/[-+]/)[0] ?? '';
  const parts = core.split('.');
  return parts.every((p) => /^\d{1,9}$/.test(p)) ? parts.map(Number) : null;
};

/**
 * Whether the registry's version is newer than the one added. Versions that read as numbers are
 * compared as numbers, so an older version the registry went back to is never installed over a newer
 * one; otherwise a different version counts, since the registry names the one it wants.
 */
export function isNewer(current: string, candidate: string): boolean {
  if (current === candidate) return false;
  const a = numbers(current);
  const b = numbers(candidate);
  if (!a || !b) return true;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (b[i] ?? 0) - (a[i] ?? 0);
    if (d) return d > 0;
  }
  // Equal as numbers (a pre-release against its release): the release is the newer one.
  return /[-+]/.test(current) && !/[-+]/.test(candidate);
}

/** Whether a check is due: never done, or a full interval since the last one. */
export function dueForCheck(lastAt: number | null, now: number, every = CHECK_EVERY_MS): boolean {
  return lastAt === null || now - lastAt >= every || now < lastAt;
}

export interface Update {
  id: string;
  from: string;
  to: string;
}

/** The added agents whose registry version is newer; an agent the registry no longer lists is left as it is. */
export function updatesFor(
  added: readonly { id: string; version: string }[],
  listed: readonly { id: string; version: string }[],
): Update[] {
  const out: Update[] = [];
  for (const a of added) {
    const l = listed.find((x) => x.id === a.id);
    if (l && isNewer(a.version, l.version)) out.push({ id: a.id, from: a.version, to: l.version });
  }
  return out;
}

/**
 * Whether an agent may be switched to its new version now: only once the new version is installed
 * and no turn runs on the agent, since a running turn has its program's files under it.
 */
export function maySwitchNow(s: { installed: boolean; turnsRunning: boolean }): boolean {
  return s.installed && !s.turnsRunning;
}
