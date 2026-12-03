import { create } from 'zustand';
import type { Palette } from '@leafbot/shared/palette';
import { desktop, type DesktopLookValue } from './desktop';
import { pageAppWindowOf } from './pageAppWindow';
import { PALETTE_VARIABLES, paletteVariables, palettesFrom } from './palette';
import { isQuickView } from './quick';

export type ThemeChoice = 'system' | 'light' | 'dark';
/** A tint over the gray surfaces; see index.css. */
export type ToneChoice = 'neutral' | 'slate' | 'leaf' | 'rose' | 'lavender' | 'peach' | 'sand';
export const TONES: readonly ToneChoice[] = ['neutral', 'slate', 'leaf', 'rose', 'lavender', 'peach', 'sand'];
const KEY = 'leafbot.theme';
const TONE_KEY = 'leafbot.tone';
const PALETTE_KEY = 'leafbot.palette';
/** In a window beside the desktop app's main one: the main window's look as it came last time. */
const LOOK_KEY = 'leafbot.look';
const media = window.matchMedia('(prefers-color-scheme: dark)');

function read(): ThemeChoice {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'light' || v === 'dark' || v === 'system' ? v : 'system';
  } catch {
    return 'system';
  }
}

function readTone(): ToneChoice {
  try {
    const v = localStorage.getItem(TONE_KEY);
    return TONES.includes(v as ToneChoice) ? (v as ToneChoice) : 'neutral';
  } catch {
    return 'neutral';
  }
}

function applyTone(tone: ToneChoice) {
  if (tone === 'neutral') delete document.documentElement.dataset.tone;
  else document.documentElement.dataset.tone = tone;
}

function readPalette(): string | null {
  try {
    return localStorage.getItem(PALETTE_KEY) || null;
  } catch {
    return null;
  }
}

/**
 * Puts the look on the page and says whether it is dark: the palette chosen when its file is in
 * the list, else the saved light, dark or system choice. A palette whose file went away (or is
 * not valid now) therefore falls back by itself, and comes back if the file does.
 */
export function apply(choice: ThemeChoice, paletteId: string | null = null, palettes: Palette[] = []) {
  if (relayed) return applyRelayed(relayed);
  const root = document.documentElement;
  const palette = paletteId ? palettes.find((p) => p.id === paletteId) : undefined;
  for (const name of PALETTE_VARIABLES) root.style.removeProperty(name);
  if (palette)
    for (const [name, value] of Object.entries(paletteVariables(palette)))
      root.style.setProperty(name, value);
  const dark = palette
    ? palette.appearance === 'dark'
    : choice === 'dark' || (choice === 'system' && media.matches);
  root.classList.toggle('dark', dark);
  return dark;
}

/**
 * The quick window and saved apps' windows of the desktop app are pages of another address than
 * the main window, so the person's choice saved there does not reach them. The app hands them the
 * main window's look instead, and it wins over anything saved here.
 */
let relayed: DesktopLookValue | null = null;

/** What the app sent, checked again before it goes into a style; null for anything else. */
function relayedFrom(raw: unknown): DesktopLookValue | null {
  if (!raw || typeof raw !== 'object') return null;
  const { dark, tone, vars } = raw as Record<string, unknown>;
  if (typeof dark !== 'boolean') return null;
  const known = vars && typeof vars === 'object' ? (vars as Record<string, unknown>) : {};
  return {
    dark,
    tone: TONES.includes(tone as ToneChoice) ? (tone as string) : null,
    vars: Object.fromEntries(
      PALETTE_VARIABLES.flatMap((name) => (typeof known[name] === 'string' ? [[name, known[name]]] : [])),
    ),
  };
}

function applyRelayed(look: DesktopLookValue) {
  const root = document.documentElement;
  for (const name of PALETTE_VARIABLES) root.style.removeProperty(name);
  for (const [name, value] of Object.entries(look.vars)) root.style.setProperty(name, value);
  root.classList.toggle('dark', look.dark);
  applyTone((look.tone as ToneChoice | null) ?? 'neutral');
  return look.dark;
}

function store(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // ignore
  }
}

interface ThemeState {
  choice: ThemeChoice;
  dark: boolean;
  tone: ToneChoice;
  /** The palette chosen, by id; null for the light, dark or system choice. */
  palette: string | null;
  /** The palettes the desktop app has in its `themes` folder; always empty elsewhere. */
  palettes: Palette[];
  setPalette(id: string): void;
  setChoice(c: ThemeChoice): void;
  setTone(t: ToneChoice): void;
}

export const useTheme = create<ThemeState>((set) => {
  const choice = read();
  const tone = readTone();
  applyTone(tone);
  return {
    choice,
    dark: apply(choice),
    tone,
    palette: readPalette(),
    palettes: [],
    setPalette: (id) => {
      store(PALETTE_KEY, id);
      const { choice: c, palettes } = useTheme.getState();
      set({ palette: id, dark: apply(c, id, palettes) });
    },
    setTone: (t) => {
      try {
        localStorage.setItem(TONE_KEY, t);
      } catch {
        // ignore
      }
      applyTone(t);
      set({ tone: t });
    },
    setChoice: (c) => {
      store(KEY, c);
      // Picking light, dark or system leaves the palette.
      try {
        localStorage.removeItem(PALETTE_KEY);
      } catch {
        // ignore
      }
      set({ choice: c, palette: null, dark: apply(c) });
    },
  };
});

media.addEventListener('change', () => {
  // The main window follows the system and reports what it shows.
  if (relayed) return;
  const { choice, palette, palettes } = useTheme.getState();
  useTheme.setState({ dark: apply(choice, palette, palettes) });
});

// Palettes exist in the desktop app only; the list follows the folder without a restart.
function takePalettes(raw: unknown) {
  const palettes = palettesFrom(raw);
  const { choice, palette } = useTheme.getState();
  useTheme.setState({ palettes, dark: apply(choice, palette, palettes) });
}
if (desktop?.themes) {
  desktop.themes.onChange(takePalettes);
  void desktop.themes.list().then(takePalettes, () => undefined);
}

function takeRelayed(raw: unknown) {
  const look = relayedFrom(raw);
  if (!look) return;
  relayed = look;
  store(LOOK_KEY, JSON.stringify(look));
  useTheme.setState({ dark: applyRelayed(look) });
}
// Only windows with no theme choice of their own: a bot's window shows the whole app, Settings too.
if (desktop?.look && (isQuickView() || pageAppWindowOf())) {
  // The look from last time draws the first frame; the app's answer follows at once.
  try {
    const kept = relayedFrom(JSON.parse(localStorage.getItem(LOOK_KEY) ?? 'null'));
    if (kept) {
      relayed = kept;
      useTheme.setState({ dark: applyRelayed(kept) });
    }
  } catch {
    // ignore
  }
  desktop.look.onChange(takeRelayed);
  void desktop.look.get().then(takeRelayed, () => undefined);
}

// The main window tells the app how it looks, for the windows beside it to look the same.
const themes = desktop?.themes;
if (themes?.report) {
  let last = '';
  const send = () => {
    const { dark, tone, palette, palettes } = useTheme.getState();
    const chosen = palette ? palettes.find((p) => p.id === palette) : undefined;
    const look: DesktopLookValue = {
      dark,
      tone: tone === 'neutral' ? null : tone,
      vars: chosen ? paletteVariables(chosen) : {},
    };
    const text = JSON.stringify(look);
    if (text === last) return;
    last = text;
    void themes.report?.(look).catch(() => undefined);
  };
  send();
  useTheme.subscribe(send);
}
