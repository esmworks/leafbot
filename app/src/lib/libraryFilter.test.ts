import type { LibraryFile } from '@leafbot/shared';
import { describe, expect, it } from 'vitest';
import { filterLibrary, isFiltering, NO_FILTER } from './libraryFilter';

const NOW = Date.parse('2026-12-02T12:00:00Z');
const file = (name: string, over: Partial<LibraryFile> = {}): LibraryFile => ({
  path: `bots/b/files/${name}`,
  name,
  size: 10,
  modifiedAt: '2026-12-02T08:00:00Z',
  madeBy: 'bot',
  pinned: false,
  preview: null,
  ...over,
});

const list = [
  file('rapor.pdf'),
  file('foto.png', { madeBy: 'person' }),
  file('ses.mp3'),
  file('pano.html', { modifiedAt: '2026-11-20T08:00:00Z' }),
  file('betik.py', { modifiedAt: '2026-10-01T08:00:00Z' }),
];
const names = (fs: LibraryFile[]) => fs.map((f) => f.name);

describe('filterLibrary', () => {
  it('keeps everything with no filter', () => {
    expect(isFiltering(NO_FILTER)).toBe(false);
    expect(filterLibrary(list, NO_FILTER, NOW)).toHaveLength(5);
  });

  it('filters by kind', () => {
    const by = (kind: Parameters<typeof filterLibrary>[1]['kind']) =>
      names(filterLibrary(list, { ...NO_FILTER, kind }, NOW));
    expect(by('documents')).toEqual(['rapor.pdf']);
    expect(by('pictures')).toEqual(['foto.png']);
    expect(by('media')).toEqual(['ses.mp3']);
    expect(by('pages')).toEqual(['pano.html']);
    expect(by('code')).toEqual(['betik.py']);
  });

  it('filters by who made it', () => {
    expect(names(filterLibrary(list, { ...NO_FILTER, who: 'person' }, NOW))).toEqual(['foto.png']);
    expect(filterLibrary(list, { ...NO_FILTER, who: 'bot' }, NOW)).toHaveLength(4);
  });

  it('filters by how recently it changed', () => {
    expect(names(filterLibrary(list, { ...NO_FILTER, when: 'today' }, NOW))).toEqual([
      'rapor.pdf',
      'foto.png',
      'ses.mp3',
    ]);
    expect(filterLibrary(list, { ...NO_FILTER, when: 'week' }, NOW)).toHaveLength(3);
    expect(filterLibrary(list, { ...NO_FILTER, when: 'month' }, NOW)).toHaveLength(4);
  });
});
