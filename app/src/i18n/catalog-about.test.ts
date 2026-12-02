import { CONNECTION_CATALOG } from '@leafbot/shared';
import { describe, expect, it } from 'vitest';
import { en } from './en';

/** A service's words are found by its catalog id, so a key naming no service would never show. */
describe('service words', () => {
  it('describe only services of the catalog, with up to three things to ask', () => {
    const ids = new Set(CONNECTION_CATALOG.map((e) => e.id));
    for (const key of Object.keys(en)) {
      const about = /^apps\.about\.(.+)$/.exec(key);
      const ask = /^apps\.ask\.(.+)\.([1-3])$/.exec(key);
      if (about) expect(ids.has(about[1]!), key).toBe(true);
      if (ask) expect(ids.has(ask[1]!), key).toBe(true);
      if (!about && !ask) expect(key.startsWith('apps.ask.'), key).toBe(false);
    }
  });
});
