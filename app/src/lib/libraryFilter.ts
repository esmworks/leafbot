import type { LibraryFile } from '@leafbot/shared';
import { fileFamily, type FileFamily } from './preview';

export type LibraryKind = 'all' | 'documents' | 'pictures' | 'media' | 'pages' | 'code';
export type LibraryWho = 'all' | 'person' | 'bot';
export type LibraryWhen = 'all' | 'today' | 'week' | 'month';

export interface LibraryFilter {
  kind: LibraryKind;
  who: LibraryWho;
  when: LibraryWhen;
}

export const NO_FILTER: LibraryFilter = { kind: 'all', who: 'all', when: 'all' };

export const isFiltering = (f: LibraryFilter) => f.kind !== 'all' || f.who !== 'all' || f.when !== 'all';

const KIND_FAMILIES: Record<Exclude<LibraryKind, 'all'>, FileFamily[]> = {
  documents: ['pdf', 'document', 'sheet', 'slides'],
  pictures: ['image'],
  media: ['audio', 'video'],
  pages: ['web'],
  code: ['code'],
};

const DAYS: Record<Exclude<LibraryWhen, 'all'>, number> = { today: 1, week: 7, month: 30 };

/** The files that pass the filter, in their order; a pinned file stays in the list as it is. */
export function filterLibrary(files: LibraryFile[], filter: LibraryFilter, now = Date.now()): LibraryFile[] {
  return files.filter((f) => {
    if (filter.kind !== 'all' && !KIND_FAMILIES[filter.kind].includes(fileFamily(f.name))) return false;
    if (filter.who !== 'all' && f.madeBy !== filter.who) return false;
    if (filter.when !== 'all') {
      const age = now - new Date(f.modifiedAt).getTime();
      if (age > DAYS[filter.when] * 24 * 3600 * 1000) return false;
    }
    return true;
  });
}
