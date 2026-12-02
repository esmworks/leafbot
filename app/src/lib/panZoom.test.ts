import { describe, expect, it } from 'vitest';
import { fitView, MAX_SCALE, MIN_SCALE, wheelFactor, zoomAt } from './panZoom';

describe('zoomAt', () => {
  it('keeps the point under the pointer where it is', () => {
    const v = { scale: 1, x: 10, y: 20 };
    const z = zoomAt(v, 2, 110, 120);
    // The picture point under (110, 120) before: ((110-10)/1, (120-20)/1) = (100, 100); after, the same.
    expect((110 - z.x) / z.scale).toBeCloseTo(100);
    expect((120 - z.y) / z.scale).toBeCloseTo(100);
    expect(z.scale).toBe(2);
  });

  it('stops at the smallest and the largest scale', () => {
    expect(zoomAt({ scale: 10, x: 0, y: 0 }, 5, 0, 0).scale).toBe(MAX_SCALE);
    expect(zoomAt({ scale: 0.2, x: 0, y: 0 }, 0.1, 0, 0).scale).toBe(MIN_SCALE);
  });
});

describe('fitView', () => {
  it('fits a wide picture to the frame width and centres it', () => {
    const v = fitView({ width: 1000, height: 600 }, { width: 2000, height: 500 }, 0);
    expect(v.scale).toBe(0.5);
    expect(v.x).toBe(0);
    expect(v.y).toBe(175);
  });

  it('does not blow a small picture up past the cap', () => {
    expect(fitView({ width: 1000, height: 1000 }, { width: 10, height: 10 }, 0, 4).scale).toBe(4);
  });

  it('gives the plain view for a frame or a picture with no size', () => {
    expect(fitView({ width: 0, height: 0 }, { width: 10, height: 10 })).toEqual({ scale: 1, x: 0, y: 0 });
  });
});

describe('wheelFactor', () => {
  it('zooms in on a wheel up and out on a wheel down, finer for a pinch', () => {
    expect(wheelFactor(-100, false)).toBeGreaterThan(1);
    expect(wheelFactor(100, false)).toBeLessThan(1);
    expect(wheelFactor(-10, true)).toBeGreaterThan(wheelFactor(-10, false));
  });
});
