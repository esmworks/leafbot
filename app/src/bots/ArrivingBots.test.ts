import { describe, expect, it } from 'vitest';
import { arrivingSize } from './ArrivingBots';

describe('bots running in', () => {
  it('draws them large in a wide window and smaller where the row would not fit', () => {
    expect(arrivingSize(9, 1512)).toBe(96);
    const narrow = arrivingSize(9, 800);
    expect(narrow).toBeLessThan(96);
    // The row with its gaps still fits inside the page's side padding.
    expect(9 * narrow + 8 * (narrow / 4)).toBeLessThanOrEqual(800 - 64);
    expect(arrivingSize(9, 200)).toBe(40);
  });
});
