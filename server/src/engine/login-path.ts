import { spawn } from 'node:child_process';

const START = '__LEAFBOT_PATH__';
const END = '__LEAFBOT_END__';
const WAIT_MS = 5_000;
/** A PATH read is kept this long; the person rarely changes their shell settings. */
const KEEP_MS = 5 * 60_000;

let kept: { path: string; at: number } | null = null;

/**
 * The PATH the person's own terminal has: their login shell, opened interactively so the tools
 * their shell settings add (Homebrew, a Node version manager, `~/.local/bin`…) are in it. An app
 * opened from the Finder or the Dock gets only the system folders. Null where it cannot be read
 * (Windows, no shell, a shell that waits or fails); a failure is not kept, so the next call tries
 * again.
 */
export async function loginPath(
  o: { shell?: string; platform?: NodeJS.Platform; waitMs?: number } = {},
): Promise<string | null> {
  const platform = o.platform ?? process.platform;
  if (platform === 'win32') return null;
  if (kept && Date.now() - kept.at < KEEP_MS && !o.shell) return kept.path;
  const shell = o.shell ?? (process.env.SHELL || (platform === 'linux' ? '/bin/bash' : '/bin/zsh'));
  const path = await new Promise<string | null>((resolve) => {
    let out = '';
    // Detached, so the shell has no terminal to wait on, and its whole group can be ended.
    const child = spawn(shell, ['-ilc', `printf '${START}%s${END}' "$PATH"`], {
      detached: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const timer = setTimeout(() => {
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
      resolve(null);
    }, o.waitMs ?? WAIT_MS);
    child.stdout.on('data', (b: Buffer) => {
      if (out.length < 1_000_000) out += b.toString('utf8');
    });
    child.on('error', () => {
      clearTimeout(timer);
      resolve(null);
    });
    child.on('close', () => {
      clearTimeout(timer);
      // What the shell's settings print around it is left out.
      const found = out.lastIndexOf(START);
      const end = found < 0 ? -1 : out.indexOf(END, found);
      resolve(found >= 0 && end > found ? out.slice(found + START.length, end) || null : null);
    });
  });
  if (path && !o.shell) kept = { path, at: Date.now() };
  return path;
}

/** `first`'s folders, then those of `rest` it lacks, in order. */
export function joinPaths(first: string | null | undefined, rest: string | null | undefined): string {
  const parts: string[] = [];
  for (const dir of `${first ?? ''}:${rest ?? ''}`.split(':'))
    if (dir && !parts.includes(dir)) parts.push(dir);
  return parts.join(':');
}
