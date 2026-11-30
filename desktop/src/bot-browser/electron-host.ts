import { CONSENT_SCRIPT, CONSENT_STOP, mayRefuse } from '@leafbot/shared/browser-consent';
import { randomUUID } from 'node:crypto';
import { release } from 'node:os';
import { join } from 'node:path';
import {
  app,
  BrowserWindow,
  type Cookie,
  type CookiesSetDetails,
  type DownloadItem,
  type Session,
  session,
  type WebContents,
} from 'electron';
import type { BotBrowser, CdpCookie, CdpEndpoint, Tab } from './endpoint';
import {
  chromeUserAgent,
  highEntropyHints,
  HintMemory,
  acceptCh,
  hintsGoTo,
  lowEntropyHints,
  pageLanguages,
  withHints,
} from './identity';

/** The size every bot's page is drawn at, as the server's own browsers are (see server VIEWPORT). */
export const VIEWPORT = { width: 1280, height: 800 };

/** The sessions of the bots' browsers, so the app's own rules for its windows leave them be. */
const botSessions = new WeakSet<Session>();

/** Whether these contents are a page of a bot's browser rather than one of the app's own. */
export const isBotContents = (contents: WebContents) => botSessions.has(contents.session);

/**
 * The storage of a bot's browser: its cookies, site data and cache, kept across starts. A bot on a
 * profile uses the profile's storage, so the bots on it share sign-ins; the id is a UUID
 * from the server, and a bot in no profile keeps one of its own.
 */
export const partitionOf = (botId: string, profileId?: string | null) =>
  `persist:leafbot-${profileId ? `profile-${profileId}` : `bot-${botId.replace(/[^A-Za-z0-9_-]/g, '_')}`}`;

const chrome = process.versions.chrome;
const lowHints = lowEntropyHints(chrome, process.platform);
const highHints = highEntropyHints({
  chromeVersion: chrome,
  platform: process.platform,
  arch: process.arch,
  systemVersion: process.platform === 'darwin' ? (process.getSystemVersion?.() ?? release()) : release(),
});

export const userAgentFor = (ses: Session) => chromeUserAgent(ses.getUserAgent(), chrome);

/** What the open connection of a bot hears from its browser. */
type Listener = Pick<
  CdpEndpoint,
  'tabOpened' | 'tabEvent' | 'tabClosed' | 'downloadBegan' | 'downloadProgress' | 'windowHidden'
>;

interface Prepared {
  ses: Session;
  /** The browser of the bot's open connection; set and cleared as connections come and go. */
  current: ElectronBotBrowser | null;
}

/** Each bot's place in a storage, by bot and profile: bots on one profile hold one each. */
const prepared = new Map<string, Prepared>();
/** The storages set up in this run, by partition: two bots on one profile share one session. */
const storages = new Map<string, Session>();

/** The app is quitting: a shown window closes for real instead of hiding. */
let quitting = false;
app.on('before-quit', () => {
  quitting = true;
});
/**
 * A page a bot's page opens (a pop-up) is made by the opener's renderer, which gives it the app's
 * fallback identity, Electron's name in it, whatever its session says. So the fallback becomes
 * Chrome's, and the app's own session keeps the identity it has: its windows still name themselves
 * Leaf Bot (the list of signed-in devices tells the app by it). Called before any bot's page opens.
 */
export function useChromeFallback() {
  const own = session.defaultSession;
  own.setUserAgent(own.getUserAgent());
  app.userAgentFallback = chromeUserAgent(app.userAgentFallback, chrome);
}
// A pop-up's contents are also told as they are made, for the identity they report themselves.
app.on('web-contents-created', (_e, contents) => {
  if (botSessions.has(contents.session)) contents.setUserAgent(userAgentFor(contents.session));
});

/**
 * A storage set up once per run of the app: Chrome's identity, no permissions, downloads only
 * where the server asks, and its way out through the server's proxy. The session's handlers are
 * set here and only here, because a profile's session serves every bot on it: a second set would
 * replace the request hooks and answer each download twice.
 */
