/** Bridge exposed by the desktop shell's preload script; absent in a normal browser. */
interface DesktopBridge {
  accessKey(): Promise<string | null>;
  /**
   * Shows the servers of the person's Leaf Bot account in the window, where they sign in to their
   * account through their browser. Missing in older shells.
   */
  openAccount?(): Promise<void>;
  /** Tells the shell the app's language, for its menu and windows. Missing in older shells. */
  setLocale?(locale: string): Promise<void>;
  /** Puts the number of bots with unread replies on the app icon (0 clears it). Missing in older shells. */
  setUnread?(count: number): Promise<void>;
  /** Whether a bot is working, so the shell keeps a computer running the server awake. Missing in older shells. */
  setBusy?(busy: boolean): Promise<void>;
  /** Shows the desktop app's log file in the file manager. Missing in older shells. */
  showLogs?(): Promise<void>;
  /** Whether the app opens when the person logs in; with `on`, sets it first. Missing in older shells. */
  openAtLogin?(on?: boolean): Promise<boolean | null>;
  /** Calls `fn` when Settings is chosen in the menu bar; returns a function that stops it. Missing in older shells. */
  onOpenSettings?(fn: () => void): () => void;
  /** The chat a `leafbot://` link asked to open, once. Missing in older shells. */
  takeLink?(): Promise<{ kind: 'thread' | 'bot' | 'room' | 'app' | 'setup'; id: string } | null>;
  /**
   * Opens a bot's chat in a window of its own; false where the shell cannot (the page of another
   * server than this computer's own). Missing in older shells.
   */
  openBot?(id: string): Promise<boolean>;
  /** Opens a saved app in a window of its own. Missing in older shells. */
  openApp?(id: string): Promise<void>;
  /**
   * The saved apps installed on this computer; null where launchers cannot be made (another
   * server's page, an app run from source). Missing in older shells.
   */
  appInstalls?(): Promise<InstalledApp[] | null>;
  /** Installs a saved app on this computer, or renames its launchers. Missing in older shells. */
  installApp?(id: string, name: string): Promise<InstalledApp | null>;
  uninstallApp?(id: string): Promise<void>;
  /** Puts an installed app on the Desktop or takes it off; adding installs it first. Missing in older shells. */
  appOnDesktop?(id: string, name: string, on: boolean): Promise<InstalledApp | null>;
  /** Calls `fn` when a link arrives while the page is open. Missing in older shells. */
  onOpenLink?(fn: () => void): () => void;
  /** Puts the quick window away. Missing in older shells. */
  quickHide?(): Promise<void>;
  /** Opens a conversation in the main window, from the quick window. Missing in older shells. */
  openThread?(id: string): Promise<void>;
  /** The global shortcut that opens the quick window, or null when none was free. Missing in older shells. */
  quickKey?(): Promise<string | null>;
  /** Calls `fn` each time the quick window is shown again. Missing in older shells. */
  onQuickShown?(fn: () => void): () => void;
  /** The strip at the top of the screen: whether the pointer is over its shape. Missing in older shells. */
  islandPointer?(over: boolean): Promise<void>;
  /** The strip folded: the keyboard goes back to the app in front. Missing in older shells. */
  islandRelease?(): Promise<void>;
  /**
   * The strip: opens a card's conversation in the main window, on the server it comes from
   * (`this-computer` for this computer's own), which the window moves to first. Missing in older shells.
   */
  islandOpen?(serverId: string, threadId: string): Promise<void>;
  /** The strip: of the servers named, those the person chose to show. Missing in older shells. */
  islandFilter?(ids: string[]): Promise<string[] | null>;
  /** The strip: calls `fn` when the person changes which servers show. Missing in older shells. */
  onIslandChoices?(fn: () => void): () => void;
  /** Calls `fn` when the strip's window loses the keyboard. Missing in older shells. */
  onIslandBlur?(fn: () => void): () => void;
  /** Tells the shell this page reached a stage of its start, for the launch times. Missing in older shells. */
  launchMark?(
    name: 'first-paint' | 'sidebar' | 'chat',
    longTasks?: { count: number; totalMs: number },
  ): Promise<void>;
  /** The window has no title bar; the page leaves room for the window buttons. Missing in older shells. */
  framelessTitleBar?: boolean;
  /**
   * On the page of the account's servers only: the account, reached by the desktop app with its own
   * session, and the sign-in in the person's browser.
   */
  account?: DesktopAccount;
  /** On the page of the account's servers only: this computer, for the bots of the server shown. Missing in older shells. */
  computer?: DesktopComputer;
  /** On the page of the account's servers only: what it showed last of each server, kept encrypted. Missing in older shells. */
  kept?: DesktopKept;
  /** On the page of the account's servers only: this computer's own server. Missing in older shells. */
  local?: DesktopLocal;
  /** On the page of the account's servers only: colour palettes from the app's `themes` folder. Missing in older shells. */
  themes?: DesktopThemes;
  /** In the quick window and saved apps' windows only: the main window's look. Missing in older shells. */
  look?: DesktopLook;
}

