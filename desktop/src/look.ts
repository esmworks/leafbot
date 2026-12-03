import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * How the main window looks: dark or light, the tint over its grays and the colours of a chosen
 * palette. The main window shows the page of the account's servers, whose storage keeps the
 * person's choice; the quick window and saved apps' windows are pages of other addresses that
 * cannot read it, so the main window reports its look here and they take it from here.
 */
export interface Look {
  dark: boolean;
  tone: string | null;
  vars: Record<string, string>;
}

const FILE = 'look.json';
const MAX_VARS = 64;

/** What a page sent, checked; null for anything that is not a look. */
export function parseLook(raw: unknown): Look | null {
  if (!raw || typeof raw !== 'object') return null;
  const { dark, tone, vars } = raw as Record<string, unknown>;
  if (typeof dark !== 'boolean') return null;
  if (tone !== null && (typeof tone !== 'string' || !/^[a-z]{1,20}$/.test(tone))) return null;
  if (!vars || typeof vars !== 'object' || Array.isArray(vars)) return null;
  const entries = Object.entries(vars as Record<string, unknown>);
  if (entries.length > MAX_VARS) return null;
  const checked: Record<string, string> = {};
  for (const [name, value] of entries) {
    // Colour values only: what goes into a style property, never a way out of it.
    if (!/^--[a-z0-9-]{1,48}$/.test(name)) return null;
    if (typeof value !== 'string' || value.length > 200 || /[;{}<>\\]/.test(value)) return null;
    checked[name] = value;
  }
  return { dark, tone, vars: checked };
}

export const sameLook = (a: Look | null, b: Look | null) => JSON.stringify(a) === JSON.stringify(b);

/** The look kept from the last run, so a window opened before the main page reports starts right. */
export function readLook(dir: string): Look | null {
  try {
    return parseLook(JSON.parse(readFileSync(join(dir, FILE), 'utf8')));
  } catch {
    return null;
  }
}

export function writeLook(dir: string, look: Look) {
  try {
    writeFileSync(join(dir, FILE), JSON.stringify(look));
  } catch {
    // Kept for the next start only; this run has it in memory.
  }
}

/** A window's colour before its page draws, so it does not flash the other theme. */
export const lookBackground = (dark: boolean) => (dark ? '#1b1b1b' : '#fafafa');
