import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  islandBounds,
  islandServerShown,
  islandShape,
  islandUrl,
  readIsland,
  readIslandOn,
  writeIsland,
  writeIslandOn,
} from './island';

const screen = (y: number, bar: number, x = 0) => ({
  bounds: { x, y, width: 1512, height: 982 },
  workArea: { x, y: y + bar, width: 1512, height: 982 - bar },
});

describe('islandBounds', () => {
  it('hangs from the top edge, centred', () => {
    expect(islandBounds(screen(0, 37))).toEqual({ x: 456, y: 0, width: 600, height: 480 });
  });

  it('follows a display placed beside or above the main one', () => {
    expect(islandBounds(screen(-982, 25, 1512))).toEqual({ x: 1968, y: -982, width: 600, height: 480 });
  });

  it('never runs past a small display', () => {
    const small = { bounds: { x: 0, y: 0, width: 400, height: 300 } };
    expect(islandBounds(small)).toEqual({ x: 0, y: 0, width: 400, height: 300 });
  });
});

describe('islandShape', () => {
  it('sees the notch in a tall menu bar', () => {
    expect(islandShape(screen(0, 37))).toEqual({ bar: 37, notch: true });
  });

  it('takes a plain menu bar for one without a notch', () => {
    expect(islandShape(screen(0, 24))).toEqual({ bar: 24, notch: false });
  });

  it('falls back when the display shows no menu bar', () => {
    expect(islandShape(screen(0, 0))).toEqual({ bar: 32, notch: false });
  });
});

describe('islandUrl', () => {
  it('names the page and the shape of the bar', () => {
    expect(islandUrl('http://127.0.0.1:4319', { bar: 37, notch: true })).toBe(
      'http://127.0.0.1:4319/?island=1&bar=37&notch=1',
    );
    expect(islandUrl('http://127.0.0.1:4319', { bar: 24, notch: false })).toBe(
      'http://127.0.0.1:4319/?island=1&bar=24',
    );
  });

  it('keeps the path of the page of the account servers, on the app scheme', () => {
    expect(islandUrl('leafbot-app://bots/bots/', { bar: 37, notch: true })).toBe(
      'leafbot-app://bots/bots/?island=1&bar=37&notch=1',
    );
  });
});

describe('the on and off setting', () => {
  it('is on until turned off, and an unreadable file counts as on', () => {
    const dir = mkdtempSync(join(tmpdir(), 'island-'));
    try {
      expect(readIslandOn(dir)).toBe(true);
      writeIslandOn(dir, false);
      expect(readIslandOn(dir)).toBe(false);
      writeIslandOn(dir, true);
      expect(readIslandOn(dir)).toBe(true);
      writeFileSync(join(dir, 'island.json'), '{');
      expect(readIslandOn(dir)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the servers the strip shows', () => {
  it('shows every server until one is turned off, and keeps the choices with the on and off', () => {
    const dir = mkdtempSync(join(tmpdir(), 'island-'));
    try {
      const first = readIsland(dir);
      expect(islandServerShown(first, 'a')).toBe(true);
      writeIsland(dir, { ...first, servers: { a: false } });
      writeIslandOn(dir, false);
      const later = readIsland(dir);
      expect(later.on).toBe(false);
      expect(islandServerShown(later, 'a')).toBe(false);
      expect(islandServerShown(later, 'b')).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('leaves out servers added later when the person says so, but not those chosen', () => {
    const setting = { on: true, servers: { a: true }, newServers: false };
    expect(islandServerShown(setting, 'a')).toBe(true);
    expect(islandServerShown(setting, 'b')).toBe(false);
  });

  it('drops choices that are not yes or no', () => {
    const dir = mkdtempSync(join(tmpdir(), 'island-'));
    try {
      writeFileSync(
        join(dir, 'island.json'),
        JSON.stringify({ servers: { a: 'no', b: false }, newServers: 1 }),
      );
      expect(readIsland(dir)).toEqual({ on: true, servers: { b: false }, newServers: true });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
