import { useEffect, useState, type ClipboardEvent, type KeyboardEvent, type MouseEvent } from 'react';
import { toast } from 'sonner';
import { useT } from '@/i18n';
import {
  bounds,
  inSelection,
  moveSelection,
  selectAll,
  selectionText,
  single,
  visibleRows,
  type GridSelection,
} from '@/lib/gridSelect';
import { columnName } from '@/lib/xlsx';
import { cn } from '@/lib/utils';

/** The sizes the grid is laid out in, so it knows where each row is without drawing the rest. */
export const ROW_HEIGHT = 28;
export const HEADER_HEIGHT = 28;
export const ROW_HEAD_WIDTH = 56;
export const COLUMN_WIDTH = 128;

/**
 * A sheet's cells as a grid with column letters and row numbers. Only the rows in view are drawn,
 * so a sheet of a hundred thousand rows scrolls as a short one does. A cell is chosen with a click
 * (Shift extends, a drag sweeps), moved with the arrow keys (Shift extends; ⌘ or Ctrl goes to the
 * edge; Home, End, PageUp, PageDown), and the chosen cells are copied as tab-separated text, which
 * a spreadsheet pastes as cells.
 */
export function SheetGrid({ rows, cut }: { rows: string[][]; cut: boolean }) {
  const t = useT();
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const [scroll, setScroll] = useState({ top: 0, height: 600 });
  const [selection, setSelection] = useState<GridSelection | null>(null);
  const [dragging, setDragging] = useState(false);
  const width = rows[0]?.length ?? 0;
  const size = { rows: rows.length, cols: width };

  useEffect(() => {
    if (!box) return;
    const measure = () =>
      setScroll((s) => (s.height === box.clientHeight ? s : { ...s, height: box.clientHeight }));
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(measure);
    watch.observe(box);
    return () => watch.disconnect();
  }, [box]);

  // A drag ends wherever the button is let go.
  useEffect(() => {
    if (!dragging) return;
    const stop = () => setDragging(false);
    window.addEventListener('mouseup', stop);
    return () => window.removeEventListener('mouseup', stop);
  }, [dragging]);

  const { from, to } = visibleRows({
    scrollTop: scroll.top,
    viewport: scroll.height,
    rowHeight: ROW_HEIGHT,
    total: rows.length,
  });

  const cellOf = (target: EventTarget | null) => {
    const td = (target as HTMLElement | null)?.closest<HTMLElement>('td[data-c]');
    if (!td) return null;
    return { row: Number(td.dataset.r), col: Number(td.dataset.c) };
  };

  /** Scrolls so that the cell is in the part of the view the sticky header and row numbers leave. */
  const reveal = (row: number, col: number) => {
    if (!box) return;
    const top = row * ROW_HEIGHT;
    if (top < box.scrollTop) box.scrollTo({ top });
    else {
      const bottom = HEADER_HEIGHT + (row + 1) * ROW_HEIGHT - box.clientHeight;
      if (bottom > box.scrollTop) box.scrollTo({ top: bottom });
    }
    const left = col * COLUMN_WIDTH;
    if (left < box.scrollLeft) box.scrollTo({ left });
    else {
      const right = ROW_HEAD_WIDTH + (col + 1) * COLUMN_WIDTH - box.clientWidth;
      if (right > box.scrollLeft) box.scrollTo({ left: right });
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (!rows.length) return;
    const edge = e.metaKey || e.ctrlKey;
    if (edge && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      setSelection(selectAll(size));
      return;
    }
    const current = selection ?? single({ row: 0, col: 0 });
    const next = moveSelection(current, e.key, {
      shift: e.shiftKey,
      edge,
      size,
      page: Math.max(1, Math.floor((scroll.height - HEADER_HEIGHT) / ROW_HEIGHT) - 1),
    });
    if (!next) return;
    e.preventDefault();
    setSelection(next);
    reveal(next.focus.row, next.focus.col);
  };

  const onMouseDown = (e: MouseEvent) => {
    if (e.button !== 0) return;
    const cell = cellOf(e.target);
    if (!cell) return;
    setSelection(e.shiftKey && selection ? { anchor: selection.anchor, focus: cell } : single(cell));
    setDragging(true);
  };

  const onMouseOver = (e: MouseEvent) => {
    if (!dragging) return;
    const cell = cellOf(e.target);
    if (cell) setSelection((s) => (s ? { anchor: s.anchor, focus: cell } : single(cell)));
  };

  const onCopy = (e: ClipboardEvent) => {
    if (!selection) return;
    e.preventDefault();
    e.clipboardData.setData('text/plain', selectionText(rows, selection));
    const b = bounds(selection);
    const count = (b.r2 - b.r1 + 1) * (b.c2 - b.c1 + 1);
    if (count > 1) toast.success(t('preview.cellsCopied', { count }));
  };

  const focus = selection?.focus;
  return (
    <div className="flex size-full flex-col">
      {cut && (
        <p className="shrink-0 border-b bg-amber-500/10 px-4 py-2 text-xs text-amber-700 dark:text-amber-300">
          {t('preview.sheetCut')}
        </p>
      )}
      <div
        ref={setBox}
        role="grid"
        tabIndex={0}
        aria-rowcount={rows.length + 1}
        aria-colcount={width + 1}
        aria-label={t('preview.sheetGrid')}
        onScroll={(e) => {
          const top = e.currentTarget.scrollTop;
          setScroll((s) => (s.top === top ? s : { ...s, top }));
        }}
        onKeyDown={onKeyDown}
        onMouseDown={onMouseDown}
        onMouseOver={onMouseOver}
        onCopy={onCopy}
        className="scroll-thin min-h-0 flex-1 overflow-auto bg-background outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-inset"
      >
        <table
          className="border-collapse text-[13px] select-none"
          style={{ tableLayout: 'fixed', width: ROW_HEAD_WIDTH + width * COLUMN_WIDTH }}
        >
          <colgroup>
            <col style={{ width: ROW_HEAD_WIDTH }} />
            {Array.from({ length: width }, (_, i) => (
              <col key={i} style={{ width: COLUMN_WIDTH }} />
            ))}
          </colgroup>
          <thead className="sticky top-0 z-10 bg-secondary text-xs text-muted-foreground">
            <tr style={{ height: HEADER_HEIGHT }}>
              <th className="sticky start-0 border-b border-e bg-secondary" />
              {Array.from({ length: width }, (_, i) => (
                <th
                  key={i}
                  className={cn(
                    'border-b border-e text-center font-normal',
                    selection &&
                      i >= bounds(selection).c1 &&
                      i <= bounds(selection).c2 &&
                      'bg-accent text-foreground',
                  )}
                >
                  {columnName(i)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {from > 0 && (
              <tr aria-hidden style={{ height: from * ROW_HEIGHT }}>
                <td colSpan={width + 1} />
              </tr>
            )}
            {rows.slice(from, to).map((r, k) => {
              const i = from + k;
              return (
                <tr key={i} style={{ height: ROW_HEIGHT }}>
                  <th
                    className={cn(
                      'sticky start-0 border-b border-e bg-secondary px-2 text-end text-xs font-normal text-muted-foreground tabular-nums',
                      selection &&
                        i >= bounds(selection).r1 &&
                        i <= bounds(selection).r2 &&
                        'bg-accent text-foreground',
                    )}
                  >
                    {i + 1}
                  </th>
                  {r.map((c, j) => (
                    <td
                      key={j}
                      data-r={i}
                      data-c={j}
                      aria-selected={inSelection(selection, i, j)}
                      title={c || undefined}
                      className={cn(
                        'truncate border-b border-e px-3 align-middle whitespace-nowrap',
                        inSelection(selection, i, j) && 'bg-primary/15',
                        focus?.row === i && focus.col === j && 'outline-2 -outline-offset-2 outline-primary',
                      )}
                    >
                      {c}
                    </td>
                  ))}
                </tr>
              );
            })}
            {to < rows.length && (
              <tr aria-hidden style={{ height: (rows.length - to) * ROW_HEIGHT }}>
                <td colSpan={width + 1} />
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
