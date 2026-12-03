/*
 * A `.jsx` page names the kit's libraries (React, Tailwind, icons, charts) as scripts at the server's
 * `/page-kit/<version>/<file>`. The phone shows a page from its own text, with no address of the
 * server to load them from, so they are read through the tunnel and put into the page instead.
 */

/** A kit script as the server writes it; nothing else a page carries is touched. */
const KIT_SCRIPT = /<script src="(\/page-kit\/[\w.-]+\/[\w.-]+)"><\/script>/g;

/** Kit files by address: an address names its version, so a file read once stays the same. */
const kitFiles = new Map<string, Promise<string>>();

/** Script text that cannot end the element it sits in, as the server writes a page's own. */
const scriptText = (s: string) => s.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');

/** The page with every kit script it names written into it; `read` reads one kit file. */
export async function inlineKit(html: string, read: (path: string) => Promise<string>): Promise<string> {
  const paths = [...new Set([...html.matchAll(KIT_SCRIPT)].map((m) => m[1]!))];
  if (!paths.length) return html;
  const texts = new Map(
    await Promise.all(
      paths.map(async (path) => {
        let file = kitFiles.get(path);
        if (!file) {
          file = read(path);
          kitFiles.set(path, file);
          // A failed read is tried again the next time a page needs the file.
          file.catch(() => kitFiles.delete(path));
        }
        return [path, await file] as const;
      }),
    ),
  );
  // A function, so `$&` and the like in the libraries' code are kept as written.
  return html.replace(
    KIT_SCRIPT,
    (_whole, path: string) => `<script>${scriptText(texts.get(path)!)}</script>`,
  );
}

/** The doctype and the policy the server's frame document starts with, which stay first. */
const DOCUMENT_HEAD = /^(\s*<!doctype[^>]*>)?(\s*<meta http-equiv="Content-Security-Policy"[^>]*>)?/i;

/** Lays a page out to the phone's width, for a page that does not say how itself. */
const VIEWPORT = '<meta name="viewport" content="width=device-width,initial-scale=1">';

/**
 * The page with `script` as the first thing that runs in it, before the page's own scripts read
 * what it sets up; a page that names no viewport gets the phone's width.
 */
export function asHosted(html: string, script: string): string {
  const viewport = /<meta[^>]+name=["']?viewport/i.test(html) ? '' : VIEWPORT;
  return html.replace(DOCUMENT_HEAD, (head) => `${head}${viewport}<script>${scriptText(script)}</script>`);
}

/** For tests: forgets the kit files read so far. */
export function forgetKitFiles() {
  kitFiles.clear();
}
