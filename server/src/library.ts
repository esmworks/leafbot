import { sep } from 'node:path';

/**
 * Names Claude Code's shell sandbox guards in the folder a command runs in. On Linux it guards one
 * that is not there by mounting an empty file over its place, and that empty file stays behind in
 * the conversation's folder after the command. The ones starting with a dot are already left out
 * of the library; these are the rest.
 */
const SANDBOX_STUBS: ReadonlySet<string> = new Set([
  'package.json',
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bunfig.toml',
]);

/**
 * Whether the library leaves this entry out. `path` is relative to the workspaces folder. Two kinds
 * of file are left out, neither of them something the person or the bot made for the person: a
 * connection's answer too long for the model, kept in a conversation's `tool-results` folder for the
 * bot to read again, and an empty file the shell sandbox left behind. A folder of that name
 * elsewhere, a file of a stub's name with something in it, and other empty files stay listed.
 */
export function hiddenFromLibrary(path: string, entry: { dir: boolean; size: number }): boolean {
  const parts = path.split(sep);
  if (entry.dir) {
    return parts.length === 5 && parts[0] === 'bots' && parts[2] === 'threads' && parts[4] === 'tool-results';
  }
  return entry.size === 0 && SANDBOX_STUBS.has(parts[parts.length - 1]!);
}
