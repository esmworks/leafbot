import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pictureSvg } from '@/lib/diagramExport';
import { DiagramDialog } from './DiagramDialog';
import { asPicture } from './Mermaid';

afterEach(cleanup);

const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240.5 80.2"><text>A</text></svg>';

describe('a drawn diagram as a file', () => {
  it('reads the size from the drawing and gives the SVG back as it was drawn', () => {
    const picture = asPicture(svg);
    expect(picture.width).toBe(241);
    expect(picture.height).toBe(81);
    expect(pictureSvg(picture)).toContain('<text>A</text>');
  });
});

describe('DiagramDialog', () => {
  const picture = asPicture(svg);

  it('zooms with the buttons and the keys, and fits again', () => {
    render(<DiagramDialog picture={picture} open onClose={() => {}} onSave={() => {}} />);
    // The frame has no size in the test window, so the plain view is shown.
    expect(screen.getByText('100%')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Zoom in'));
    expect(screen.getByText('125%')).toBeTruthy();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: '-' });
    expect(screen.getByText('100%')).toBeTruthy();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: '+' });
    fireEvent.click(screen.getByLabelText('Fit to window'));
    expect(screen.getByText('100%')).toBeTruthy();
  });

  it('zooms with the wheel', () => {
    render(<DiagramDialog picture={picture} open onClose={() => {}} onSave={() => {}} />);
    const frame = screen.getByRole('dialog').querySelector('.touch-none')!;
    fireEvent.wheel(frame, { deltaY: -200, clientX: 10, clientY: 10 });
    expect(Number(screen.getByText(/%$/).textContent!.replace('%', ''))).toBeGreaterThan(100);
  });

  it('asks to save as PNG or SVG', () => {
    const onSave = vi.fn();
    render(<DiagramDialog picture={picture} open onClose={() => {}} onSave={onSave} />);
    fireEvent.click(screen.getByText('PNG'));
    fireEvent.click(screen.getByText('SVG'));
    expect(onSave.mock.calls).toEqual([['png'], ['svg']]);
  });
});