function storage(partition: string): Session {
  const have = storages.get(partition);
  if (have) return have;
  const ses = session.fromPartition(partition);
  botSessions.add(ses);
  const hints = new HintMemory();
  // Pages read `navigator.languages` from the app's language and then the system's; the session's
  // own list sets only the `Accept-Language` header. Sites compare the two, so the header gets the
  // same list in the same order.
  ses.setUserAgent(userAgentFor(ses), pageLanguages(app.getLocale(), app.getPreferredSystemLanguages()));
  const userAgent = userAgentFor(ses);
  ses.webRequest.onBeforeSendHeaders((d, cb) => {
    // A pop-up's first request leaves before the app can give its contents an identity; every
    // request carries Chrome's, whichever contents made it.
    const headers = { ...d.requestHeaders, 'User-Agent': userAgent };
    if (!hintsGoTo(d.url)) return cb({ requestHeaders: headers });
    const page = d.webContents?.getURL() ?? '';
    const asked = hints.forRequest(d.url, d.resourceType === 'mainFrame' ? d.url : page);
    cb({ requestHeaders: withHints(headers, lowHints, highHints, asked) });
  });
  ses.webRequest.onHeadersReceived((d, cb) => {
    const names = d.resourceType === 'mainFrame' ? acceptCh(d.responseHeaders) : null;
    if (names) hints.remember(d.url, names);
    cb({});
  });
  // Nothing is granted: no camera, microphone, location, notifications, and no other program
  // opened for a link (`openExternal`) — the page runs inside the app, on the person's computer.
  ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  ses.setPermissionCheckHandler(() => false);
  // A download belongs to the bot whose tab started it, whichever bots share the storage.
  ses.on('will-download', (e, item, wc) => {
    const owner = [...prepared.values()].find((p) => p.ses === ses && p.current?.holds(wc))?.current;
    if (!owner) return e.preventDefault();
    owner.download(e, item, wc);
  });
  storages.set(partition, ses);
  return ses;
}

/** A bot's place in its storage, made once per run of the app. */
function prepare(botId: string, profileId?: string | null): Prepared {
  const key = `${botId}:${profileId ?? ''}`;
  const have = prepared.get(key);
  if (have) return have;
  const p: Prepared = { ses: storage(partitionOf(botId, profileId)), current: null };
  prepared.set(key, p);
  return p;
}

/** Forgets what the bot's browser keeps (sign-ins, site data, cache): the bot was removed. */
export async function forgetBot(botId: string) {
  const p = prepare(botId);
  p.current?.closeAll();
  await p.ses.clearStorageData();
  await p.ses.clearCache();
}

/**
 * Forgets what a profile's storage keeps: the profile was cleared or deleted. The browsers of the
 * bots on it close first, so no open page writes the old sign-ins back.
 */
export async function forgetProfile(profileId: string) {
  const ses = storage(partitionOf('', profileId));
  for (const p of prepared.values()) if (p.ses === ses) p.current?.closeAll();
  await ses.clearStorageData();
  await ses.clearCache();
}

/** A tab: a hidden window of the app with the bot's storage. */
class WindowTab implements Tab {
  closing = false;
  constructor(
    readonly win: BrowserWindow,
    readonly targetId: string,
    readonly openerId: string | undefined,
  ) {}

  get contents() {
    return this.win.webContents;
  }
  url() {
    return this.win.isDestroyed() ? '' : this.contents.getURL();
  }
  title() {
    return this.win.isDestroyed() ? '' : this.contents.getTitle();
  }
  async attach() {
    const r = (await this.contents.debugger.sendCommand('Target.attachToTarget', {
      targetId: this.targetId,
      flatten: true,
    })) as { sessionId: string };
    return r.sessionId;
  }
  async detach(sessionId: string) {
    if (this.win.isDestroyed()) return;
    await this.contents.debugger.sendCommand('Target.detachFromTarget', { sessionId });
  }
  send(method: string, params: unknown, sessionId: string) {
    if (this.win.isDestroyed()) return Promise.reject(new Error('Target closed'));
    return this.contents.debugger.sendCommand(method, params as object, sessionId) as Promise<unknown>;
  }
  close() {
    if (this.win.isDestroyed()) return;
    this.closing = true;
    this.win.destroy();
  }
}

const windowOptions = (ses: Session): Electron.BrowserWindowConstructorOptions => ({
  show: false,
  width: VIEWPORT.width,
  height: VIEWPORT.height,
  useContentSize: true,
  // Drawn while hidden, so the server's screencast has frames and the page counts as shown.
  paintWhenInitiallyHidden: true,
  title: 'Leaf Bot',
  webPreferences: {
    session: ses,
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    webviewTag: false,
    spellcheck: false,
    // Timers, animations and the page's visibility as in a window in front: a hidden window is
    // otherwise slowed, and sites' checks read a page that is never visible as a program.
    backgroundThrottling: false,
    preload: join(__dirname, 'bot-page.cjs'),
  },
});

