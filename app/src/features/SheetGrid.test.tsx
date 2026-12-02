import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SheetGrid } from './SheetGrid';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

// The test window has no element scrolling.
Element.prototype.scrollTo = () => {};

afterEach(cleanup);

const sheet = (n: number) => Array.from({ length: n }, (_, i) => [`a${i + 1}`, `b${i + 1}`, `c${i + 1}`]);
const cell = (text: string) => screen.getByText(text).closest('td')!;

describe('SheetGrid', () => {
  it('draws only the rows in view, however long the sheet is', () => {
    const { container } = render(<SheetGrid rows={sheet(50_000)} cut={false} />);
    expect(container.querySelectorAll('td[data-c]').length).toBeLessThan(200);
    expect(screen.getByText('a1')).toBeTruthy();
    expect(screen.queryByText('a40000')).toBeNull();
  });

  it('selects with a click, moves with the arrows, and grows with Shift', () => {
    render(<SheetGrid rows={sheet(20)} cut={false} />);
    const grid = screen.getByRole('grid');
    fireEvent.mouseDown(cell('b2'));
    expect(cell('b2').getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(grid, { key: 'ArrowDown' });
    expect(cell('b3').getAttribute('aria-selected')).toBe('true');
    expect(cell('b2').getAttribute('aria-selected')).toBe('false');
    fireEvent.keyDown(grid, { key: 'ArrowRight', shiftKey: true });
    expect(cell('b3').getAttribute('aria-selected')).toBe('true');
    expect(cell('c3').getAttribute('aria-selected')).toBe('true');
  });

  it('sweeps cells with a drag, and extends from the first cell with Shift and a click', () => {
    render(<SheetGrid rows={sheet(20)} cut={false} />);
    fireEvent.mouseDown(cell('a1'));
    fireEvent.mouseOver(cell('c2'));
    expect(cell('b2').getAttribute('aria-selected')).toBe('true');
    fireEvent.mouseUp(window);
    // Over a cell with the button up, nothing is swept.
    fireEvent.mouseOver(cell('c5'));
    expect(cell('c5').getAttribute('aria-selected')).toBe('false');
    fireEvent.mouseDown(cell('b4'), { shiftKey: true });
    expect(cell('a3').getAttribute('aria-selected')).toBe('true');
    expect(cell('c5').getAttribute('aria-selected')).toBe('false');
  });

  it('copies the selected cells as tab-separated text', () => {
    render(<SheetGrid rows={sheet(20)} cut={false} />);
    const grid = screen.getByRole('grid');
    fireEvent.mouseDown(cell('a1'));
    fireEvent.keyDown(grid, { key: 'ArrowDown', shiftKey: true });
    fireEvent.keyDown(grid, { key: 'ArrowRight', shiftKey: true });
    const setData = vi.fn();
    fireEvent.copy(grid, { clipboardData: { setData } });
    expect(setData).toHaveBeenCalledWith('text/plain', 'a1\tb1\na2\tb2');
  });

  it('selects everything with ⌘A and copies it', () => {
    render(<SheetGrid rows={sheet(3)} cut={false} />);
    const grid = screen.getByRole('grid');
    fireEvent.keyDown(grid, { key: 'a', metaKey: true });
    const setData = vi.fn();
    fireEvent.copy(grid, { clipboardData: { setData } });
    expect(setData).toHaveBeenCalledWith('text/plain', 'a1\tb1\tc1\na2\tb2\tc2\na3\tb3\tc3');
  });
});
