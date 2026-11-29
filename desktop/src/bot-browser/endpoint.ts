import { randomBytes } from 'node:crypto';

/**
 * One bot's browser as the server's Playwright sees it: the browser end of the DevTools protocol,
 * answered here over the bot's tabs in this app. Chrome answers this end itself; a tab of the app
 * has only its own debugger, which speaks for its page and the frames and workers in it. So the
 * browser's own commands (which tabs there are, a new tab, closing one, cookies, downloads) are
 * answered here, and each page session the server uses is a real session the tab's debugger opened
 * to its page: its commands and events go through as they are, separate from every other session,
 * as they would in Chrome.
 *
 * The server sees only this bot's tabs, never the app's own windows or another bot's tabs.
 */

/** A page of the bot's browser. */
export interface Tab {
  readonly targetId: string;
  /** The tab that opened this one (a sign-in pop-up's page), while that one is open. */
  readonly openerId: string | undefined;
  url(): string;
  title(): string;
  /** Opens a session of its own to the page and gives its id. */
  attach(): Promise<string>;
  detach(sessionId: string): Promise<void>;
  /** A command on one of the page's sessions, or of a frame or worker attached in it. */
  send(method: string, params: unknown, sessionId: string): Promise<unknown>;
  close(): void;
}

/** A cookie as the DevTools protocol writes it. */
export interface CdpCookie {
  name: string;
  value: string;
  domain?: string;
  path?: string;
  url?: string;
  expires?: number;
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: 'Strict' | 'Lax' | 'None';
  [k: string]: unknown;
}

/** What the endpoint asks of the app's side of one bot's browser. */
export interface BotBrowser {
  /** The browser context id the bot's tabs report. */
  readonly contextId: string;
  tabs(): Tab[];
  /** Opens a tab and resolves once it takes commands. */
  openTab(url: string): Promise<Tab>;
  /** Where downloads go; null refuses them. */
  setDownloads(to: { path: string } | null): void;
  cancelDownload(guid: string): void;
  getCookies(): Promise<CdpCookie[]>;
  setCookies(cookies: CdpCookie[]): Promise<void>;
  clearCookies(): Promise<void>;
  /** Shows a tab's window to the person (the last tab when none is named). */
  showWindow(targetId: string | undefined): Promise<void>;
  hideWindow(): Promise<void>;
  /** The size the pages are drawn at. */
  viewport(): { width: number; height: number };
}

export interface EndpointInfo {
  /** `Chrome/<version>`. */
  product: string;
  userAgent: string;
  v8: string;
}

type Message = { id: number; method: string; params?: Record<string, unknown>; sessionId?: string };

class CdpError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

/** The browser's own commands that need no answer beyond success. */
const ACCEPTED = new Set([
  'Browser.grantPermissions',
  'Browser.resetPermissions',
  'Browser.setWindowBounds',
  'Target.setDiscoverTargets',
  'Target.activate',
]);

/** A session the server holds to a tab, and the session it was opened from ('' is the browser's). */
interface Held {
  tab: Tab;
  parent: string;
}

export class CdpEndpoint {
  private autoAttach = false;
  private sessions = new Map<string, Held>();
  /** Each tab's session from the browser's automatic attach, once it is being opened. */
  private announced = new Map<Tab, Promise<void>>();
  /** Sessions of the browser itself (`Target.attachToBrowserTarget`). */
  private browserSessions = new Set<string>();
  private downloadEvents = false;
  private closed = false;

  constructor(
    private browser: BotBrowser,
    private out: (message: object) => void,
    private info: EndpointInfo,
    /** A browser command this endpoint does not know, for the log. */
    private unknown: (method: string) => void = () => {},
  ) {}

