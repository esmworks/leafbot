const FENCE = /^ {0,3}(`{3,}|~{3,})/;
/** A line that may still belong to the block above a blank line: indented, or an item of the same list. */
const CONTINUES = /^(\s|[*+-](\s|$)|\d{1,9}[.)](\s|$))/;
/** A link or footnote defined by name (`[a]: url`, `[^1]: note`), which text anywhere may use. */
const DEFINITION = /^ {0,3}\[[^\]\n]+\]:/m;

function closesFence(line: string, fence: string): boolean {
  const m = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line);
  return !!m && m[1]![0] === fence[0] && m[1]!.length >= fence.length;
}

function opensMath(line: string): boolean {
  if (line.trim().startsWith('$$')) return line.split('$$').length % 2 === 0;
  const at = line.indexOf('\\[');
  return at >= 0 && !line.slice(at).includes('\\]');
}

/**
 * Markdown that is still being written, cut into the blocks that are finished and the one being
 * written last. A block is finished once a blank line outside code and math is followed by a whole
 * line that starts a new block (not indented, not another item of the list above). Each finished
 * block reads the same alone as in the whole text, so it can be drawn once and kept while the last
 * one grows. Text that defines a link or footnote by name stays whole, since any block may use it.
 */
export function settledBlocks(text: string): string[] {
  if (DEFINITION.test(text)) return [text];
  const lines = text.split('\n');
  const out: string[] = [];
  let start = 0;
  let fence: string | null = null;
  let math = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (fence) {
      if (closesFence(line, fence)) fence = null;
      continue;
    }
    if (math) {
      if (line.includes('$$') || line.includes('\\]')) math = false;
      continue;
    }
    const opened = FENCE.exec(line);
    if (opened) {
      fence = opened[1]!;
      continue;
    }
    if (opensMath(line)) {
      math = true;
      continue;
    }
    if (line.trim() !== '') continue;
    let next = i + 1;
    while (next < lines.length - 1 && lines[next]!.trim() === '') next++;
    // The last line may still be coming: what it starts is not known yet.
    if (next >= lines.length - 1) break;
    if (CONTINUES.test(lines[next]!)) continue;
    const block = lines.slice(start, i).join('\n');
    if (block.trim()) out.push(block);
    start = next;
    i = next - 1;
  }
  out.push(lines.slice(start).join('\n'));
  return out;
}
