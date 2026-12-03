/** About how long one passage of a file is, in characters. */
export const CHUNK_CHARS = 1500;
/** How much of the end of a passage starts the next, so a sentence cut at the edge is whole in one of them. */
export const CHUNK_OVERLAP = 150;
/** The most passages one file gives; the rest of a very long file is not searched. */
export const MAX_FILE_CHUNKS = 200;

/** The last part of `text`, at most `n` characters, starting at a word. */
function tail(text: string, n: number): string {
  if (text.length <= n) return text;
  const cut = text.slice(text.length - n);
  const space = cut.search(/\s/);
  return space >= 0 ? cut.slice(space + 1) : cut;
}

/** A paragraph longer than a passage, in pieces that end at a sentence or a space where they can. */
function pieces(paragraph: string, size: number): string[] {
  const out: string[] = [];
  let rest = paragraph;
  while (rest.length > size) {
    const window = rest.slice(0, size);
    const stop = Math.max(window.lastIndexOf('. '), window.lastIndexOf('? '), window.lastIndexOf('! '));
    const space = window.lastIndexOf(' ');
    const at = stop > size / 2 ? stop + 1 : space > size / 2 ? space : size;
    out.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  if (rest) out.push(rest);
  return out;
}

/**
 * A file's text cut into passages for search by meaning: whole paragraphs are put together up to
 * `size` characters, a longer paragraph is cut at a sentence, and each passage starts with the end of
 * the one before it. A file gives at most `max` passages.
 */
export function chunkText(
  text: string,
  size = CHUNK_CHARS,
  overlap = CHUNK_OVERLAP,
  max = MAX_FILE_CHUNKS,
): string[] {
  const paragraphs = text
    .replace(/\r\n?/g, '\n')
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .flatMap((p) => (p.length > size ? pieces(p, size) : [p]));
  const chunks: string[] = [];
  let current = '';
  // How much of `current` is only the overlap from the passage before.
  let carried = 0;
  for (const p of paragraphs) {
    if (current.length > carried && current.length + p.length + 2 > size) {
      chunks.push(current);
      current = tail(current, overlap);
      carried = current.length;
    }
    current = current ? `${current}\n\n${p}` : p;
  }
  if (current.length > carried) chunks.push(current);
  return chunks.slice(0, max);
}

/** An HTML file's visible words: scripts, styles and tags are left out. */
export function htmlText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/(p|div|li|h[1-6]|tr|section|article)\s*>|<br\s*\/?>/gi, '\n\n')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ');
}
