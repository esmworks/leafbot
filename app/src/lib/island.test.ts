import { describe, expect, it } from 'vitest';
import { isIslandView, islandLayout, islandShapeOf, newArrivals } from './island';

describe('islandShapeOf', () => {
  it('reads the bar and the notch the shell measured', () => {
    expect(islandShapeOf('?island=1&bar=37&notch=1')).toEqual({ bar: 37, notch: true });
    expect(islandShapeOf('?island=1&bar=24')).toEqual({ bar: 24, notch: false });
  });

  it('keeps a sane bar when the address says none or nonsense', () => {
    expect(islandShapeOf('?island=1')).toEqual({ bar: 32, notch: false });
    expect(islandShapeOf('?island=1&bar=900')).toEqual({ bar: 32, notch: false });
  });
});

describe('islandLayout', () => {
  it('sits in the menu bar while small, wide enough to clear a notch', () => {
    expect(islandLayout('compact', { bar: 37, notch: true })).toEqual({ width: 312, height: 37, radius: 16 });
    expect(islandLayout('compact', { bar: 24, notch: false })).toEqual({
      width: 216,
      height: 24,
      radius: 12,
    });
  });

  it('grows by a line to show a new card, and opens as tall as the card', () => {
    expect(islandLayout('peek', { bar: 37, notch: true }).height).toBe(75);
    expect(islandLayout('open', { bar: 37, notch: true }).height).toBeNull();
  });
});

describe('newArrivals', () => {
  it('shows nothing on the first look, then only what is new', () => {
    expect(newArrivals(null, ['a', 'b'])).toEqual([]);
    expect(newArrivals(new Set(['a', 'b']), ['a', 'b', 'c'])).toEqual(['c']);
    expect(newArrivals(new Set(['a', 'b']), ['b'])).toEqual([]);
  });
});

describe('isIslandView', () => {
  it('is the page the shell opens for the strip', () => {
    expect(isIslandView('?island=1&bar=37')).toBe(true);
    expect(isIslandView('?quick=1')).toBe(false);
  });
});
