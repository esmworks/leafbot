import {
  helperDriver,
  jpegShot,
  localShot,
  MAC_KEY_CODES,
  MAC_REQUEST_MS,
  MAC_SHOT_MAX,
  type MacDriver,
  type MacShot,
} from './mac';

/**
 * The person's own Windows computer, used by bots the same way as a Mac: the helper is a Windows
 * PowerShell script (`desktop/native/person-computer.ps1`), and the requests are the Mac's, with
 * the keys turned into Windows virtual-key codes on the way.
 */

/** Windows virtual-key codes by the key names the bots' tools know (see `MAC_KEY_CODES`). */
export const WINDOWS_KEYS: Record<string, number> = {
  ...Object.fromEntries([...'abcdefghijklmnopqrstuvwxyz'].map((c) => [c, c.toUpperCase().charCodeAt(0)])),
  ...Object.fromEntries([...'0123456789'].map((c) => [c, c.charCodeAt(0)])),
  ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`f${i + 1}`, 0x70 + i])),
  return: 0x0d,
  tab: 0x09,
  space: 0x20,
  backspace: 0x08,
  escape: 0x1b,
  delete: 0x2e,
  home: 0x24,
  end: 0x23,
  page_up: 0x21,
  page_down: 0x22,
  left: 0x25,
  up: 0x26,
  right: 0x27,
  down: 0x28,
  // The punctuation keys of a US layout; Windows names them by place, as macOS's codes do.
  minus: 0xbd,
  equal: 0xbb,
  comma: 0xbc,
  period: 0xbe,
  slash: 0xbf,
  semicolon: 0xba,
  apostrophe: 0xde,
  bracketleft: 0xdb,
  bracketright: 0xdd,
  backslash: 0xdc,
  grave: 0xc0,
};

/**
 * Modifiers on Windows. A bot's `ctrl` is Control, as people say it there; `cmd` (also `win`,
 * `super`) is the Windows key, and `alt` is Alt. Fn never reaches Windows, so it is left out.
 */
export const WINDOWS_MODIFIERS: Record<string, number | null> = {
  command: 0x5b,
  control: 0x11,
  option: 0x12,
  shift: 0x10,
  fn: null,
};

/** macOS key codes, as the server sends them, to Windows virtual-key codes. */
const BY_MAC_CODE = new Map<number, number>(
  Object.entries(MAC_KEY_CODES).flatMap(([name, code]) => {
    const vk = WINDOWS_KEYS[name];
    return vk === undefined ? [] : [[code, vk] as [number, number]];
  }),
);

/** A key request for Windows, or null when its key has no Windows twin. */
export function windowsKey(req: {
  code: number;
  modifiers: string[];
}): { vk: number; modifiers: number[] } | null {
  const vk = BY_MAC_CODE.get(req.code);
  if (vk === undefined) return null;
  const modifiers: number[] = [];
  for (const m of req.modifiers) {
    const code = WINDOWS_MODIFIERS[m];
    if (code === undefined) return null;
    if (code !== null && !modifiers.includes(code)) modifiers.push(code);
  }
  return { vk, modifiers };
}

/** Windows virtual-key codes, as the server counts keys: macOS's codes. */
const MAC_CODE_BY_VK = new Map<number, number>([...BY_MAC_CODE].map(([mac, vk]) => [vk, mac]));

/**
 * A recording's answer from the Windows helper, its key steps counted in the Mac's key codes as
 * the Mac's helper counts them, so the server reads one shape. A key with no twin is left out.
 */
export function macWatchAnswer(r: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(r.steps)) return r;
  const steps = r.steps.flatMap((raw: unknown) => {
    if (!raw || typeof raw !== 'object' || (raw as { kind?: unknown }).kind !== 'key') return [raw];
    const { vk, ...rest } = raw as Record<string, unknown>;
    const code = MAC_CODE_BY_VK.get(Number(vk));
    return code === undefined ? [] : [{ ...rest, code }];
  });
  return { ...r, steps };
}

