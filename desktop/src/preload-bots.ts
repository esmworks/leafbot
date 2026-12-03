import { contextBridge, ipcRenderer } from 'electron';

/**
 * The bridge of the page that shows the account's servers (see `bots-page.ts`): the account calls,
 * made by this app with its own session, and the sign-in in the person's browser. Nothing of this
 * computer's own server, whose page has the other bridge. Answers come as plain objects: an error
 * thrown across the bridge would lose its status.
 */
type Answer<T> = { ok: true; data: T } | { ok: false; status: number; code: string };

const account = {
  servers: (): Promise<Answer<unknown>> => ipcRenderer.invoke('leafbot:account-servers'),
  /** The signed-in account's address and name, without its id. */
  me: (): Promise<Answer<unknown>> => ipcRenderer.invoke('leafbot:account-me'),
  ticket: (serverId: string, jkt: string): Promise<Answer<unknown>> =>
    ipcRenderer.invoke('leafbot:account-ticket', serverId, jkt),
  connectCode: (): Promise<Answer<unknown>> => ipcRenderer.invoke('leafbot:account-connect-code'),
  /** A one-time code that joins a server to this account at the end of its install. */
  installCode: (name: string): Promise<Answer<unknown>> =>
    ipcRenderer.invoke('leafbot:account-install-code', name),
  /** Opens the sign-in in the browser; resolves once the browser sent the person back, or it ended. */
  signIn: (): Promise<{ ok: true } | { ok: false; reason: string }> =>
    ipcRenderer.invoke('leafbot:account-sign-in'),
  /** Mails a six-digit sign-in code to the address. */
  emailStart: (email: string): Promise<Answer<unknown>> =>
    ipcRenderer.invoke('leafbot:account-email-start', email),
  /** Signs in with the mailed code; `onChange` follows. */
  emailVerify: (email: string, code: string): Promise<Answer<unknown>> =>
    ipcRenderer.invoke('leafbot:account-email-verify', email, code),
  /** Signs out of the account, as the menu bar's item does; `onChange` follows. */
  signOut: (): Promise<void> => ipcRenderer.invoke('leafbot:account-sign-out'),
  /** Opens a page of the website (adding a server, say) in the person's browser. */
  openWebsite: (path: string): Promise<void> => ipcRenderer.invoke('leafbot:account-website', path),
  /** Moves the window to this computer's server and opens its setup bot. */
  setupServer: (): Promise<void> => ipcRenderer.invoke('leafbot:setup-server'),
  /** Calls `fn` when the person signs in or out from the menu bar; returns a function that stops it. */
  onChange: (fn: () => void): (() => void) => {
    const listener = () => fn();
    ipcRenderer.on('leafbot:account-changed', listener);
    return () => ipcRenderer.removeListener('leafbot:account-changed', listener);
  },
};

/** This computer for the bots of the server the page shows; turning it on asks on this computer. */
type ComputerState = { helper: 'ok' | 'unsupported' | 'missing'; server: string | null; on: boolean };
const computer = {
  state: (): Promise<ComputerState | null> => ipcRenderer.invoke('leafbot:computer-state'),
  offer: (serverId: string): Promise<ComputerState | null> =>
    ipcRenderer.invoke('leafbot:computer-offer', serverId),
};

/**
 * What the page showed last of each server, kept encrypted by this app while someone is signed in
 * and forgotten when that changes.
 */
const kept = {
  read: (serverId: string): Promise<string | null> => ipcRenderer.invoke('leafbot:kept-read', serverId),
  write: (serverId: string, text: string): Promise<boolean> =>
    ipcRenderer.invoke('leafbot:kept-write', serverId, text),
  forget: (serverId: string): Promise<void> => ipcRenderer.invoke('leafbot:kept-forget', serverId),
};

/**
 * This computer's own server, reached on loopback rather than through the account: whether it runs
 * here and its id at the account when it is linked to one, and, once it is up, where it is with a
 * pass to open it. The access key itself stays in the app.
 */
const local = {
  here: (): Promise<{ hostId: string | null } | null> => ipcRenderer.invoke('leafbot:local-here'),
  connection: (): Promise<{ origin: string; pass: string } | null> =>
    ipcRenderer.invoke('leafbot:local-connection'),
  /**
   * Says whether the page shows this computer's server now, so its saved apps and links work, and
   * which server it shows, so a conversation the strip opened on that server reaches it.
   */
  shown: (on: boolean, serverId?: string): Promise<void> =>
    ipcRenderer.invoke('leafbot:local-shown', on, serverId),
  /** Sets this computer's server to run, as the menu bar's item does; true once it is set. */
  start: (): Promise<boolean> => ipcRenderer.invoke('leafbot:local-start'),
  /** Whether a link waits for this computer's server, so the page opens that one first. */
  wanted: (): Promise<boolean> => ipcRenderer.invoke('leafbot:local-wanted'),
  /** Calls `fn` when a link for this computer's server arrives while the page shows another one. */
  onWanted: (fn: () => void): (() => void) => {
    const listener = () => fn();
    ipcRenderer.on('leafbot:local-wanted', listener);
    return () => ipcRenderer.removeListener('leafbot:local-wanted', listener);
  },
  /** The account server a conversation the strip opened waits on, or null. */
  wantedServer: (): Promise<string | null> => ipcRenderer.invoke('leafbot:server-wanted'),
  /** Calls `fn` with an account server whose conversation the strip opened while the page shows another. */
  onServerWanted: (fn: (serverId: string) => void): (() => void) => {
    const listener = (_e: unknown, serverId: unknown) => {
      if (typeof serverId === 'string') fn(serverId);
    };
    ipcRenderer.on('leafbot:server-wanted', listener);
    return () => ipcRenderer.removeListener('leafbot:server-wanted', listener);
  },
};

