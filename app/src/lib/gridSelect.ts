/** A cell of a sheet, by its row and column, both counted from 0. */
export interface Cell {
  row: number;
  col: number;
}

/** What is selected: the cell it began at, and the cell it reaches now (the one the keys move). */
export interface GridSelection {
  anchor: Cell;
  focus: Cell;
}

export interface GridSize {
  rows: number;
  cols: number;
}

export const single = (cell: Cell): GridSelection => ({ anchor: cell, focus: cell });

export function bounds(s: GridSelection) {
  return {
    r1: Math.min(s.anchor.row, s.focus.row),
    r2: Math.max(s.anchor.row, s.focus.row),
    c1: Math.min(s.anchor.col, s.focus.col),
    c2: Math.max(s.anchor.col, s.focus.col),
  };
}

export function inSelection(s: GridSelection | null, row: number, col: number): boolean {
  if (!s) return false;
  const b = bounds(s);
  return row >= b.r1 && row <= b.r2 && col >= b.c1 && col <= b.c2;
}

const clamp = (n: number, max: number) => Math.max(0, Math.min(n, max - 1));

/**
 * Where a key takes the selection, or null for a key that does not move it. The arrows go one cell
 * (to the edge of the sheet with ⌘ or Ctrl), Home and End to the row's ends, PageUp and PageDown by
 * `page` rows; Shift keeps the anchor, so the selection grows from it.
 */
export function moveSelection(
  s: GridSelection,
  key: string,
  opts: { shift: boolean; edge: boolean; size: GridSize; page: number },
): GridSelection | null {
  const { size, page } = opts;
  if (!size.rows || !size.cols) return null;
  const { row, col } = s.focus;
  let next: Cell;
  switch (key) {
    case 'ArrowUp':
      next = { row: opts.edge ? 0 : row - 1, col };
      break;
    case 'ArrowDown':
      next = { row: opts.edge ? size.rows - 1 : row + 1, col };
      break;
    case 'ArrowLeft':
      next = { row, col: opts.edge ? 0 : col - 1 };
      break;
    case 'ArrowRight':
      next = { row, col: opts.edge ? size.cols - 1 : col + 1 };
      break;
    case 'Home':
      next = { row: opts.edge ? 0 : row, col: 0 };
      break;
    case 'End':
      next = { row: opts.edge ? size.rows - 1 : row, col: size.cols - 1 };
      break;
    case 'PageUp':
      next = { row: row - page, col };
      break;
    case 'PageDown':
      next = { row: row + page, col };
      break;
    default:
      return null;
  }
  const focus = { row: clamp(next.row, size.rows), col: clamp(next.col, size.cols) };
  return opts.shift ? { anchor: s.anchor, focus } : single(focus);
}

/** The whole sheet. */
export function selectAll(size: GridSize): GridSelection | null {
  if (!size.rows || !size.cols) return null;
  return { anchor: { row: 0, col: 0 }, focus: { row: size.rows - 1, col: size.cols - 1 } };
}

/** A cell as a spreadsheet puts it on the clipboard: in quotes when it holds a tab, a line break or a quote. */
const field = (v: string) => (/[\t\r\n"]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/** The selected cells as tab-separated text, which Excel, Sheets and Numbers paste as cells. */
export function selectionText(rows: readonly (readonly string[])[], s: GridSelection): string {
  const { r1, r2, c1, c2 } = bounds(s);
  const lines: string[] = [];
  for (let r = r1; r <= r2; r++) {
    const cells: string[] = [];
    for (let c = c1; c <= c2; c++) cells.push(field(rows[r]?.[c] ?? ''));
    lines.push(cells.join('\t'));
  }
  return lines.join('\n');
}

/** The rows to draw for a scroll position: those in view and a few beyond, so a fast scroll shows no gap. */
export function visibleRows(opts: {
  scrollTop: number;
  viewport: number;
  rowHeight: number;
  total: number;
  overscan?: number;
}): { from: number; to: number } {
  const { scrollTop, viewport, rowHeight, total, overscan = 8 } = opts;
  const from = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan);
  const to = Math.min(total, Math.ceil((scrollTop + viewport) / rowHeight) + overscan);
  return { from, to };
}
