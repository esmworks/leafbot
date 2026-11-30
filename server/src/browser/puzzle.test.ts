import { describe, expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import { puzzleShot } from './puzzle';

/** A page whose first selector matches an element of the given size, or none at all. */
const fakePage = (
  box: { width: number; height: number } | null,
  shot: Buffer | null = Buffer.from('jpeg'),
) => {
  const asked: string[] = [];
  return {
    asked,
    locator: (selector: string) => {
      asked.push(selector);
      const at = {
        first: () => at,
        count: async () => (box ? 1 : 0),
        boundingBox: async () => (box ? { x: 0, y: 0, ...box } : null),
        screenshot: async () => shot,
        // What the box holds is as large as the box itself: nothing smaller to cut out.
        evaluate: async () => null,
      };
      return at;
    },
  } as unknown as Page & { asked: string[] };
};

describe('puzzleShot', () => {
  it('pictures the box itself, not the page', async () => {
    const page = fakePage({ width: 300, height: 120 });
    expect((await puzzleShot(page))?.toString()).toBe('jpeg');
    expect(page.asked[0]).toBe('body > #captcha-container');
  });

  it('takes nothing when no box matches', async () => {
    expect(await puzzleShot(fakePage(null))).toBeNull();
  });

  it('passes over a box that is a sliver or a whole page', async () => {
    // The first box is too small to read; the second one is taken.
    const boxes = [
      { width: 20, height: 120 },
      { width: 820, height: 400 },
    ];
    let index = 0;
    const page = {
      locator: () => {
        const box = boxes[Math.min(index++, boxes.length - 1)]!;
        const at = {
          first: () => at,
          count: async () => 1,
          boundingBox: async () => ({ x: 0, y: 0, ...box }),
          screenshot: async () => Buffer.from('jpeg'),
        };
        return at;
      },
    } as unknown as Page;
    expect(await puzzleShot(page)).not.toBeNull();
  });

  it('pictures what a box as wide as the page holds, cut out of the screen', async () => {
    // A container that stretches across the page around a small picture and its field.
    const clips: unknown[] = [];
    const at = {
      first: () => at,
      count: async () => 1,
      boundingBox: async () => ({ x: 0, y: 40, width: 1_280, height: 300 }),
      scrollIntoViewIfNeeded: async () => {},
      evaluate: async () => ({ x: 492, y: 60, width: 296, height: 140 }),
      screenshot: async () => {
        throw new Error('the whole box is not pictured');
      },
    };
    const page = {
      locator: () => at,
      screenshot: async (options: { clip?: unknown }) => {
        clips.push(options.clip);
        return Buffer.from('jpeg');
      },
    } as unknown as Page;
    expect((await puzzleShot(page))?.toString()).toBe('jpeg');
    expect(clips).toEqual([{ x: 492, y: 60, width: 296, height: 140 }]);
  });

  it('gives up when even the box is larger than a puzzle', async () => {
    expect(await puzzleShot(fakePage({ width: 2_000, height: 1_200 }))).toBeNull();
  });
});
