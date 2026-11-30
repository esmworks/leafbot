import { describe, expect, it } from 'vitest';
import { PALETTE_COLORS, parsePalette } from './palette';

const colors = Object.fromEntries(PALETTE_COLORS.map((k) => [k, '#112233']));
const file = (over: Record<string, unknown> = {}) =>
  JSON.stringify({ name: 'Dusk', appearance: 'dark', colors, ...over });

describe('parsePalette', () => {
  it('reads a complete palette and takes its id from the file name', () => {
    expect(parsePalette('dusk-2', file())).toEqual({
      id: 'dusk-2',
      name: 'Dusk',
      appearance: 'dark',
      colors,
    });
  });

  it('takes colours with an alpha part', () => {
    const p = parsePalette('a', file({ colors: { ...colors, border: '#ffffff1a' } }));
    expect(p?.colors.border).toBe('#ffffff1a');
  });

  it('ignores ids other than lowercase letters, digits and dashes', () => {
    for (const id of ['Dusk', 'my theme', 'a_b', '..', '']) expect(parsePalette(id, file())).toBeNull();
  });

  it('rejects text that is not JSON, such as a half-written file', () => {
    expect(parsePalette('a', file().slice(0, 40))).toBeNull();
    expect(parsePalette('a', '[]')).toBeNull();
    expect(parsePalette('a', 'null')).toBeNull();
  });

  it('rejects a missing name, a wrong appearance or a missing colour', () => {
    expect(parsePalette('a', file({ name: ' ' }))).toBeNull();
    expect(parsePalette('a', file({ appearance: 'auto' }))).toBeNull();
    const rest: Record<string, string> = { ...colors };
    delete rest.danger;
    expect(parsePalette('a', file({ colors: rest }))).toBeNull();
  });

  it('rejects colours that are not #rrggbb or #rrggbbaa, so nothing else reaches a style', () => {
    for (const bad of ['red', '#fff', '#12345', '#1234567', 'url(x)', '#112233; x:y', 12])
      expect(parsePalette('a', file({ colors: { ...colors, text: bad } }))).toBeNull();
  });
});
