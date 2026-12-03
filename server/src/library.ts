import { closeSync, openSync, readSync } from 'node:fs';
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

/** Files whose first line says something about them; anything else (a picture, a PDF) has none. */
export const READABLE =
  /\.(txt|text|md|markdown|csv|tsv|json|jsonl|ya?ml|toml|ini|log|xml|html?|css|js|mjs|cjs|jsx|ts|tsx|py|rb|go|rs|java|kt|swift|c|cc|cpp|h|hpp|cs|php|sh|sql|r|lua|pl|srt|tex)$/i;
/** How much of a file is read for its preview line. */
export const PREVIEW_READ_BYTES = 4096;
const PREVIEW_LINE_CHARS = 120;

/**
 * The line that tells what a file is about, from its first bytes: an HTML page's title (or first
 * heading), otherwise the first line with words in it, without a Markdown heading's `#` or a quote's
 * `>`. A front-matter block, and a line of nothing but marks, are passed over.
 */
export function previewLineOf(name: string, head: string): string | null {
  if (head.includes('\0') || !READABLE.test(name)) return null;
  let lines: string[];
  if (/\.html?$/i.test(name)) {
    const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(head) ?? /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(head);
    if (!title) return null;
    lines = [title[1]!.replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&')];
  } else {
    lines = head.split(/\r?\n/);
    if (lines[0]?.trim() === '---') {
      const end = lines.findIndex((l, i) => i > 0 && l.trim() === '---');
      if (end > 0) lines = lines.slice(end + 1);
    }
  }
  for (const raw of lines) {
    const line = raw
      .replace(/^[\s#>*\-+]+/, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (/[\p{L}\p{N}]/u.test(line)) {
      return line.length > PREVIEW_LINE_CHARS ? `${line.slice(0, PREVIEW_LINE_CHARS - 1)}…` : line;
    }
  }
  return null;
}

/** The preview line of a file on disk, or null when it has none or cannot be read. */
export function previewLine(full: string, name: string, size: number): string | null {
  if (size === 0 || !READABLE.test(name)) return null;
  let fd: number | undefined;
  try {
    fd = openSync(full, 'r');
    const buf = Buffer.alloc(Math.min(size, PREVIEW_READ_BYTES));
    const n = readSync(fd, buf, 0, buf.length, 0);
    return previewLineOf(name, buf.subarray(0, n).toString('utf8'));
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