/**
 * Colour palettes other programs put in the app's `themes` folder, checked by the app; `onChange`
 * follows each change of the folder. `report` gives the app the look this page shows.
 */
const themes = {
  list: (): Promise<unknown> => ipcRenderer.invoke('leafbot:themes-list'),
  /** Tells the app how this window looks, for its other windows to look the same. */
  report: (look: unknown): Promise<void> => ipcRenderer.invoke('leafbot:look-report', look),
  onChange: (fn: (palettes: unknown) => void): (() => void) => {
    const listener = (_e: unknown, palettes: unknown) => fn(palettes);
    ipcRenderer.on('leafbot:themes-changed', listener);
    return () => ipcRenderer.removeListener('leafbot:themes-changed', listener);
  },
};

type InstalledApp = { id: string; name: string; desktop: boolean };

const bridge = {
  framelessTitleBar: process.platform === 'darwin',
  /** The page of an account server signs in through the account, never with a key of this computer. */
  accessKey: async (): Promise<null> => null,
  setLocale: (locale: string): Promise<void> => ipcRenderer.invoke('leafbot:set-locale', locale),
  setUnread: (count: number): Promise<void> => ipcRenderer.invoke('leafbot:set-unread', count),
  account,
  computer,
  kept,
  local,
  themes,
  /** Whether the app opens at login; with `on`, sets it first. */
  openAtLogin: (on?: boolean): Promise<boolean | null> => ipcRenderer.invoke('leafbot:open-at-login', on),
  showLogs: (): Promise<void> => ipcRenderer.invoke('leafbot:show-logs'),
  /** The page reached a stage of its start: its first screen, its sidebar or its chat. */
  launchMark: (name: string, longTasks?: { count: number; totalMs: number }): Promise<void> =>
    ipcRenderer.invoke('leafbot:launch-mark', name, longTasks),
  /** The global shortcut that opens the quick window, or null when none was free. */
  quickKey: (): Promise<string | null> => ipcRenderer.invoke('leafbot:quick-key'),
  /** Calls `fn` when the menu bar's Settings item is chosen; returns a function that stops it. */
  onOpenSettings: (fn: () => void): (() => void) => {
    const listener = () => fn();
    ipcRenderer.on('leafbot:open-settings', listener);
    return () => ipcRenderer.removeListener('leafbot:open-settings', listener);
  },
  // This computer's server's own: they answer only while the page shows it (`local.shown`).
  /** The chat a `leafbot://` link asked to open, once; null when there is none. */
  takeLink: (): Promise<{ kind: 'thread' | 'bot' | 'room' | 'app' | 'setup'; id: string } | null> =>
    ipcRenderer.invoke('leafbot:take-link'),
  /** Calls `fn` when a link arrives while the page is open; returns a function that stops it. */
  onOpenLink: (fn: () => void): (() => void) => {
    const listener = () => fn();
    ipcRenderer.on('leafbot:open-link', listener);
    return () => ipcRenderer.removeListener('leafbot:open-link', listener);
  },
  /** Opens a bot's chat in a window of its own; false where that is not possible (another server's page). */
  openBot: (id: string): Promise<boolean> => ipcRenderer.invoke('leafbot:open-bot', id),
  /** Opens a saved app in a window of its own. */
  openApp: (id: string): Promise<void> => ipcRenderer.invoke('leafbot:open-app', id),
  /** The saved apps installed on this computer; null where launchers cannot be made here. */
  appInstalls: (): Promise<InstalledApp[] | null> => ipcRenderer.invoke('leafbot:app-installs'),
  /** Installs a saved app on this computer, or renames its launchers. */
  installApp: (id: string, name: string): Promise<InstalledApp | null> =>
    ipcRenderer.invoke('leafbot:app-install', id, name),
  uninstallApp: (id: string): Promise<void> => ipcRenderer.invoke('leafbot:app-uninstall', id),
  /** Puts an installed app on the Desktop, or takes it off; adding it installs it first. */
  appOnDesktop: (id: string, name: string, on: boolean): Promise<InstalledApp | null> =>
    ipcRenderer.invoke('leafbot:app-desktop', id, name, on),
};
contextBridge.exposeInMainWorld('leafbotDesktop', bridge);
