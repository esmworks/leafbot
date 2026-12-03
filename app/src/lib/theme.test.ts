import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** A system appearance the test can change, as macOS does when the person switches it. */
let systemDark = false;
let systemListeners: (() => void)[] = [];

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  document.documentElement.className = '';
  document.documentElement.removeAttribute('style');
  delete document.documentElement.dataset.tone;
  systemDark = false;
  systemListeners = [];
  window.matchMedia = ((query: string) => ({
    get matches() {
      return systemDark;
    },
    media: query,
    addEventListener: (_: string, fn: () => void) => systemListeners.push(fn),
    removeEventListener() {},
  })) as unknown as typeof window.matchMedia;
});

afterEach(() => {
  delete (window as { leafbotDesktop?: unknown }).leafbotDesktop;
  window.history.replaceState(null, '', '/');
});

const flush = () => new Promise((r) => setTimeout(r, 0));
const dark = () => document.documentElement.classList.contains('dark');

describe('the quick window', () => {
  it('takes the main window’s look over its own saved choice and the system', async () => {
    window.history.replaceState(null, '', '/?quick=1');
    let changed: ((look: unknown) => void) | null = null;
    (window as { leafbotDesktop?: unknown }).leafbotDesktop = {
      look: {
        get: async () => ({ dark: true, tone: 'slate', vars: { '--primary': '#22c55e', '--evil': 'x' } }),
        onChange: (fn: (look: unknown) => void) => {
          changed = fn;
          return () => undefined;
        },
      },
    };
    localStorage.setItem('leafbot.theme', 'light');
    const { useTheme } = await import('./theme');
    await flush();
    expect(dark()).toBe(true);
    expect(useTheme.getState().dark).toBe(true);
    expect(document.documentElement.dataset.tone).toBe('slate');
    expect(document.documentElement.style.getPropertyValue('--primary')).toBe('#22c55e');
    expect(document.documentElement.style.getPropertyValue('--evil')).toBe('');

    // The system turning light does not take the window away from the main one.
    systemDark = false;
    for (const fn of systemListeners) fn();
    expect(dark()).toBe(true);

    changed!({ dark: false, tone: null, vars: {} });
    expect(dark()).toBe(false);
    expect(document.documentElement.dataset.tone).toBeUndefined();
    expect(document.documentElement.style.getPropertyValue('--primary')).toBe('');
  });

  it('draws its first frame with the look it was given last time', async () => {
    window.history.replaceState(null, '', '/?quick=1');
    localStorage.setItem('leafbot.look', JSON.stringify({ dark: true, tone: null, vars: {} }));
    (window as { leafbotDesktop?: unknown }).leafbotDesktop = {
      look: { get: () => new Promise(() => undefined), onChange: () => () => undefined },
    };
    await import('./theme');
    expect(dark()).toBe(true);
  });
});

describe('a bot’s window', () => {
  it('keeps the person’s own choice, which its Settings can change', async () => {
    window.history.replaceState(null, '', '/');
    (window as { leafbotDesktop?: unknown }).leafbotDesktop = {
      look: { get: async () => ({ dark: true, tone: null, vars: {} }), onChange: () => () => undefined },
    };
    const { useTheme } = await import('./theme');
    await flush();
    expect(dark()).toBe(false);
    useTheme.getState().setChoice('dark');
    expect(dark()).toBe(true);
  });
});

describe('the main window', () => {
  it('reports its look whenever it changes', async () => {
    const report = vi.fn(async () => undefined);
    (window as { leafbotDesktop?: unknown }).leafbotDesktop = {
      themes: { list: () => new Promise(() => undefined), onChange: () => () => undefined, report },
    };
    const { useTheme } = await import('./theme');
    expect(report).toHaveBeenLastCalledWith({ dark: false, tone: null, vars: {} });
    useTheme.getState().setChoice('dark');
    useTheme.getState().setTone('leaf');
    expect(report).toHaveBeenLastCalledWith({ dark: true, tone: 'leaf', vars: {} });
    const calls = report.mock.calls.length;
    useTheme.getState().setChoice('dark');
    expect(report.mock.calls.length).toBe(calls);
  });
});
