import { EMOJI_JOINER } from './skill-scan';

/**
 * Text a person reads one way and a computer reads another. A command on a card is checked for
 * these before it is allowed: a zero-width or direction-changing character can hide what runs, a
 * tag character can carry words nobody sees, and a Cyrillic letter inside a Latin word makes one
 * program look like another.
 *
 * Stricter than the check on skills (`skillWarnings`): a command has no business holding the
 * marks some languages write with (ZWNJ, LRM, RLM) or a stray control character.
 */
const INVISIBLE = new RegExp(
  // eslint-disable-next-line no-misleading-character-class -- the classes name these characters on purpose
  [
    // Controls other than tab, line feed and carriage return; and the C1 controls.
    '[\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F\\u007F-\\u009F]',
    // Soft hyphen, combining grapheme joiner, Arabic letter mark, Mongolian vowel separator.
    '[\\u00AD\\u034F\\u061C\\u180E]',
    // Zero-width spaces and joiners, direction marks and overrides, invisible operators, isolates.
    '[\\u200B-\\u200F\\u202A-\\u202E\\u2060-\\u2064\\u2066-\\u206F]',
    // Line and paragraph separators, byte-order mark, annotation marks, blank-looking fillers.
    '[\\u2028\\u2029\\uFEFF\\uFFF9-\\uFFFB\\u115F\\u1160\\u3164\\uFFA0]',
    // Tag characters and variation selectors that carry no letter.
    '[\\u{E0000}-\\u{E007F}\\u{E0100}-\\u{E01EF}]',
  ].join('|'),
  'gu',
);

/** A word that mixes Latin letters with Cyrillic or Greek ones that look like them. */
const LATIN = /\p{Script=Latin}/u;
const LOOKALIKE = /[\p{Script=Cyrillic}\p{Script=Greek}]/u;

export interface HiddenText {
  /** The invisible characters found, once each, as `U+200B`. */
  codes: string[];
  /** The words that mix scripts. */
  mixed: string[];
}

const code = (ch: string) => `U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`;

/** What `text` hides, or null when nothing looks off. */
export function hiddenText(text: string): HiddenText | null {
  // A file's leading byte-order mark is not a hidden character.
  const plain = (text.startsWith('﻿') ? text.slice(1) : text).replace(EMOJI_JOINER, '$1');
  const codes = [...new Set([...plain.matchAll(INVISIBLE)].map((m) => code(m[0])))];
  const words = plain.split(/[\s"'`=:/\\|;&()<>,]+/);
  const mixed = [...new Set(words.filter((w) => LATIN.test(w) && LOOKALIKE.test(w)))];
  return codes.length || mixed.length ? { codes, mixed } : null;
}

/** The text with each invisible character written out as `<U+200B>`, so it can be seen. */
export function revealHidden(text: string): string {
  return text.replace(INVISIBLE, (ch) => `<${code(ch)}>`);
}

/** Every string a step carries (nested ones too): what a card shows, and what it does not. */
function strings(value: unknown, out: string[] = [], depth = 0): string[] {
  if (typeof value === 'string') out.push(value);
  else if (depth < 6 && Array.isArray(value)) for (const v of value) strings(v, out, depth + 1);
  else if (depth < 6 && value && typeof value === 'object')
    for (const v of Object.values(value)) strings(v, out, depth + 1);
  return out;
}

/** What the words of a step (its command, path, address, any text) hide, or null. */
export function hiddenInInput(input: Record<string, unknown>): HiddenText | null {
  return hiddenText(strings(input).join('\n'));
}
