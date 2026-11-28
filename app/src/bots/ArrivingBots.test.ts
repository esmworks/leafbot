import { describe, expect, it } from 'vitest';
import { arrivingSize, pickRunners } from './ArrivingBots';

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

describe('who runs in', () => {
  it('picks nine different objects in different colours', () => {
    const row = pickRunners();
    expect(row).toHaveLength(9);
    expect(new Set(row.map((b) => b.avatar)).size).toBe(9);
    expect(new Set(row.map((b) => b.color)).size).toBe(9);
  });
});
