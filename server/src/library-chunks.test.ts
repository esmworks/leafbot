import { describe, expect, it } from 'vitest';
import { CHUNK_CHARS, chunkText, htmlText } from './library-chunks';

describe('chunkText', () => {
  it('keeps a short file as one passage', () => {
    expect(chunkText('One paragraph.\n\nAnother one.')).toEqual(['One paragraph.\n\nAnother one.']);
    expect(chunkText('  \n\n  ')).toEqual([]);
  });

  it('splits on paragraph boundaries and starts each passage with the end of the one before', () => {
    const paragraphs = Array.from({ length: 6 }, (_, i) => `Paragraph ${i} ${'word '.repeat(60)}`.trim());
    const chunks = chunkText(paragraphs.join('\n\n'), 800, 60);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(800 + 60 + 2);
    // Every paragraph is whole in some passage, and the next passage opens with the previous one's tail.
    for (const p of paragraphs) expect(chunks.some((c) => c.includes(p))).toBe(true);
    const tail = chunks[0]!.slice(-30).trim();
    expect(chunks[1]!.slice(0, 80)).toContain(tail.split(' ').slice(-2).join(' '));
  });

  it('cuts a paragraph longer than a passage at a sentence', () => {
    const long = Array.from({ length: 80 }, (_, i) => `Sentence number ${i} says something.`).join(' ');
    const chunks = chunkText(long, 500, 0);
    expect(chunks.length).toBeGreaterThan(3);
    for (const c of chunks.slice(0, -1)) expect(c.endsWith('.')).toBe(true);
    expect(chunks.every((c) => c.length <= 500)).toBe(true);
  });

  it('gives a very long file no more than the cap', () => {
    const text = Array.from({ length: 500 }, (_, i) => `${i} ${'x'.repeat(CHUNK_CHARS - 10)}`).join('\n\n');
    expect(chunkText(text).length).toBe(200);
    expect(chunkText(text, CHUNK_CHARS, 150, 7).length).toBe(7);
  });

  it('takes a hard-to-break line of one long word without looping', () => {
    const chunks = chunkText('a'.repeat(4000), 1000, 0);
    expect(chunks.map((c) => c.length)).toEqual([1000, 1000, 1000, 1000]);
  });
});

describe('htmlText', () => {
  it('leaves scripts, styles and tags out and keeps paragraphs apart', () => {
    const text = htmlText(
      '<style>p{}</style><h1>Title</h1><p>First &amp; one</p><script>x()</script><p>Second</p>',
    );
    expect(text).not.toMatch(/p\{\}|x\(\)|</);
    expect(chunkText(text, 12, 0)).toEqual(['Title', 'First & one', 'Second']);
  });
});
