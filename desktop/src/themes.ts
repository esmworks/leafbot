import { watch, type FSWatcher } from 'node:fs';
import { mkdir, readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { parsePalette, type Palette } from '@leafbot/shared/palette';

/** A palette file is a dozen short lines; anything much bigger is not one, and is not read. */
const MAX_BYTES = 16 * 1024;
/** One save by another program often arrives as several file events; they are read once. */
const DEBOUNCE_MS = 150;

/** The valid palettes in the folder, by name. A missing folder, a half-written or invalid file gives none for that file. */
export async function readPalettes(dir: string): Promise<Palette[]> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  const found: Palette[] = [];
  for (const file of names) {
    if (!file.endsWith('.json')) continue;
    try {
      const path = join(dir, file);
      const info = await stat(path);
      if (!info.isFile() || info.size > MAX_BYTES) continue;
      const palette = parsePalette(file.slice(0, -'.json'.length), await readFile(path, 'utf8'));
      if (palette) found.push(palette);
    } catch {
      // Deleted or replaced while being read: the next change event reads the folder again.
    }
  }
  return found.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

/**
 * Calls `onChange` with the folder's palettes after each change in it (a file added, edited,
 * deleted or replaced by a rename). The folder is created when missing, so a program that
 * writes into it need not. Returns a function that stops watching.
 */
export async function watchPalettes(
  dir: string,
  onChange: (palettes: Palette[]) => void,
  debounceMs = DEBOUNCE_MS,
): Promise<() => void> {
  await mkdir(dir, { recursive: true }).catch(() => undefined);
  let timer: NodeJS.Timeout | null = null;
  let stopped = false;
  let reading = false;
  let again = false;
  const reread = async () => {
    // A change that lands during a read asks for one more read after it, so the last state wins.
    if (reading) {
      again = true;
      return;
    }
    reading = true;
    try {
      do {
        again = false;
        const palettes = await readPalettes(dir);
        if (!stopped) onChange(palettes);
      } while (again && !stopped);
    } finally {
      reading = false;
    }
  };
  const schedule = () => {
    if (stopped) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void reread(), debounceMs);
  };
  let watcher: FSWatcher | null = null;
  try {
    watcher = watch(dir, schedule);
    // Without a handler an error of the watcher (the folder removed) would end the app.
    watcher.on('error', () => undefined);
  } catch {
    // The folder cannot be watched: the list read at start stays.
  }
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    watcher?.close();
  };
}
