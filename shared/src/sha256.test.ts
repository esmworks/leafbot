import { createHash, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { Sha256, sameBytes } from './sha256';

const ref = (b: Uint8Array) => new Uint8Array(createHash('sha256').update(b).digest());

describe('Sha256', () => {
  it('matches the platform hash for every length around a block, fed whole or in odd pieces', () => {
    for (const n of [0, 1, 3, 55, 56, 57, 63, 64, 65, 119, 120, 128, 1000, 70_000]) {
      const data = new Uint8Array(randomBytes(n));
      expect(new Sha256().update(data).digest(), `${n} bytes`).toEqual(ref(data));
      const h = new Sha256();
      for (let at = 0, step = 1; at < n; at += step, step = (step * 7) % 97 || 1)
        h.update(data.subarray(at, at + step));
      expect(h.digest(), `${n} bytes in pieces`).toEqual(ref(data));
    }
  });

  it('compares digests by value', () => {
    expect(sameBytes(new Uint8Array([1, 2]), new Uint8Array([1, 2]))).toBe(true);
    expect(sameBytes(new Uint8Array([1, 2]), new Uint8Array([1, 3]))).toBe(false);
    expect(sameBytes(new Uint8Array([1]), new Uint8Array([1, 2]))).toBe(false);
  });
});