  /** A message from the server's Playwright. */
  async receive(raw: string): Promise<void> {
    let m: Message;
    try {
      m = JSON.parse(raw) as Message;
    } catch {
      return;
    }
    if (typeof m?.id !== 'number' || typeof m.method !== 'string') return;
    const sid = m.sessionId;
    const params = m.params ?? {};
    const answer = (body: object) => this.send({ id: m.id, ...body, ...(sid && { sessionId: sid }) });
    try {
      let result: unknown;
      if (!sid || this.browserSessions.has(sid))
        result = await this.browserCommand(m.method, params, sid ?? '');
      else {
        const held = this.sessions.get(sid);
        if (!held) throw new CdpError(-32001, 'Session with given id not found.');
        result = await held.tab.send(m.method, params, sid);
      }
      answer({ result: result ?? {} });
    } catch (err) {
      const code = err instanceof CdpError ? err.code : -32000;
      answer({ error: { code, message: err instanceof Error ? err.message : String(err) } });
    }
  }

  /** A tab came: one the server opened, or a pop-up a page opened. */
  tabOpened(tab: Tab) {
    void this.announce(tab).catch(() => {});
  }

  /** An event on one of a tab's sessions; events of the app's own session to it are not passed. */
  tabEvent(tab: Tab, method: string, params: Record<string, unknown>, sessionId: string | undefined) {
    if (!sessionId || !this.sessions.has(sessionId)) return;
    if (method === 'Target.attachedToTarget' && typeof params.sessionId === 'string') {
      this.sessions.set(params.sessionId, { tab, parent: sessionId });
    } else if (method === 'Target.detachedFromTarget' && typeof params.sessionId === 'string') {
      this.sessions.delete(params.sessionId);
    }
    this.send({ method, params, sessionId });
  }

  tabClosed(tab: Tab) {
    this.announced.delete(tab);
    const gone = [...this.sessions].filter(([, h]) => h.tab === tab);
    for (const [id] of gone) this.sessions.delete(id);
    // Each session the server opened to the page hears it end, on the session it was opened from.
    for (const [id, h] of gone) {
      if (h.parent && !this.browserSessions.has(h.parent)) continue;
      this.send({
        method: 'Target.detachedFromTarget',
        params: { sessionId: id, targetId: tab.targetId },
        ...(h.parent && { sessionId: h.parent }),
      });
    }
  }

  downloadBegan(e: { tab: Tab; guid: string; url: string; suggestedFilename: string }) {
    if (!this.downloadEvents) return;
    this.send({
      method: 'Browser.downloadWillBegin',
      // A page's main frame has the id of its target.
      params: { frameId: e.tab.targetId, guid: e.guid, url: e.url, suggestedFilename: e.suggestedFilename },
    });
  }

  downloadProgress(e: { guid: string; totalBytes: number; receivedBytes: number; state: string }) {
    if (this.downloadEvents) this.send({ method: 'Browser.downloadProgress', params: e });
  }

  /** The person closed the shown window; the server hears it on its own browser sessions. */
  windowHidden() {
    for (const sessionId of this.browserSessions)
      this.send({ method: 'LeafBot.windowHidden', params: {}, sessionId });
  }

  dispose() {
    this.closed = true;
  }

  private send(message: object) {
    if (!this.closed) this.out(message);
  }

  private targetInfo(tab: Tab) {
    return {
      targetId: tab.targetId,
      type: 'page',
      title: tab.title(),
      url: tab.url(),
      attached: true,
      canAccessOpener: !!tab.openerId,
      ...(tab.openerId && { openerId: tab.openerId }),
      browserContextId: this.browser.contextId,
    };
  }

  /** Tells the server of a tab with a session of its own to it, once. */
  private announce(tab: Tab): Promise<void> {
    if (!this.autoAttach) return Promise.resolve();
    let p = this.announced.get(tab);
    if (!p) {
      p = tab.attach().then((sessionId) => {
        if (this.announced.get(tab) !== p) return void tab.detach(sessionId).catch(() => {});
        this.sessions.set(sessionId, { tab, parent: '' });
        this.send({
          method: 'Target.attachedToTarget',
          params: { sessionId, targetInfo: this.targetInfo(tab), waitingForDebugger: false },
        });
      });
      this.announced.set(tab, p);
    }
    return p;
  }

