import { findRanges } from './findText';

/** What a find bar asks of the thing it searches: a new search, the next or previous match, or clearing. */
export interface Finder {
  /** `step` 0 starts a search at its first match; 1 and -1 go to the next and the previous. */
  search(query: string, step: number): Promise<FindResult>;
  clear(): void;
}
export interface FindResult {
  count: number;
  /** The match shown now, from 0; -1 when there is none. */
  index: number;
}

const ALL = 'page-find';
const CURRENT = 'page-find-current';

/**
 * Finds words in the text inside an element of this page (a preview of a file, a table). Matches
 * are marked with the browser's highlight registry where it has one, and with the selection where
 * it has not, and the current one is scrolled into view.
 */
export function domFinder(root: { current: HTMLElement | null }): Finder {
  let ranges: Range[] = [];
  let at = -1;
  let last = '';
  const registry = () => (typeof CSS !== 'undefined' && 'highlights' in CSS ? CSS.highlights : undefined);
  const unmark = () => {
    registry()?.delete(ALL);
    registry()?.delete(CURRENT);
  };
  const clear = () => {
    ranges = [];
    at = -1;
    last = '';
    unmark();
  };
  const show = () => {
    const range = ranges[at];
    if (!range) return;
    const marks = registry();
    if (marks && typeof Highlight !== 'undefined') {
      marks.set(ALL, new Highlight(...ranges));
      marks.set(CURRENT, new Highlight(range));
    } else {
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    }
    range.startContainer.parentElement?.scrollIntoView?.({ block: 'center', inline: 'nearest' });
  };
  return {
    search: async (query, step) => {
      const q = query.trim();
      const box = root.current;
      if (!q || !box) {
        clear();
        return { count: 0, index: -1 };
      }
      if (q !== last || step === 0) {
        ranges = findRanges(box, q);
        last = q;
        at = ranges.length ? 0 : -1;
      } else if (ranges.length) {
        at = (at + (step < 0 ? -1 : 1) + ranges.length) % ranges.length;
      }
      show();
      return { count: ranges.length, index: at };
    },
    clear,
  };
}
