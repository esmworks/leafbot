/**
 * How the bots' browser in this app names itself to sites. It is the app's own Chromium, and sites
 * weigh every way it differs from Chrome: Electron and the app add their names to the user agent,
 * give the full version where Chrome gives only the major one, and send no client-hint headers at
 * all, although the page's `navigator.userAgentData` has them. Bot guards such as Cloudflare's check
 * refuse a browser whose headers and page disagree, so the headers here repeat what the page says.
 */

/**
 * The user agent of Chrome of the same version on this system, built whole rather than cut out of
 * Electron's: the app's name may hold a space, and Chrome's form is fixed (`Chrome/<major>.0.0.0`,
 * the platform part Chromium freezes per system).
 */
export function chromeUserAgent(electronUserAgent: string, chromeVersion: string): string {
  const platform =
    /^Mozilla\/5\.0 \(([^)]*)\)/.exec(electronUserAgent)?.[1] ?? 'Macintosh; Intel Mac OS X 10_15_7';
  const major = Number.parseInt(chromeVersion, 10);
  return `Mozilla/5.0 (${platform}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

// Chromium picks the made-up brand that keeps sites from matching brand lists exactly from these,
// by the major version (see Chromium's GetGreasedUserAgentBrandVersion).
const GREASE_CHARS = [' ', '(', ':', '-', '.', '/', ')', ';', '=', '?', '_'];
const GREASE_VERSIONS = ['8', '99', '24'];

/**
 * The brand list as Chromium without Google's brand gives it, in its order: the made-up brand and
 * "Chromium". `full` gives full versions, as `Sec-CH-UA-Full-Version-List` does.
 */
export function brandList(chromeVersion: string, full: boolean): { brand: string; version: string }[] {
  const major = Number.parseInt(chromeVersion, 10);
  const greaseVersion = GREASE_VERSIONS[major % GREASE_VERSIONS.length]!;
  const grease = {
    brand: `Not${GREASE_CHARS[major % GREASE_CHARS.length]}A${GREASE_CHARS[(major + 1) % GREASE_CHARS.length]}Brand`,
    version: full ? `${greaseVersion}.0.0.0` : greaseVersion,
  };
  const chromium = { brand: 'Chromium', version: full ? chromeVersion : String(major) };
  return major % 2 === 0 ? [grease, chromium] : [chromium, grease];
}

const brandHeader = (list: { brand: string; version: string }[]) =>
  list.map((b) => `"${b.brand}";v="${b.version}"`).join(', ');

const platformName = (platform: NodeJS.Platform) =>
  platform === 'darwin' ? 'macOS' : platform === 'win32' ? 'Windows' : 'Linux';

/** The hints Chrome sends with every request to a secure page. */
export function lowEntropyHints(chromeVersion: string, platform: NodeJS.Platform): Record<string, string> {
  return {
    'sec-ch-ua': brandHeader(brandList(chromeVersion, false)),
    'sec-ch-ua-mobile': '?0',
    'sec-ch-ua-platform': `"${platformName(platform)}"`,
  };
}

export interface HintSystem {
  chromeVersion: string;
  platform: NodeJS.Platform;
  arch: string;
  /** The operating system's version, e.g. `26.1.0` on a Mac. */
  systemVersion: string;
}

/**
 * The hints a site asks for with `Accept-CH`, each with the value the page's
 * `getHighEntropyValues()` gives. Windows gives no platform version: Chrome reports a number of the
 * system's own contract there, which the app cannot work out.
 */
export function highEntropyHints(system: HintSystem): Record<string, string> {
  const hints: Record<string, string> = {
    'sec-ch-ua-full-version-list': brandHeader(brandList(system.chromeVersion, true)),
    'sec-ch-ua-full-version': `"${system.chromeVersion}"`,
    'sec-ch-ua-model': '""',
    'sec-ch-ua-wow64': '?0',
    'sec-ch-ua-form-factors': '"Desktop"',
  };
  const arch = system.arch === 'arm64' ? 'arm' : system.arch === 'x64' ? 'x86' : null;
  if (arch) {
    hints['sec-ch-ua-arch'] = `"${arch}"`;
    hints['sec-ch-ua-bitness'] = '"64"';
  }
  if (system.platform === 'linux') hints['sec-ch-ua-platform-version'] = '""';
  else if (system.platform === 'darwin') {
    const m = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(system.systemVersion);
    if (m) hints['sec-ch-ua-platform-version'] = `"${m[1]}.${m[2] ?? 0}.${m[3] ?? 0}"`;
  }
  return hints;
}

/** The hint names an answer's `Accept-CH` header lists, in lower case; null when it has none. */
export function acceptCh(headers: Record<string, string[] | string> | undefined): string[] | null {
  for (const [name, value] of Object.entries(headers ?? {})) {
    if (name.toLowerCase() !== 'accept-ch') continue;
    return (Array.isArray(value) ? value.join(',') : value)
      .split(',')
      .map((n) => n.trim().toLowerCase())
      .filter(Boolean);
  }
  return null;
}

/**
 * The hints each site last asked for (`Accept-CH` on one of its pages). Chrome sends them only on
 * that site's requests from its own pages, and an answer with an empty list takes them back. Held
 * in memory for the app's run, the least recently asked sites dropped past a limit.
 */
export class HintMemory {
  private bySite = new Map<string, Set<string>>();
  constructor(private limit = 256) {}

  remember(pageUrl: string, names: string[]) {
    const site = originOf(pageUrl);
    if (!site) return;
    this.bySite.delete(site);
    if (names.length === 0) return;
    this.bySite.set(site, new Set(names));
    for (const oldest of this.bySite.keys()) {
      if (this.bySite.size <= this.limit) break;
      this.bySite.delete(oldest);
    }
  }

  /** What a request to `url` made by a page at `pageUrl` carries: nothing across sites. */
  forRequest(url: string, pageUrl: string): Set<string> | undefined {
    const site = originOf(url);
    return site && site === originOf(pageUrl) ? this.bySite.get(site) : undefined;
  }
}

function originOf(url: string): string | null {
  try {
    const u = new URL(url);
    return u.origin === 'null' ? null : u.origin;
  } catch {
    return null;
  }
}

/** Whether Chrome sends client hints to this address: a secure page, or one on this computer. */
export function hintsGoTo(url: string): boolean {
  try {
    const u = new URL(url);
    if (u.protocol === 'https:') return true;
    return u.protocol === 'http:' && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname);
  } catch {
    return false;
  }
}

/**
 * The request headers with the hints Chrome would add: the low-entropy ones always, and those the
 * site asked for with `Accept-CH`. A hint the request already has stays as it is.
 */
export function withHints(
  headers: Record<string, string>,
  low: Record<string, string>,
  high: Record<string, string>,
  asked: Set<string> | undefined,
): Record<string, string> {
  const have = new Set(Object.keys(headers).map((k) => k.toLowerCase()));
  const out = { ...headers };
  for (const [k, v] of Object.entries(low)) if (!have.has(k)) out[k] = v;
  if (asked) for (const [k, v] of Object.entries(high)) if (asked.has(k) && !have.has(k)) out[k] = v;
  return out;
}

/**
 * The languages a page of the app reads in `navigator.languages`, in that order: the app's own
 * language, then the system's. Chromium weighs them itself in `Accept-Language`. A value that is no
 * language tag (Linux's `C` locale) is left out, as pages' `Intl` throws on it.
 */
export function pageLanguages(appLocale: string, system: readonly string[]): string {
  const list: string[] = [];
  for (const raw of [appLocale, ...system]) {
    const tag = raw.replace('_', '-');
    if (/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(tag) && !list.includes(tag)) list.push(tag);
  }
  if (!list.length) list.push('en-US', 'en');
  return list.join(',');
}
