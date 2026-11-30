import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PALETTE_COLORS, type Palette } from '@leafbot/shared/palette';
import { readPalettes, watchPalettes } from './themes';

const colors = Object.fromEntries(PALETTE_COLORS.map((k) => [k, '#102030']));
const text = (name: string, appearance = 'light') => JSON.stringify({ name, appearance, colors });
const dir = () => mkdtempSync(join(tmpdir(), 'themes-'));

describe('readPalettes', () => {
  it('lists the valid files by name and leaves out the rest', async () => {
    const d = dir();
    writeFileSync(join(d, 'b.json'), text('Beta'));
    writeFileSync(join(d, 'a.json'), text('Alpha', 'dark'));
    writeFileSync(join(d, 'broken.json'), '{"name": "x"');
    writeFileSync(join(d, 'Upper.json'), text('Upper'));
    writeFileSync(join(d, 'notes.txt'), text('Text'));
    mkdirSync(join(d, 'folder.json'));
    const found = await readPalettes(d);
    expect(found.map((p) => [p.id, p.name, p.appearance])).toEqual([
      ['a', 'Alpha', 'dark'],
      ['b', 'Beta', 'light'],
    ]);
  });

  it('gives none for a folder that is not there', async () => {
    expect(await readPalettes(join(dir(), 'missing'))).toEqual([]);
  });

  it('does not read a file far larger than a palette', async () => {
    const d = dir();
    writeFileSync(join(d, 'big.json'), text('Big') + ' '.repeat(100_000));
    expect(await readPalettes(d)).toEqual([]);
  });
});

/** Waits until the last list seen satisfies `ok`, or fails after a few seconds. */
async function until(seen: Palette[][], ok: (last: Palette[]) => boolean) {
  const end = Date.now() + 5000;
  while (Date.now() < end) {
    if (seen.length && ok(seen[seen.length - 1]!)) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`no matching list; saw ${JSON.stringify(seen.map((l) => l.map((p) => p.id)))}`);
}

describe('watchPalettes', () => {
  it('creates the folder and follows a file added, edited, replaced by a rename and deleted', async () => {
    const d = join(dir(), 'themes');
    const seen: Palette[][] = [];
    const stop = await watchPalettes(d, (l) => seen.push(l), 20);
    try {
      writeFileSync(join(d, 'one.json'), text('One'));
      await until(seen, (l) => l.length === 1 && l[0]!.name === 'One');

      writeFileSync(join(d, 'one.json'), text('One again'));
      await until(seen, (l) => l[0]?.name === 'One again');

      // A program that writes to a temporary name and renames it over the file.
      writeFileSync(join(d, 'one.tmp'), text('Renamed in'));
      renameSync(join(d, 'one.tmp'), join(d, 'one.json'));
      await until(seen, (l) => l[0]?.name === 'Renamed in');

      writeFileSync(join(d, 'one.json'), '{"name"');
      await until(seen, (l) => l.length === 0);

      writeFileSync(join(d, 'two.json'), text('Two'));
      await until(seen, (l) => l.length === 1 && l[0]!.id === 'two');
      rmSync(join(d, 'two.json'));
      await until(seen, (l) => l.length === 0);
    } finally {
      stop();
    }
  });

  it('says nothing more once stopped', async () => {
    const d = dir();
    const seen: Palette[][] = [];
    const stop = await watchPalettes(d, (l) => seen.push(l), 20);
    stop();
    writeFileSync(join(d, 'late.json'), text('Late'));
    await new Promise((r) => setTimeout(r, 200));
    expect(seen).toEqual([]);
  });
});
