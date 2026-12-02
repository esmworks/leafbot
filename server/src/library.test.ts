import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { hiddenFromLibrary, previewLineOf } from './library';

const thread = join('bots', 'b1', 'threads', 't1');
const file = (size: number) => ({ dir: false, size });
const dir = { dir: true, size: 0 };

describe('hiddenFromLibrary', () => {
  it('leaves out the folder a conversation keeps long connection answers in', () => {
    expect(hiddenFromLibrary(join(thread, 'tool-results'), dir)).toBe(true);
  });

  it('keeps a folder of that name the bot or the person made elsewhere', () => {
    expect(hiddenFromLibrary(join(thread, 'work', 'tool-results'), dir)).toBe(false);
    expect(hiddenFromLibrary(join('bots', 'b1', 'files', 'tool-results'), dir)).toBe(false);
    expect(hiddenFromLibrary(join('groups', 'g1', 'files', 'tool-results'), dir)).toBe(false);
  });

  it('leaves out the empty files the shell sandbox leaves behind', () => {
    for (const name of ['package.json', 'package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'bunfig.toml']) {
      expect(hiddenFromLibrary(join(thread, name), file(0))).toBe(true);
    }
  });

  it('keeps a file of a guarded name that has something in it', () => {
    expect(hiddenFromLibrary(join(thread, 'package.json'), file(120))).toBe(false);
  });

  it('keeps other empty files', () => {
    expect(hiddenFromLibrary(join(thread, 'notes.txt'), file(0))).toBe(false);
  });
});

describe('previewLineOf', () => {
  it("takes an HTML page's title, and skips marks and front matter in text", () => {
    expect(previewLineOf('rapor.html', '<html><title>Q3 &amp; Q4 raporu</title>')).toBe('Q3 & Q4 raporu');
    expect(previewLineOf('a.md', '---\nx: 1\n---\n\n## Başlık\n')).toBe('Başlık');
    expect(previewLineOf('a.txt', '***\n\n- madde bir')).toBe('madde bir');
  });

  it('gives nothing for a picture, a binary file or an empty text', () => {
    expect(previewLineOf('a.png', 'abc')).toBeNull();
    expect(previewLineOf('a.txt', 'a\0b')).toBeNull();
    expect(previewLineOf('a.txt', '\n\n')).toBeNull();
  });
});
