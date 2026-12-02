import { describe, expect, it } from 'vitest';
import {
  inSelection,
  moveSelection,
  selectAll,
  selectionText,
  single,
  visibleRows,
  type GridSelection,
} from './gridSelect';

const size = { rows: 10, cols: 4 };
const at = (row: number, col: number) => single({ row, col });
const move = (s: GridSelection, key: string, o: { shift?: boolean; edge?: boolean } = {}) =>
  moveSelection(s, key, { shift: !!o.shift, edge: !!o.edge, size, page: 5 });

describe('moving the selection', () => {
  it('goes one cell with an arrow and stops at the sheet edge', () => {
    expect(move(at(2, 1), 'ArrowDown')).toEqual(at(3, 1));
    expect(move(at(2, 1), 'ArrowLeft')).toEqual(at(2, 0));
    expect(move(at(0, 0), 'ArrowUp')).toEqual(at(0, 0));
    expect(move(at(9, 3), 'ArrowRight')).toEqual(at(9, 3));
  });

  it('goes to the edge with ⌘ or Ctrl, and by pages with PageDown', () => {
    expect(move(at(2, 1), 'ArrowDown', { edge: true })).toEqual(at(9, 1));
    expect(move(at(2, 1), 'Home')).toEqual(at(2, 0));
    expect(move(at(2, 1), 'End', { edge: true })).toEqual(at(9, 3));
    expect(move(at(2, 1), 'PageDown')).toEqual(at(7, 1));
    expect(move(at(2, 1), 'PageUp')).toEqual(at(0, 1));
  });

  it('keeps the anchor with Shift, so the selection grows', () => {
    const grown = move(move(at(2, 1), 'ArrowDown', { shift: true })!, 'ArrowRight', { shift: true })!;
    expect(grown).toEqual({ anchor: { row: 2, col: 1 }, focus: { row: 3, col: 2 } });
    expect(inSelection(grown, 3, 1)).toBe(true);
    expect(inSelection(grown, 4, 1)).toBe(false);
  });

  it('leaves other keys alone', () => {
    expect(move(at(1, 1), 'a')).toBeNull();
    expect(selectAll({ rows: 0, cols: 3 })).toBeNull();
  });
});

describe('copying a selection', () => {
  const rows = [
    ['ad', 'tutar', 'not'],
    ['Ali', '1.250,5', 'iki\nsatır'],
    ['Veli', '10', 'söyle "tamam"'],
  ];

  it('gives tab-separated rows, as spreadsheets paste them', () => {
    expect(selectionText(rows, { anchor: { row: 0, col: 0 }, focus: { row: 1, col: 1 } })).toBe(
      'ad\ttutar\nAli\t1.250,5',
    );
  });

  it('quotes a cell with a line break or a quote, and reads the selection from any corner', () => {
    expect(selectionText(rows, { anchor: { row: 2, col: 2 }, focus: { row: 1, col: 2 } })).toBe(
      '"iki\nsatır"\n"söyle ""tamam"""',
    );
  });

  it('copies one cell as it is', () => {
    expect(selectionText(rows, at(1, 0))).toBe('Ali');
  });
});

describe('visibleRows', () => {
  it('draws the rows in view and a few around them', () => {
    expect(
      visibleRows({ scrollTop: 2800, viewport: 280, rowHeight: 28, total: 50_000, overscan: 4 }),
    ).toEqual({
      from: 96,
      to: 114,
    });
    expect(visibleRows({ scrollTop: 0, viewport: 280, rowHeight: 28, total: 5 }).to).toBe(5);
  });
});
