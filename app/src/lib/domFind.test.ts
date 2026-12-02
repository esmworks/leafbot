import { beforeEach, describe, expect, it } from 'vitest';
import { domFinder } from './domFind';

describe('domFinder', () => {
  let box: HTMLElement;
  beforeEach(() => {
    document.body.innerHTML = '<div id="b"><p>Toplam gelir</p><p>Gelir tablosu ve GELİR</p></div>';
    box = document.getElementById('b')!;
  });

  it('counts the matches, Turkish capitals included, and steps through them', async () => {
    const f = domFinder({ current: box });
    expect(await f.search('gelir', 0)).toEqual({ count: 3, index: 0 });
    expect(await f.search('gelir', 1)).toEqual({ count: 3, index: 1 });
    expect(await f.search('gelir', -1)).toEqual({ count: 3, index: 0 });
    expect(await f.search('gelir', -1)).toEqual({ count: 3, index: 2 });
  });

  it('starts over when the words change, and gives nothing for an empty query', async () => {
    const f = domFinder({ current: box });
    await f.search('gelir', 1);
    expect(await f.search('tablo', 1)).toEqual({ count: 1, index: 0 });
    expect(await f.search('  ', 0)).toEqual({ count: 0, index: -1 });
  });

  it('finds nothing when there is nothing to search', async () => {
    expect(await domFinder({ current: null }).search('a', 0)).toEqual({ count: 0, index: -1 });
  });
});