/** Passes requests to the Windows helper, with keys in Windows' codes. */
export function windowsDriver(helper: MacDriver): MacDriver {
  return {
    async send(req) {
      if (req.op === 'watch_read' || req.op === 'watch_stop') return macWatchAnswer(await helper.send(req));
      if (req.op !== 'key') return helper.send(req);
      const key = windowsKey({
        code: Number(req.code),
        modifiers: Array.isArray(req.modifiers) ? req.modifiers.map(String) : [],
      });
      if (!key) return { ok: false, error: 'badRequest' };
      return helper.send({ op: 'key', ...key });
    },
    close: () => helper.close(),
  };
}

/**
 * Takes the picture with the helper itself, which encodes it as JPEG; a busy screen that is too
 * large for one message is taken again at lower quality.
 */
export function helperShot(helper: MacDriver, max = MAC_SHOT_MAX): MacShot {
  return async (size) => {
    for (const quality of [70, 45]) {
      const r = await helper.send({ op: 'shot', ...size, quality });
      if (r.ok !== true || typeof r.data !== 'string') throw new Error(String(r.error ?? 'failed'));
      if (r.data.length <= max) return { data: r.data, mimeType: 'image/jpeg' };
    }
    throw new Error('picture too large');
  };
}

/** Starts Windows PowerShell on the helper script, with no window and no profile of the person's. */
export function windowsHelper(script: string, timeoutMs = MAC_REQUEST_MS): MacDriver {
  return helperDriver('powershell.exe', timeoutMs, [
    '-NoLogo',
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    script,
  ]);
}

/** The file name of the Linux helper: a Node program, run on the app's own Node. */
export const LINUX_HELPER = 'person-computer-linux.cjs';

/** Turns a PNG (base64) into a JPEG of exactly `size` and `quality` (0–100), base64 again. */
export type ToJpeg = (png: string, size: { width: number; height: number }, quality: number) => string;

/**
 * Takes the picture with the Linux helper, which gives PNG (the driver's screen capture has no other
 * form). For the network the picture must be a JPEG of a size that fits one message: `toJpeg`, which
 * the desktop app has with Electron's image tools, makes it; without it only a PNG small enough goes.
 */
export function linuxShot(
  helper: MacDriver,
  picture: 'png' | 'jpeg',
  toJpeg?: ToJpeg,
  max = MAC_SHOT_MAX,
): MacShot {
  return async (size) => {
    const r = await helper.send({ op: 'shot', ...size });
    if (r.ok !== true || typeof r.data !== 'string') throw new Error(String(r.error ?? 'failed'));
    if (picture === 'png')
      return { data: r.data, mimeType: r.mimeType === 'image/jpeg' ? 'image/jpeg' : 'image/png' };
    if (toJpeg) {
      for (const quality of [70, 45]) {
        const data = toJpeg(r.data, size, quality);
        if (data.length <= max) return { data, mimeType: 'image/jpeg' };
      }
    } else if (r.data.length <= max) {
      return { data: r.data, mimeType: 'image/png' };
    }
    throw new Error('picture too large');
  };
}

/** Starts the Linux helper on the app's own Node, with the program at `script`. */
export function linuxHelper(script: string, timeoutMs = MAC_REQUEST_MS): MacDriver {
  return helperDriver(process.execPath, timeoutMs, [script], { ELECTRON_RUN_AS_NODE: '1' });
}

/**
 * Starts the helper at `path`: the macOS program, the Windows PowerShell script (`.ps1`), or the Linux
 * Node program (`person-computer-linux.cjs`). `picture` is how a Mac takes its screen's picture: PNG
 * where the server runs on it, JPEG to send across the network. The Windows helper always gives JPEG.
 */
export function startHelper(
  path: string,
  picture: 'png' | 'jpeg',
  toJpeg?: ToJpeg,
): { driver: MacDriver; shot: MacShot } {
  if (path.toLowerCase().endsWith('.ps1')) {
    const helper = windowsHelper(path);
    return { driver: windowsDriver(helper), shot: helperShot(helper) };
  }
  if (path.endsWith(LINUX_HELPER)) {
    const helper = linuxHelper(path);
    return { driver: helper, shot: linuxShot(helper, picture, toJpeg) };
  }
  return { driver: helperDriver(path), shot: picture === 'png' ? localShot() : jpegShot() };
}
