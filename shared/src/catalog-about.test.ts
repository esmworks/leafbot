import { describe, expect, it } from 'vitest';
import { CATALOG_ABOUT, catalogAbout } from './catalog-about';
import { CONNECTION_CATALOG } from './connections';

describe('catalog about', () => {
  it('names only services of the catalog, each with its own https site', () => {
    const ids = new Set(CONNECTION_CATALOG.map((e) => e.id));
    for (const [id, about] of Object.entries(CATALOG_ABOUT)) {
      expect(ids.has(id), id).toBe(true);
      expect(about.vendor || about.site, id).toBeTruthy();
      if (about.site) expect(new URL(about.site).protocol, id).toBe('https:');
    }
  });

  it('finds nothing for an id it does not have', () => {
    expect(catalogAbout('constructor')).toBeUndefined();
    expect(catalogAbout(null)).toBeUndefined();
  });
});
