import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));

describe('color tone', () => {
  beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
    delete document.documentElement.dataset.tone;
  });

  it('is neutral at first and marks nothing on the page', async () => {
    const { useTheme } = await import('./theme');
    expect(useTheme.getState().tone).toBe('neutral');
    expect(document.documentElement.dataset.tone).toBeUndefined();
  });

  it('marks the page with the tone picked and keeps it on this device', async () => {
    const { useTheme } = await import('./theme');
    useTheme.getState().setTone('slate');
    expect(document.documentElement.dataset.tone).toBe('slate');
    expect(localStorage.getItem('leafbot.tone')).toBe('slate');
    useTheme.getState().setTone('neutral');
    expect(document.documentElement.dataset.tone).toBeUndefined();
  });

  it('has a tint in the stylesheet for every tone offered, or picking it would change nothing', async () => {
    const { TONES } = await import('./theme');
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'index.css'), 'utf8');
    for (const tone of TONES.filter((t) => t !== 'neutral'))
      expect(css).toContain(`:root[data-tone='${tone}']`);
  });

  it('takes the saved tone at start and ignores one it does not know', async () => {
    localStorage.setItem('leafbot.tone', 'leaf');
    expect((await import('./theme')).useTheme.getState().tone).toBe('leaf');
    vi.resetModules();
    localStorage.setItem('leafbot.tone', 'purple');
    expect((await import('./theme')).useTheme.getState().tone).toBe('neutral');
  });
});

describe('palette', () => {
  const colors = Object.fromEntries(
    [
      'canvas',
      'frame',
      'sidebar',
      'surface',
      'text',
      'textMuted',
      'border',
      'accent',
      'accentForeground',
      'success',
      'warning',
      'danger',
    ].map((k) => [k, '#123456']),
  );
  const dusk = { id: 'dusk', name: 'Dusk', appearance: 'dark' as const, colors } as never;
  const root = document.documentElement;

  beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
    root.removeAttribute('style');
    root.classList.remove('dark');
  });

  it('sets the variables and the dark class from the palette, and keeps the choice on this device', async () => {
    const { useTheme } = await import('./theme');
    useTheme.setState({ palettes: [dusk] });
    useTheme.getState().setPalette('dusk');
    expect(root.style.getPropertyValue('--background')).toBe('#123456');
    expect(root.classList.contains('dark')).toBe(true);
    expect(localStorage.getItem('leafbot.palette')).toBe('dusk');
  });

  it('falls back to the saved choice when the palette is gone, and returns when it is back', async () => {
    const { apply } = await import('./theme');
    expect(apply('light', 'dusk', [dusk])).toBe(true);
    expect(root.style.getPropertyValue('--background')).toBe('#123456');
    expect(apply('light', 'dusk', [])).toBe(false);
    expect(root.style.getPropertyValue('--background')).toBe('');
    expect(root.classList.contains('dark')).toBe(false);
    expect(apply('light', 'dusk', [dusk])).toBe(true);
  });

  it('is left by picking light, dark or system', async () => {
    const { useTheme } = await import('./theme');
    useTheme.setState({ palettes: [dusk] });
    useTheme.getState().setPalette('dusk');
    useTheme.getState().setChoice('light');
    expect(root.style.getPropertyValue('--background')).toBe('');
    expect(useTheme.getState().palette).toBeNull();
    expect(localStorage.getItem('leafbot.palette')).toBeNull();
  });
});
