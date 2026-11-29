import { describe, expect, it } from 'vitest';
import { arrivingCount, arrivingSize, pickRunners } from './arriving';

describe('bots running in', () => {
  it('draws them large in a wide window and smaller where the row would not fit', () => {
    expect(arrivingSize(9, 1512)).toBe(96);
    const narrow = arrivingSize(9, 800);
    expect(narrow).toBeLessThan(96);
    // The row with its gaps still fits inside the page's side padding.
    expect(9 * narrow + 8 * (narrow / 4)).toBeLessThanOrEqual(800 - 64);
    expect(arrivingSize(9, 200)).toBe(40);
  });

  it('sends fewer on a phone, each still large enough to read, and the row fits', () => {
    const count = arrivingCount(390, 32);
    expect(count).toBeLessThan(9);
    const size = arrivingSize(count, 390, 32);
    expect(size).toBeGreaterThanOrEqual(56);
    expect(count * size + (count - 1) * (size / 4)).toBeLessThanOrEqual(390 - 32);
    expect(arrivingCount(1024, 32)).toBe(9);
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
