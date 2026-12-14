import { describe, expect, it } from 'vitest';
import { lazyCatalogs } from './lazyCatalogs';

describe('lazyCatalogs', () => {
  it('loads an entry only when it is read, and only once', () => {
    const loads: string[] = [];
    const catalogs = lazyCatalogs({
      tr: () => (loads.push('tr'), { hello: 'Merhaba' }),
      en: () => (loads.push('en'), { hello: 'Hello' }),
    });
    expect(loads).toEqual([]);
    expect(catalogs.tr?.hello).toBe('Merhaba');
    expect(catalogs.tr?.hello).toBe('Merhaba');
    expect(loads).toEqual(['tr']);
    expect(Object.keys(catalogs)).toEqual(['tr', 'en']);
    expect(loads).toEqual(['tr']);
  });
});