/** One bot's browser while the server is connected to it. */
export class ElectronBotBrowser implements BotBrowser {
  readonly contextId: string;
  private open: WindowTab[] = [];
  private downloadsTo: string | null = null;
  private downloads = new Map<string, DownloadItem>();
  private proxySet: Promise<void>;
  private p: Prepared;
  private listener: Listener | null = null;
  /** The tab whose window the person was shown, until it hides again. */
  private shown: WindowTab | null = null;

  constructor(
    readonly botId: string,
    proxy: string | null,
    readonly profileId: string | null = null,
  ) {
    this.p = prepare(botId, profileId);
    this.p.current?.closeAll();
    this.p.current = this;
    this.contextId = `leafbot-${botId}`;
    // The server's SOCKS checks each address the browser connects to, this computer's and the local
    // network's too: Chromium would otherwise go straight to those, around the proxy.
    this.proxySet = this.p.ses
      .setProxy(proxy ? { proxyRules: proxy, proxyBypassRules: '<-loopback>' } : { mode: 'direct' })
      .then(() => this.p.ses.closeAllConnections());
  }

  listen(l: Listener) {
    this.listener = l;
  }

  tabs(): Tab[] {
    return this.open;
  }

  viewport() {
    return VIEWPORT;
  }

  async openTab(url: string): Promise<Tab> {
    await this.proxySet;
    const win = new BrowserWindow(windowOptions(this.p.ses));
    // A first page to attach to: a window that has loaded nothing has no page target yet.
    await win.loadURL('about:blank');
    const tab = await this.adopt(win, undefined);
    if (url !== 'about:blank') void win.loadURL(url).catch(() => {});
    return tab;
  }

  /** Takes a window of the bot's storage as a tab: its debugger, its pop-ups, its end. */
  private async adopt(win: BrowserWindow, openerId: string | undefined): Promise<WindowTab> {
    const wc = win.webContents;
    if (process.platform === 'darwin') win.excludedFromShownWindowsMenu = true;
    // WebRTC would otherwise send UDP around the proxy and show sites this computer's address.
    wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
    wc.debugger.attach('1.3');
    const { targetInfo } = (await wc.debugger.sendCommand('Target.getTargetInfo')) as {
      targetInfo: { targetId: string };
    };
    const tab = new WindowTab(win, targetInfo.targetId, openerId);
    this.open.push(tab);
    wc.debugger.on('message', (_e, method, params, sessionId) => {
      this.listener?.tabEvent(tab, method, params as Record<string, unknown>, sessionId || undefined);
    });
    wc.setWindowOpenHandler(() => ({
      action: 'allow',
      overrideBrowserWindowOptions: windowOptions(this.p.ses),
    }));
    wc.on('did-create-window', (child) => {
      void this.adopt(child, tab.targetId)
        .then((t) => {
          this.listener?.tabOpened(t);
          // While the person has the window, a sign-in pop-up it opens is theirs to see too.
          if (this.shown?.win.isVisible() && !child.isDestroyed()) child.show();
        })
        .catch(() => child.destroy());
    });
    // A cookie box over the page is refused by the browser, as in the server's own browser: the
    // server's steps and reads do not spend themselves on it. A window the person is shown keeps
    // its box, which is theirs to answer.
    wc.on('dom-ready', () => {
      if (this.shown?.win.isVisible() || !mayRefuse(wc.getURL())) return;
      void wc.executeJavaScript(CONSENT_SCRIPT).catch(() => undefined);
    });
    // The window the person was shown hides again when they close it; the bot's tab stays. Any
    // other window (a pop-up that closes itself once signed in) closes for real.
    win.on('close', (e) => {
      if (tab !== this.shown || tab.closing || quitting || !win.isVisible()) return;
      e.preventDefault();
      this.hideAll();
      this.listener?.windowHidden();
    });
    win.on('closed', () => {
      this.open = this.open.filter((t) => t !== tab);
      this.listener?.tabClosed(tab);
    });
    return tab;
  }

  setDownloads(to: { path: string } | null) {
    this.downloadsTo = to?.path ?? null;
  }

