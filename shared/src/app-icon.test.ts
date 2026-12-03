import { describe, expect, it } from 'vitest';
import { APP_ICON_MAX, appIcon, appIconSrc } from './app-icon';

const ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#0f766e"/><path d="M20 34l8 8 16-18" stroke="#fff" stroke-width="6" fill="none"/></svg>';

describe('appIcon', () => {
  it('takes an svg with a viewBox as it is', () => {
    expect(appIcon(ICON)).toEqual({ icon: ICON });
  });

  it('drops an xml declaration and leading comment, and adds the namespace an image needs', () => {
    const got = appIcon(
      '<?xml version="1.0"?>\n<!-- icon -->\n<svg viewBox="0 0 64 64"><circle r="9"/></svg>\n',
    );
    expect(got).toEqual({
      icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle r="9"/></svg>',
    });
  });

  it('says why an icon was not taken', () => {
    expect(appIcon('a tracker')).toEqual({ problem: 'notSvg' });
    expect(appIcon('<svg viewBox="0 0 1 1">')).toEqual({ problem: 'notSvg' });
    expect(appIcon('<svg width="64" height="64"></svg>')).toEqual({ problem: 'noViewBox' });
    expect(appIcon('<svg viewBox="0 0 1 1"><script>x()</script></svg>')).toEqual({ problem: 'script' });
    expect(appIcon('<svg viewBox="0 0 1 1" onload="x()"></svg>')).toEqual({ problem: 'script' });
    expect(appIcon('<svg viewBox="0 0 1 1"><image href="https://x.test/a.png"/></svg>')).toEqual({
      problem: 'outside',
    });
    expect(appIcon(`<svg viewBox="0 0 1 1">${' '.repeat(APP_ICON_MAX)}</svg>`)).toEqual({
      problem: 'tooLarge',
    });
  });

  it('keeps a picture drawn into the icon itself', () => {
    const inline = '<svg viewBox="0 0 1 1"><image href="data:image/png;base64,AAAA"/></svg>';
    expect('icon' in appIcon(inline)).toBe(true);
  });
});

describe('appIconSrc', () => {
  it('gives a data address an image can show', () => {
    expect(appIconSrc('<svg viewBox="0 0 1 1"/>')).toBe(
      'data:image/svg+xml;charset=utf-8,%3Csvg%20viewBox%3D%220%200%201%201%22%2F%3E',
    );
  });
});
