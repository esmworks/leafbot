import { BrowserWindow, screen } from 'electron';
import { type BotMark, type CursorView, displayIndexFor, type Point } from './bot-cursor';

/**
 * The window that draws a bot's pointer: transparent, above everything, out of the way of the
 * person's own mouse and focus, and kept out of screen captures, so the bot's pictures never show
 * it. What to show and when is decided in `bot-cursor.ts`; this only does it.
 */

const SIZE = 56;

const PAGE = `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<style>
  html, body { margin: 0; background: transparent; overflow: hidden; }
  #p { position: fixed; left: 0; top: 0; width: ${SIZE}px; height: ${SIZE}px; opacity: 0;
       transform: translate(-100px, -100px); will-change: transform; }
  #p svg { display: block; filter: drop-shadow(0 1px 2px rgba(0,0,0,.45)); }
  #b { position: absolute; left: 16px; top: 18px; min-width: 18px; height: 18px; padding: 0 3px;
       border-radius: 9px; box-sizing: border-box; color: #fff; font: 700 11px/18px system-ui, sans-serif;
       text-align: center; border: 1.5px solid #fff; }
</style>
<div id="p"><svg width="24" height="24" viewBox="0 0 24 24"><path d="M3 2 L3 19 L8 14.5 L11.5 22 L14.5 20.6 L11 13.2 L18 13 Z" id="a" stroke="#fff" stroke-width="1.5" stroke-linejoin="round"/></svg><div id="b"></div></div>
<script>
  const p = document.getElementById('p'), a = document.getElementById('a'), b = document.getElementById('b');
  window.cursor = {
    show(x, y, initial, color) {
      a.setAttribute('fill', color); b.style.background = color; b.textContent = initial;
      p.style.transition = 'none'; p.style.transform = 'translate(' + x + 'px,' + y + 'px)';
      void p.offsetWidth; p.style.transition = 'opacity 120ms'; p.style.opacity = '1';
    },
    glide(x, y, ms) {
      p.style.transition = ms ? 'transform ' + ms + 'ms cubic-bezier(.3,.1,.2,1)' : 'none';
      p.style.transform = 'translate(' + x + 'px,' + y + 'px)';
    },
    hide() { p.style.transition = 'opacity 150ms'; p.style.opacity = '0'; },
  };
</script>`;

/**
 * A view backed by one window over the display that holds the pointer. The helper counts screen
 * points on a Mac, which are Electron's own, and pixels on Windows, which are turned into them.
 */
export function windowCursorView(): CursorView {
  let win: BrowserWindow | null = null;
  let ready: Promise<void> = Promise.resolve();
  let displayId: number | null = null;
  /** The window's hiding after a fade, cancelled when the pointer is shown again meanwhile. */
  let hiding: ReturnType<typeof setTimeout> | null = null;
  const keepShown = () => {
    if (hiding) clearTimeout(hiding);
    hiding = null;
  };

  const toDip = (p: Point): Point => (process.platform === 'win32' ? screen.screenToDipPoint(p) : p);

  const run = (code: string) => {
    ready = ready
      .then(() => win?.webContents.executeJavaScript(code).then(() => undefined))
      .catch(() => undefined);
  };

  const ensure = (): BrowserWindow => {
    if (win && !win.isDestroyed()) return win;
    const w = new BrowserWindow({
      width: SIZE,
      height: SIZE,
      show: false,
      frame: false,
      transparent: true,
      hasShadow: false,
      resizable: false,
      focusable: false,
      skipTaskbar: true,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    w.setIgnoreMouseEvents(true);
    w.setContentProtection(true);
    w.setAlwaysOnTop(true, 'screen-saver');
    w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    ready = w.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(PAGE)}`).catch(() => undefined);
    w.on('closed', () => {
      win = null;
      displayId = null;
    });
    win = w;
    return w;
  };

  /** Puts the window over the display that holds `p` and returns the point in its own coordinates. */
  const place = (p: Point): Point => {
    const w = ensure();
    const dip = toDip(p);
    const displays = screen.getAllDisplays();
    const display =
      displays[
        displayIndexFor(
          dip,
          displays.map((d) => d.bounds),
        )
      ] ?? screen.getPrimaryDisplay();
    if (displayId !== display.id) {
      w.setBounds(display.bounds);
      displayId = display.id;
    }
    return { x: dip.x - display.bounds.x, y: dip.y - display.bounds.y };
  };

  return {
    show(at, mark: BotMark) {
      keepShown();
      const local = place(at);
      run(
        `window.cursor.show(${local.x},${local.y},${JSON.stringify(mark.initial)},${JSON.stringify(mark.color)})`,
      );
      win?.showInactive();
    },
    glide(to, ms) {
      keepShown();
      // A glide after a hide that has not finished yet brings the window back.
      if (win && !win.isDestroyed() && !win.isVisible()) win.showInactive();
      const before = displayId;
      const local = place(to);
      // Onto another display the pointer appears there instead of gliding across the gap.
      if (before !== displayId) run(`window.cursor.glide(${local.x},${local.y},0)`);
      else run(`window.cursor.glide(${local.x},${local.y},${ms})`);
    },
    hide() {
      run('window.cursor.hide()');
      // Hidden after its fade, so the window does not stay over the screen doing nothing.
      const w = win;
      keepShown();
      hiding = setTimeout(() => {
        hiding = null;
        if (w && !w.isDestroyed()) w.hide();
      }, 250);
      hiding.unref?.();
    },
  };
}
