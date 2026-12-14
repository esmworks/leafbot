import { render } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Markdown } from '@/components/Markdown';
import { settledBlocks } from './markdownBlocks';

const REPLY = [
  '# Plan',
  '',
  'First a paragraph with **bold** and `code`.',
  'It goes on for a second line.',
  '',
  '- one',
  '- two',
  '',
  '- three, after a blank line in the same list',
  '',
  '1. first',
  '',
  '   still the first item, indented',
  '2. second',
  '',
  '```ts',
  'const a = 1;',
  '',
  'const b = 2;',
  '```',
  '',
  '~~~',
  'tilde fence',
  '',
  '~~~',
  '',
  '| a | b |',
  '| - | - |',
  '| 1 | 2 |',
  '',
  '> a quote',
  '',
  '$$',
  'x = 1',
  '',
  'y = 2',
  '$$',
  '',
  '- [ ] a task',
  '- [x] done',
  '',
  '---',
  '',
  'The end.',
].join('\n');

const EDGES = [
  'Title',
  '=====',
  '',
  '- item with code',
  '',
  '  ```',
  '  inside',
  '',
  '  still inside',
  '  ```',
  '',
  '````md',
  '```',
  'nested',
  '',
  '```',
  '````',
  '',
  'A **bold start',
  '',
  'that never ends',
  '',
  '<div>',
  '',
  'html around',
  '',
  '</div>',
  '',
  '    indented code',
  '',
  '    more of it',
  '',
  '> quote',
  '>',
  '> > nested',
  '',
  '\\[',
  'a = b',
  '',
  '\\]',
  '',
  'Last.',
].join('\n');

/** The page as drawn, without the white space beside tags, which a browser shows the same either way. */
const html = (text: string, streaming: boolean) =>
  renderToStaticMarkup(<Markdown text={text} streaming={streaming} />)
    .replace(/>\s+/g, '>')
    .replace(/\s+</g, '<');

describe('settledBlocks', () => {
  it('draws every stage of a reply as the whole text would be drawn', () => {
    for (const reply of [REPLY, EDGES])
      for (let n = 1; n <= reply.length; n++) {
        const text = reply.slice(0, n);
        expect(html(text, true), `after ${n} characters`).toBe(html(text, false));
      }
  });

  it('does not build the blocks again when the text stops streaming', () => {
    const { container, rerender } = render(<Markdown text={REPLY} streaming />);
    const first = container.querySelector('h1');
    rerender(<Markdown text={REPLY} />);
    expect(container.querySelector('h1')).toBe(first);
  });

  it('keeps a finished block the same while the text grows', () => {
    const early = settledBlocks(REPLY.slice(0, REPLY.indexOf('- one') + 3));
    const later = settledBlocks(REPLY);
    expect(early.length).toBeGreaterThan(1);
    expect(later.slice(0, early.length - 1)).toEqual(early.slice(0, -1));
  });

  it('does not cut inside code or between items of one list', () => {
    const blocks = settledBlocks(REPLY);
    expect(blocks).toContain(['```ts', 'const a = 1;', '', 'const b = 2;', '```'].join('\n'));
    for (const inside of ['- three', '   still the first item', '2. second', 'const b', 'y = 2'])
      expect(
        blocks.some((b) => b.startsWith(inside)),
        inside,
      ).toBe(false);
  });

  it('waits for the line after a blank line before it ends the block', () => {
    expect(settledBlocks('Para\n\n-')).toEqual(['Para\n\n-']);
    expect(settledBlocks('Para\n\nNext\n')).toEqual(['Para', 'Next\n']);
  });

  it('keeps text whole that defines a link or footnote by name', () => {
    const text = 'See [the docs][d].\n\nMore.\n\n[d]: https://example.com\n';
    expect(settledBlocks(text)).toEqual([text]);
  });
});
