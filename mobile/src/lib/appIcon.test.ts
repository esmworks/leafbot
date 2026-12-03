import { describe, expect, it } from 'vitest';
import { appIconUri } from './appIcon';

const decode = (uri: string) => {
  const bin = atob(uri.slice(uri.indexOf(',') + 1));
  return new TextDecoder().decode(Uint8Array.from(bin, (ch) => ch.charCodeAt(0)));
};

describe('appIconUri', () => {
  it('gives a base64 SVG address that reads back as the same markup', () => {
    const icon =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect fill="#0f766e" width="64" height="64"/></svg>';
    const uri = appIconUri(icon);
    expect(uri.startsWith('data:image/svg+xml;base64,')).toBe(true);
    expect(decode(uri)).toBe(icon);
  });

  it('keeps text outside ASCII, as a bot may write in its icon', () => {
    const icon =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><text>₺ %50 ığüşöç</text></svg>';
    expect(decode(appIconUri(icon))).toBe(icon);
  });
});