  private tab(targetId: unknown): Tab {
    const tab = this.browser.tabs().find((t) => t.targetId === targetId);
    if (!tab) throw new CdpError(-32602, 'No target with given id found');
    return tab;
  }

  private async browserCommand(method: string, p: Record<string, unknown>, from: string): Promise<unknown> {
    if (ACCEPTED.has(method)) return {};
    switch (method) {
      case 'Browser.getVersion':
        return {
          protocolVersion: '1.3',
          product: this.info.product,
          revision: '',
          userAgent: this.info.userAgent,
          jsVersion: this.info.v8,
        };
      case 'Target.setAutoAttach':
        if (from) return {};
        this.autoAttach = p.autoAttach === true;
        // The tabs already open are announced before the answer, as Chrome does: Playwright counts
        // the pages it has once the answer is in.
        await Promise.all(this.browser.tabs().map((t) => this.announce(t)));
        return {};
      case 'Target.getTargetInfo':
        if (p.targetId === undefined) {
          return {
            targetInfo: {
              targetId: 'browser',
              type: 'browser',
              title: '',
              url: '',
              attached: true,
              canAccessOpener: false,
            },
          };
        }
        return { targetInfo: this.targetInfo(this.tab(p.targetId)) };
      case 'Target.getTargets':
        return { targetInfos: this.browser.tabs().map((t) => this.targetInfo(t)) };
      case 'Target.getBrowserContexts':
        return { browserContextIds: [this.browser.contextId] };
      case 'Target.createTarget': {
        const tab = await this.browser.openTab(typeof p.url === 'string' && p.url ? p.url : 'about:blank');
        // Announced before the answer: Playwright looks the page up by the id it gets.
        await this.announce(tab);
        return { targetId: tab.targetId };
      }
      case 'Target.closeTarget':
        this.tab(p.targetId).close();
        return { success: true };
      case 'Target.attachToBrowserTarget': {
        const sessionId = randomBytes(16).toString('hex').toUpperCase();
        this.browserSessions.add(sessionId);
        return { sessionId };
      }
      case 'Target.attachToTarget': {
        const tab = this.tab(p.targetId);
        const sessionId = await tab.attach();
        this.sessions.set(sessionId, { tab, parent: from });
        return { sessionId };
      }
      case 'Target.detachFromTarget': {
        const id = typeof p.sessionId === 'string' ? p.sessionId : '';
        if (this.browserSessions.delete(id)) return {};
        const held = this.sessions.get(id);
        if (held) {
          this.sessions.delete(id);
          await held.tab.detach(id).catch(() => {});
        }
        return {};
      }
      case 'Target.createBrowserContext':
        throw new CdpError(-32000, 'A bot has one browser context.');
      case 'Browser.setDownloadBehavior':
        this.downloadEvents = p.eventsEnabled === true;
        this.browser.setDownloads(
          p.behavior === 'deny' || typeof p.downloadPath !== 'string' ? null : { path: p.downloadPath },
        );
        return {};
      case 'Browser.cancelDownload':
        if (typeof p.guid === 'string') this.browser.cancelDownload(p.guid);
        return {};
      case 'Browser.getWindowForTarget':
      case 'Browser.getWindowBounds': {
        const { width, height } = this.browser.viewport();
        return { windowId: 1, bounds: { left: 0, top: 0, width, height, windowState: 'normal' } };
      }
      case 'Storage.getCookies':
        return { cookies: await this.browser.getCookies() };
      case 'Storage.setCookies':
        await this.browser.setCookies(Array.isArray(p.cookies) ? (p.cookies as CdpCookie[]) : []);
        return {};
      case 'Storage.clearCookies':
        await this.browser.clearCookies();
        return {};
      case 'LeafBot.showWindow':
        await this.browser.showWindow(typeof p.targetId === 'string' ? p.targetId : undefined);
        return {};
      case 'LeafBot.hideWindow':
        await this.browser.hideWindow();
        return {};
      case 'Browser.close':
        for (const tab of this.browser.tabs()) tab.close();
        return {};
      default:
        this.unknown(method);
        throw new CdpError(-32601, `'${method}' wasn't found`);
    }
  }
}
