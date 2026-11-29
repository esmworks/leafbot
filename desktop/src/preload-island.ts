import { contextBridge, ipcRenderer } from 'electron';

/**
 * The bridge of the strip at the top of the screen (see `island.ts`): its window, the account's
 * list of servers and the tickets to open them, and this computer's own server on loopback. Only
 * what the strip needs; it signs in to nothing and changes no setting.
 */
type Answer<T> = { ok: true; data: T } | { ok: false; status: number; code: string };

const bridge = {
  account: {
    servers: (): Promise<Answer<unknown>> => ipcRenderer.invoke('leafbot:account-servers'),
    ticket: (serverId: string, jkt: string): Promise<Answer<unknown>> =>
      ipcRenderer.invoke('leafbot:account-ticket', serverId, jkt),
  },
  local: {
    here: (): Promise<{ hostId: string | null } | null> => ipcRenderer.invoke('leafbot:local-here'),
    connection: (): Promise<{ origin: string; pass: string } | null> =>
      ipcRenderer.invoke('leafbot:local-connection'),
  },
  /** Whether the pointer is over the shape, so the window takes clicks there and lets them through elsewhere. */
  islandPointer: (over: boolean): Promise<void> => ipcRenderer.invoke('leafbot:island-pointer', over),
  /** The strip folded: the keyboard goes back to the app in front. */
  islandRelease: (): Promise<void> => ipcRenderer.invoke('leafbot:island-release'),
  /** Of the servers named, those the person chose to show in the strip (in the menu bar). */
  islandFilter: (ids: string[]): Promise<string[] | null> => ipcRenderer.invoke('leafbot:island-filter', ids),
  /** Calls `fn` when the person changes which servers show; returns a function that stops it. */
  onIslandChoices: (fn: () => void): (() => void) => {
    const listener = () => fn();
    ipcRenderer.on('leafbot:island-choices', listener);
    return () => ipcRenderer.removeListener('leafbot:island-choices', listener);
  },
  /** Opens a card's conversation in the main window, on the server the card comes from. */
  islandOpen: (serverId: string, threadId: string): Promise<void> =>
    ipcRenderer.invoke('leafbot:island-open', serverId, threadId),
  /** Calls `fn` when the strip's window loses the keyboard; returns a function that stops it. */
  onIslandBlur: (fn: () => void): (() => void) => {
    const listener = () => fn();
    ipcRenderer.on('leafbot:island-blur', listener);
    return () => ipcRenderer.removeListener('leafbot:island-blur', listener);
  },
};
contextBridge.exposeInMainWorld('leafbotDesktop', bridge);