  cancelDownload(guid: string) {
    this.downloads.get(guid)?.cancel();
  }

  /** Whether one of this browser's tabs shows these contents. */
  holds(wc: WebContents): boolean {
    return this.open.some((t) => !t.win.isDestroyed() && t.contents === wc);
  }

  download(e: Electron.Event, item: DownloadItem, wc: WebContents) {
    const tab = this.open.find((t) => !t.win.isDestroyed() && t.contents === wc);
    if (!this.downloadsTo || !tab) return e.preventDefault();
    const guid = randomUUID();
    // Saved under the name the server's Playwright looks for; no save dialog.
    item.setSavePath(join(this.downloadsTo, guid));
    this.downloads.set(guid, item);
    this.listener?.downloadBegan({ tab, guid, url: item.getURL(), suggestedFilename: item.getFilename() });
    const progress = (state: string) =>
      this.listener?.downloadProgress({
        guid,
        totalBytes: item.getTotalBytes(),
        receivedBytes: item.getReceivedBytes(),
        state,
      });
    item.on('updated', () => progress('inProgress'));
    item.once('done', (_e, state) => {
      this.downloads.delete(guid);
      progress(state === 'completed' ? 'completed' : 'canceled');
    });
  }

  async getCookies(): Promise<CdpCookie[]> {
    return (await this.p.ses.cookies.get({})).map(toCdpCookie);
  }

  async setCookies(cookies: CdpCookie[]) {
    for (const c of cookies) await this.p.ses.cookies.set(fromCdpCookie(c));
  }

  async clearCookies() {
    await this.p.ses.clearStorageData({ storages: ['cookies'] });
  }

  async showWindow(targetId: string | undefined) {
    const tab = this.open.find((t) => t.targetId === targetId) ?? this.open.at(-1);
    if (!tab || tab.win.isDestroyed()) throw new Error('No tab to show');
    this.shown = tab;
    // The person has the window now: a box on it is theirs, so the script stops looking.
    void tab.contents.executeJavaScript(CONSENT_STOP).catch(() => undefined);
    tab.win.setContentSize(VIEWPORT.width, VIEWPORT.height);
    tab.win.center();
    tab.win.show();
    tab.win.focus();
    app.focus({ steal: true });
  }

  async hideWindow() {
    this.hideAll();
  }

  private hideAll() {
    this.shown = null;
    for (const t of this.open) if (!t.win.isDestroyed() && t.win.isVisible()) t.win.hide();
  }

  /** The server left: its tabs close; what the bot signed in to stays in its storage. */
  closeAll() {
    for (const item of this.downloads.values()) item.cancel();
    for (const t of [...this.open]) t.close();
    this.open = [];
    this.listener = null;
    if (this.p.current === this) this.p.current = null;
    void this.p.ses.cookies.flushStore().catch(() => {});
  }
}

const SAME_SITE: Record<string, CdpCookie['sameSite']> = {
  strict: 'Strict',
  lax: 'Lax',
  no_restriction: 'None',
};

function toCdpCookie(c: Cookie): CdpCookie {
  const sameSite = SAME_SITE[c.sameSite];
  return {
    name: c.name,
    value: c.value,
    domain: c.domain ?? '',
    path: c.path ?? '/',
    expires: c.expirationDate ?? -1,
    size: c.name.length + c.value.length,
    httpOnly: !!c.httpOnly,
    secure: !!c.secure,
    session: !!c.session,
    ...(sameSite && { sameSite }),
  };
}

function fromCdpCookie(c: CdpCookie): CookiesSetDetails {
  const host = (c.domain ?? '').replace(/^\./, '');
  const url = c.url ?? `${c.secure ? 'https' : 'http'}://${host}${c.path ?? '/'}`;
  const sameSite =
    c.sameSite === 'Strict'
      ? 'strict'
      : c.sameSite === 'Lax'
        ? 'lax'
        : c.sameSite === 'None'
          ? 'no_restriction'
          : undefined;
  return {
    url,
    name: c.name,
    value: c.value,
    ...(c.domain && { domain: c.domain }),
    ...(c.path && { path: c.path }),
    ...(c.secure !== undefined && { secure: c.secure }),
    ...(c.httpOnly !== undefined && { httpOnly: c.httpOnly }),
    ...(typeof c.expires === 'number' && c.expires > 0 && { expirationDate: c.expires }),
    ...(sameSite && { sameSite }),
  };
}