/**
 * The desktop app's `themes` folder: its palettes (already checked there), and each change of the
 * folder. `report` tells the app how the main window looks; missing in older shells.
 */
export interface DesktopThemes {
  list(): Promise<unknown>;
  onChange(fn: (palettes: unknown) => void): () => void;
  report?(look: DesktopLookValue): Promise<void>;
}

/** How the main window looks, as the desktop app hands it to its other windows. */
export interface DesktopLookValue {
  dark: boolean;
  tone: string | null;
  vars: Record<string, string>;
}

/** In the quick window and saved apps' windows: the main window's look, and each change of it. */
export interface DesktopLook {
  get(): Promise<unknown>;
  onChange(fn: (look: unknown) => void): () => void;
}

/**
 * This computer's own server on the desktop app's local way in. `here` says whether one runs here
 * (null when not) with its id at the account when it is linked to one, so the page lists it once;
 * `connection` waits for it to be up and gives its address with a pass that opens one connection.
 * The access key stays in the desktop app.
 */
export interface DesktopLocal {
  here(): Promise<{ hostId: string | null } | null>;
  connection(): Promise<{ origin: string; pass: string } | null>;
  /**
   * Says whether the page shows this computer's server now, so its saved apps and links work, and
   * which server it shows, so a conversation opened from the strip for that server reaches it.
   */
  shown?(on: boolean, serverId?: string): Promise<void>;
  /** Sets this computer's server to run, as the menu bar's item does; true once it is set. Missing in older shells. */
  start?(): Promise<boolean>;
  /** Whether a link waits for this computer's server, so the page opens that one first. */
  wanted?(): Promise<boolean>;
  /** Calls `fn` when a link for this computer's server arrives while the page shows another one. */
  onWanted?(fn: () => void): () => void;
  /** The account server a conversation opened from the strip waits on, or null. Missing in older shells. */
  wantedServer?(): Promise<string | null>;
  /** Calls `fn` with an account server a conversation waits on (opened from the strip). Missing in older shells. */
  onServerWanted?(fn: (serverId: string) => void): () => void;
}

/**
 * This computer as the desktop app offers it to an account server's bots: whether it can be
 * offered (`unsupported` on a system without computer use, `missing` when the app lacks its
 * helper), the server it is offered to (null while none was chosen), and whether the offer is on.
 */
export type DesktopComputerState = {
  helper: 'ok' | 'unsupported' | 'missing';
  server: string | null;
  on: boolean;
};

/** What the page of an account server showed last, kept by the desktop app while someone is signed in. */
export interface DesktopKept {
  read(serverId: string): Promise<string | null>;
  write(serverId: string, text: string): Promise<boolean>;
  forget(serverId: string): Promise<void>;
}

export interface DesktopComputer {
  state(): Promise<DesktopComputerState | null>;
  /**
   * Offers this computer to that server's bots, after the app asks on this computer; when it is
   * already on for that server, connects it again without asking.
   */
  offer(serverId: string): Promise<DesktopComputerState | null>;
}

/** An account call's answer as the desktop app hands it over: the status stays with an error. */
export type DesktopAnswer<T> = { ok: true; data: T } | { ok: false; status: number; code: string };

export interface DesktopAccount {
  servers(): Promise<DesktopAnswer<unknown>>;
  /** The signed-in account's address and name, without its id. Missing in older shells. */
  me?(): Promise<DesktopAnswer<unknown>>;
  ticket(serverId: string, jkt: string): Promise<DesktopAnswer<unknown>>;
  connectCode(): Promise<DesktopAnswer<unknown>>;
  /** A one-time code that joins a server to this account at the end of its install. Missing in older shells. */
  installCode?(name: string): Promise<DesktopAnswer<unknown>>;
  /** Opens the sign-in in the browser; resolves once the browser sent the person back, or it ended. */
  signIn(): Promise<{ ok: true } | { ok: false; reason: string }>;
  /** Mails a six-digit sign-in code to the address. Missing in older shells. */
  emailStart?(email: string): Promise<DesktopAnswer<unknown>>;
  /** Signs in with the mailed code; `onChange` follows. Missing in older shells. */
  emailVerify?(email: string, code: string): Promise<DesktopAnswer<unknown>>;
  /** Signs out of the account, as the menu bar's item does; `onChange` follows. Missing in older shells. */
  signOut?(): Promise<void>;
  /** Opens a page of the website in the person's browser. */
  openWebsite(path: string): Promise<void>;
  /**
   * Moves the window to this computer's server and opens its setup bot, which installs Leaf Bot on
   * a server over SSH. Missing in older shells.
   */
  setupServer?(): Promise<void>;
  /** Calls `fn` when the person signs in or out from the menu bar; returns a function that stops it. */
  onChange(fn: () => void): () => void;
}

/** Shells made before the rename offer the bridge under its old name only. */
const shell = window as unknown as { leafbotDesktop?: DesktopBridge; yumakbotDesktop?: DesktopBridge };
export const desktop = shell.leafbotDesktop ?? shell.yumakbotDesktop ?? null;

/** A saved app with a launcher on this computer, and whether it is on the Desktop too. */
export type InstalledApp = { id: string; name: string; desktop: boolean };
