import {
  addPiece,
  hasGap,
  type LiveStream,
  type LiveText,
  seedStream,
  type StarterId,
  type TurnState,
} from '@leafbot/shared';
import { create } from 'zustand';
import { type Connection } from './connection';
import { offers } from './transport';

export type SettingsTab =
  | 'profile'
  | 'people'
  | 'general'
  | 'providers'
  | 'connection'
  | 'channels'
  | 'permissions'
  | 'computer'
  | 'vault'
  | 'memory'
  | 'services'
  | 'routines'
  | 'groups'
  | 'import'
  | 'usage'
  | 'records'
  | 'about';

/**
 * Sidebar widths in px. Below the snap point the sidebar folds into an avatar-only rail, wide
 * enough that the window buttons at its top left keep as much room on their right as on their left.
 */
export const SIDEBAR = { rail: 96, min: 240, max: 480, default: 340 } as const;
const SIDEBAR_SNAP = (SIDEBAR.rail + SIDEBAR.min) / 2;

/** Width of the bot panel beside the chat. */
export const PANEL_WIDTH = 360;
/** The chat keeps at least this width beside the sidebar and the panel. */
export const CHAT_MIN = 480;
/** A second conversation of the bot, beside its chat, keeps at least this width. */
export const SIDE_CHAT_MIN = 400;

/**
 * Width the sidebar takes when `room` px is left for it: its chosen width, narrower when that
 * does not fit, or the rail when not even the narrowest width does. The chosen width is kept,
 * so the sidebar grows back as the window does.
 */
export function sidebarFit(width: number, room: number): number {
  if (width <= SIDEBAR.rail || room < SIDEBAR.min) return SIDEBAR.rail;
  return Math.min(width, Math.floor(room));
}

/**
 * How a window of `viewport` px is shared when the sidebar was set to `chosen` px. As the window
 * narrows the panel gives way first, moving over the chat, and only then does the sidebar narrow;
 * so each part only ever shrinks while the window does, and grows back in the same order.
 */
export function fitLayout(
  viewport: number,
  chosen: number,
  sideOpen = false,
): { sidebar: number; panelBeside: boolean; sideFits: boolean } {
  const sidebar = sidebarFit(chosen, viewport - CHAT_MIN);
  const room = viewport - sidebar - CHAT_MIN;
  // A second conversation opened beside the chat comes before the bot panel: the person asked for
  // it last, and the panel still opens over the chat.
  const sideFits = room >= SIDE_CHAT_MIN;
  const side = sideOpen && sideFits;
  return { sidebar, panelBeside: room - (side ? SIDE_CHAT_MIN : 0) >= PANEL_WIDTH, sideFits };
}

/** Width the sidebar takes for a dragged width: the rail, or a width between min and max. */
export function sidebarWidthFor(dragged: number): number {
  if (dragged < SIDEBAR_SNAP) return SIDEBAR.rail;
  return Math.round(Math.min(SIDEBAR.max, Math.max(SIDEBAR.min, dragged)));
}

/** The saved apps, or one part of discover: connections, starter bots, skills. */
export type AppsTab = 'apps' | 'connections' | 'bots' | 'skills';

export type Stream = LiveStream;

/** The fields a new bot's form opens with besides the defaults. */
export interface BotPreset {
  name?: string;
  description?: string;
  instructions?: string;
  projectDir?: string;
  /** A starter bot's look. */
  avatar?: string;
  color?: string;
  /** Made as a manager: a ready-made bot whose job is the person's other bots. */
  isManager?: boolean;
  /** The starter it is made from, which brings its skills, routines and app suggestions. */
  starter?: StarterId;
}

/** One piece of a streaming reply, as the socket brings it. */
export interface StreamPiece {
  threadId: string;
  turnId: string;
  text: string;
  restart?: boolean;
  at?: number;
}

/**
 * A conversation shown beside a bot's chat, and the one the chat itself shows with it (`chatId`):
 * left without a choice, the chat would show the bot's latest conversation, which writing beside it
 * makes the side one. Null `chatId`: the chat's own choice, the latest.
 */
export interface SideThread {
  botId: string;
  threadId: string;
  chatId: string | null;
}

/** The conversation a bot's chat opens to: the one held beside a side conversation, else its latest. */
const chatFor = (botId: string, side: SideThread | null) =>
  side?.botId === botId ? (side.chatId ?? null) : null;

export interface UiState {
  authed: boolean | null;
  connection: Connection;
  botId: string | null;
  threadId: string | null;
  /** The room open in place of a bot's chat, if any. */
  roomId: string | null;
  /** The window that starts a room or changes one. */
  roomDialog: { mode: 'create' } | { mode: 'edit'; roomId: string } | null;
  panelOpen: boolean;
  /**
   * Another conversation of a bot, shown beside its chat while that bot is open; kept for the next
   * visit to the bot.
   */
  sideThread: SideThread | null;
  /** The bot panel over the chat, on screens too narrow to show it beside. */
  panelSheet: boolean;
  /** On a phone, whether the list of bots or the chosen bot's chat fills the screen. */
  phonePane: 'list' | 'chat';
  sidebarWidth: number;
  settingsTab: SettingsTab | null;
  /** On a phone, whether the settings show their list of sections rather than one section. */
  settingsList: boolean;
  /**
   * The page within a settings section that lists things, each with a page of its own: a provider
   * (`claude` or a provider id) or a chat app; null shows the list. Held here so a message about
   * a sign-in can open Claude's page directly.
   */
  settingsView: string | null;
  searchOpen: boolean;
  /** What the search starts with when opened from the sidebar. */
  searchQuery: string;
  /** A message to bring into view once its conversation shows it (from the search). */
  focusedMessage: { id: string; threadId: string } | null;
  /** The find bar over the open conversation. */
  findOpen: boolean;
  /** What the find bar starts with when the search opened it: the words, and the message picked. */
  findSeed: { query: string; messageId: string } | null;
  /** The list of keyboard shortcuts. */
  shortcutsOpen: boolean;
  /** The day's summary. */
  todayOpen: boolean;
  /** The board of tickets, open in the main area in place of the chat. */
  boardOpen: boolean;
  dashboardsOpen: boolean;
  /**
   * The routine open in place of the bot's chat: a saved one, or a new one when `routineId` is
   * null. `showRuns` opens it at its latest runs, for a routine opened to see why a run failed.
   */
  routine: {
    botId: string;
    routineId: string | null;
    showRuns?: boolean;
    /** For a new routine: the name and instruction it starts with, such as one that uses a new skill. */
    prefill?: { name: string; prompt: string };
  } | null;
  /**
   * A bot as a page in place of the chat: a new one being made, or one's settings. A new one may
   * start with some fields filled in: a name and a folder for a folder found on this computer, or a
   * name and description read from a shared bot's page.
   */
  botPage:
    | {
        mode: 'create';
        preset?: BotPreset;
        /** Tells one new bot's form from the next, so a form opened again starts from its own preset. */
        seq?: number;
      }
    | { mode: 'edit'; botId: string }
    | null;
  /** Text picked in a message, waiting to be quoted at the top of the draft of its conversation. */
  pendingQuote: { threadId: string; text: string } | null;
  /**
   * A message written for the person to read and send themselves (asking a bot about a routine's
   * health), waiting for the text box of the conversation it is for. Never sent on its own.
   */
  pendingDraft: { threadId: string; text: string } | null;
  /**
   * The apps page or the discover page, over whatever the main area shows, which stays as it was
   * under it. `tab` says which: the pages saved as apps (`apps`), or one part of discover, where
   * bots get more to work with (connections, which it opens on when not said, starter bots,
   * skills). `botId` is the bot it was opened for, whose switch a new connection turns on;
   * `catalogId` opens it on one service of the catalog, `connectionId` on one connection,
   * `pageAppId` on a page saved as an app (`fromApps`: opened from the apps page, which its back
   * button returns to).
   */
  apps: {
    botId: string | null;
    tab?: AppsTab;
    catalogId?: string;
    connectionId?: string;
    pageAppId?: string;
    fromApps?: boolean;
  } | null;
  /** The bot whose computer (browser) is open. */
  computerBotId: string | null;
  /** Whether that browser shows in a small window over the chat rather than the large view. */
  computerFloat: boolean;
  /** In-progress assistant text per thread, until the saved message arrives. */
  streams: Record<string, Stream>;
  /** How much of its turn's streaming text had arrived when each card (by message id) did. */
  cardCuts: Record<string, number>;
  /** Live turn state per thread from the realtime channel. */
  states: Record<string, TurnState>;
  /** Threads whose queued turn waits for the server's memory rather than only for its turn. */
  held: Record<string, true>;
  /** Threads whose answer text arrived within the last moment. */
  writing: Record<string, true>;
  /** The tool each thread's running turn is using now, as the engine names it. */
  tools: Record<string, string>;
  setAuthed(v: boolean): void;
  setConnection(c: Connection): void;
  selectBot(botId: string | null): void;
  /** Selects a bot and, on a phone, shows its chat. */
  openChat(botId: string): void;
  showList(): void;
  selectThread(threadId: string | null): void;
  /**
   * Shows a conversation of the open bot beside its chat, or none. `shownId`: the one the chat shows
   * now, kept there.
   */
  openSideThread(threadId: string | null, shownId?: string | null): void;
  /**
   * Holds the chat to a conversation without opening it from anywhere: the chat's own choice when the
   * one it would show is beside it.
   */
  holdChat(threadId: string): void;
  /** Whether a conversation is drawn beside the chat now; the bot panel makes room for it. */
  sideShown: boolean;
  setSideShown(shown: boolean): void;
  /** Opens a room and, on a phone, shows it. */
  openRoom(roomId: string | null): void;
  openRoomDialog(d: UiState['roomDialog']): void;
  togglePanel(open?: boolean): void;
  togglePanelSheet(open?: boolean): void;
  resizeSidebar(dragged: number): void;
  /** `list`: on a phone, start from the list of sections (the settings button) instead of `tab`. */
  openSettings(tab: SettingsTab | null, list?: boolean, view?: string): void;
  openSearch(open: boolean, query?: string): void;
  focusMessage(target: { id: string; threadId: string } | null): void;
  setFindOpen(open: boolean, seed?: { query: string; messageId: string }): void;
  setShortcutsOpen(open: boolean): void;
  setTodayOpen(open: boolean): void;
  setBoardOpen(open: boolean): void;
  setDashboardsOpen(open: boolean): void;
  /** Opens a routine in place of its bot's chat; `null` leaves it as `leavePage` does. */
  openRoutine(routine: UiState['routine']): void;
  /**
   * Closes the page open in place of the chat (a routine, a bot), asking first when it holds
   * changes not saved; false when the person keeps it open. Whatever would show something else in
   * its place goes through here.
   */
  leavePage(): boolean;
  /** Closes that page without asking, once its changes are saved or it is gone. */
  closePage(): void;
  quote(quote: UiState['pendingQuote']): void;
  draft(draft: UiState['pendingDraft']): void;
  openApps(apps: UiState['apps']): void;
  /** Opens a new bot, or a bot's settings, in place of the chat; `null` leaves it as `leavePage` does. */
  openBotPage(page: UiState['botPage']): void;
  openComputer(botId: string | null): void;
  floatComputer(float: boolean): void;
  /**
   * Adds a turn's next words; `restart` starts its text over, as the run did. `at` is where they
   * start in the turn's text. True when words before them are missing and must be fetched.
   */
  appendStream(threadId: string, turnId: string, text: string, restart?: boolean, at?: number): boolean;
  /**
   * Adds a frame's worth of pieces in order with one update. Returns the conversations that now
   * have words missing before their pieces.
   */
  appendStreams(pieces: StreamPiece[]): string[];
  /** Starts a conversation's stream from what the server has shown of the running turn. */
  seedStream(threadId: string, live: LiveText): boolean;
  dropStream(threadId: string, turnId?: string): void;
  /** Notes where cards were asked in their turn's text; a card's first note stays. */
  markCards(cuts: Record<string, number>): void;
  setState(threadId: string, state: TurnState, held?: boolean): void;
  setTool(threadId: string, tool: string | null): void;
  /** Notes that answer text just arrived; it counts as writing until the text pauses. */
  markWriting(threadId: string): void;
  resetLive(): void;
}

const saved = (() => {
  try {
    return JSON.parse(localStorage.getItem('leafbot.ui') ?? '{}') as {
      botId?: string;
      threadId?: string | null;
      roomId?: string | null;
      panelOpen?: boolean;
      sideThread?: SideThread | null;
      sidebarWidth?: number;
      computerFloat?: boolean;
    };
  } catch {
    return {};
  }
})();

/** How long after the last piece of text a thread still counts as writing. */
export const WRITING_PAUSE_MS = 1200;
const writingTimers = new Map<string, ReturnType<typeof setTimeout>>();

/** On a phone, the screen the board was opened from, shown again when it is closed. */
let boardCameFrom: UiState['phonePane'] = 'list';
/** The open page's question before its changes are dropped; it says whether to go on. */
let pageLeaveAsk: (() => boolean) | null = null;
/** Counts the new bots' forms opened, for `botPage.seq`. */
let createSeq = 0;
/** Set by a page in place of the chat while it is open, so leaving it from anywhere asks the same. */
export function askBeforeLeavingPage(ask: (() => boolean) | null): void {
  pageLeaveAsk = ask;
}

function stopWriting(threadId: string) {
  clearTimeout(writingTimers.get(threadId));
  writingTimers.delete(threadId);
}

export const useUi = create<UiState>((set, get) => ({
  authed: null,
  connection: { kind: 'connecting' },
  botId: saved.botId ?? null,
  // The conversation open when the app was last closed opens again.
  threadId: (saved.botId && saved.threadId) || null,
  roomId: saved.roomId ?? null,
  roomDialog: null,
  panelOpen: saved.panelOpen ?? true,
  sideThread: saved.sideThread ?? null,
  sideShown: false,
  panelSheet: false,
  phonePane: 'list',
  sidebarWidth: sidebarWidthFor(saved.sidebarWidth ?? SIDEBAR.default),
  settingsTab: null,
  settingsList: false,
  settingsView: null,
  searchOpen: false,
  searchQuery: '',
  focusedMessage: null,
  findOpen: false,
  findSeed: null,
  shortcutsOpen: false,
  todayOpen: false,
  boardOpen: false,
  dashboardsOpen: false,
  routine: null,
  botPage: null,
  pendingQuote: null,
  pendingDraft: null,
  apps: null,
  computerBotId: null,
  computerFloat: saved.computerFloat ?? false,
  streams: {},
  cardCuts: {},
  states: {},
  held: {},
  writing: {},
  tools: {},
  setAuthed: (authed) => set({ authed }),
  setConnection: (connection) => set({ connection }),
  // Without a bot there is no chat to show, so a phone goes back to the list. The board stays: a
  // bot is chosen here with no one asking too (the first one, once the open one is gone).
  selectBot: (botId) => {
    if (!get().leavePage()) return;
    set(
      botId
        ? { botId, threadId: chatFor(botId, get().sideThread), roomId: null, findOpen: false, apps: null }
        : {
            botId,
            threadId: null,
            roomId: null,
            phonePane: 'list',
            findOpen: false,
            apps: null,
          },
    );
  },
  openChat: (botId) => {
    if (!get().leavePage()) return;
    set({
      botId,
      threadId: chatFor(botId, get().sideThread),
      roomId: null,
      phonePane: 'chat',
      panelSheet: false,
      findOpen: false,
      apps: null,
      boardOpen: false,
    });
  },
  showList: () => set({ phonePane: 'list', panelSheet: false }),
  selectThread: (threadId) => {
    if (!get().leavePage()) return;
    // Going back to the main conversation is tidying up (a thread archived, a bot cleared), often
    // with no one asking; only opening a conversation takes the place of a page over the chat.
    // A conversation is shown in one place at a time: the chat takes it from beside. Back to the
    // main one, the chat holds none: the conversation it held may be gone or put away.
    const was = get().sideThread;
    const side =
      was?.botId === get().botId
        ? { sideThread: threadId && was.threadId === threadId ? null : { ...was, chatId: threadId } }
        : {};
    set(
      threadId
        ? { threadId, roomId: null, apps: null, boardOpen: false, ...side }
        : { threadId, roomId: null, apps: null, ...side },
    );
  },
  openSideThread: (threadId, shownId) => {
    const s = get();
    // Without a choice the chat shows the bot's latest conversation, and writing beside it would
    // make that one the latest: the chat is held to the one it shows.
    const chatId = s.threadId ?? (shownId && shownId !== threadId ? shownId : null);
    if (!threadId || !s.botId) return set({ sideThread: null });
    set({ sideThread: { botId: s.botId, threadId, chatId }, threadId: chatId });
  },
  holdChat: (threadId) =>
    set((s) => ({
      threadId,
      sideThread: s.sideThread?.botId === s.botId ? { ...s.sideThread, chatId: threadId } : s.sideThread,
    })),
  setSideShown: (sideShown) => {
    if (get().sideShown !== sideShown) set({ sideShown });
  },
  openRoom: (roomId) => {
    if (!roomId) return set({ roomId });
    if (!offers('rooms')) return;
    if (!get().leavePage()) return;
    set({ roomId, phonePane: 'chat', panelSheet: false, findOpen: false, apps: null, boardOpen: false });
  },
  openRoomDialog: (roomDialog) => {
    if (!roomDialog || offers('rooms')) set({ roomDialog });
  },
  togglePanel: (open) => set((s) => ({ panelOpen: open ?? !s.panelOpen })),
  togglePanelSheet: (open) => set((s) => ({ panelSheet: open ?? !s.panelSheet })),
  resizeSidebar: (dragged) => set({ sidebarWidth: sidebarWidthFor(dragged) }),
  openSettings: (settingsTab, list = false, view) =>
    set({ settingsTab, settingsList: list, settingsView: view ?? null }),
  openSearch: (searchOpen, searchQuery = '') => set({ searchOpen, searchQuery }),
  focusMessage: (focusedMessage) => set({ focusedMessage }),
  setFindOpen: (findOpen, seed) => set({ findOpen, findSeed: findOpen ? (seed ?? null) : null }),
  setShortcutsOpen: (shortcutsOpen) => set({ shortcutsOpen }),
  setTodayOpen: (todayOpen) => set({ todayOpen }),
  // The board takes the main area as the apps page does: in place of it, and shown on a phone,
  // where closing it goes back to the list or the chat it was opened from.
  setBoardOpen: (boardOpen) => {
    const s = get();
    if (boardOpen === s.boardOpen) return;
    if (!boardOpen) return set({ boardOpen, phonePane: boardCameFrom });
    boardCameFrom = s.phonePane;
    set({ boardOpen, apps: null, phonePane: 'chat', panelSheet: false, findOpen: false });
  },
  setDashboardsOpen: (dashboardsOpen) => {
    if (!dashboardsOpen || offers('dashboards')) set({ dashboardsOpen });
  },
  openRoutine: (routine) => {
    if (!routine) return void get().leavePage();
    if (!offers('routines')) return;
    const s = get();
    // The same routine again only moves to its runs; another one is a page left.
    const same = s.routine?.botId === routine.botId && s.routine.routineId === routine.routineId;
    if (!same && !s.leavePage()) return;
    set({
      routine,
      botId: routine.botId,
      threadId: routine.botId === s.botId ? s.threadId : null,
      roomId: null,
      phonePane: 'chat',
      panelSheet: false,
      findOpen: false,
      apps: null,
      boardOpen: false,
    });
  },
  leavePage: () => {
    const s = get();
    if (!s.routine && !s.botPage) return true;
    if (pageLeaveAsk && !pageLeaveAsk()) return false;
    s.closePage();
    return true;
  },
  closePage: () => {
    pageLeaveAsk = null;
    set({ routine: null, botPage: null, apps: null });
  },
  quote: (pendingQuote) => set({ pendingQuote }),
  draft: (pendingDraft) => set({ pendingDraft }),
  // The page under it is kept as it is, typed changes too, for when the apps page closes.
  openApps: (apps) => set(apps ? { apps, phonePane: 'chat', panelSheet: false, boardOpen: false } : { apps }),
  openBotPage: (page) => {
    if (!page) return void get().leavePage();
    const s = get();
    // The same page again stays as it is; another one is a page left.
    const open = s.botPage;
    // A new bot's form opened again with a preset (a starter bot) is another page: it starts from it.
    const same =
      open?.mode === page.mode &&
      (page.mode === 'create' ? !page.preset : open.mode === 'edit' && open.botId === page.botId);
    if (same) return set({ apps: null, boardOpen: false });
    if (!s.leavePage()) return;
    set({
      botPage: page.mode === 'create' ? { ...page, seq: ++createSeq } : page,
      ...(page.mode === 'edit' && {
        botId: page.botId,
        threadId: page.botId === s.botId ? s.threadId : null,
        roomId: null,
      }),
      phonePane: 'chat',
      panelSheet: false,
      findOpen: false,
      apps: null,
      boardOpen: false,
    });
  },
  openComputer: (computerBotId) => {
    if (!computerBotId || offers('computer')) set({ computerBotId });
  },
  floatComputer: (computerFloat) => set({ computerFloat }),
  appendStream: (threadId, turnId, text, restart, at) => {
    const next = addPiece(get().streams[threadId], turnId, { text, at, restart });
    set((s) => ({ streams: { ...s.streams, [threadId]: next } }));
    return hasGap(next);
  },
  appendStreams: (pieces) => {
    if (!pieces.length) return [];
    const streams = { ...get().streams };
    for (const p of pieces) {
      streams[p.threadId] = addPiece(streams[p.threadId], p.turnId, {
        text: p.text,
        at: p.at,
        restart: p.restart,
      });
    }
    set({ streams });
    return [...new Set(pieces.map((p) => p.threadId))].filter((id) => hasGap(streams[id]));
  },
  seedStream: (threadId, live) => {
    const cur = get().streams[threadId];
    const next = seedStream(cur, live);
    if (next !== cur) set((s) => ({ streams: { ...s.streams, [threadId]: next } }));
    return hasGap(next);
  },
  dropStream: (threadId, turnId) =>
    set((s) => {
      const cur = s.streams[threadId];
      if (!cur || (turnId && cur.turnId !== turnId)) return s;
      const streams = { ...s.streams };
      delete streams[threadId];
      return { streams };
    }),
  markCards: (cuts) => set((s) => ({ cardCuts: { ...cuts, ...s.cardCuts } })),
  setTool: (threadId, tool) =>
    set((s) => {
      const { [threadId]: _, ...tools } = s.tools;
      return { tools: tool ? { ...tools, [threadId]: tool } : tools };
    }),
  setState: (threadId, state, isHeld = false) =>
    set((s) => {
      const { [threadId]: _held, ...others } = s.held;
      const held = isHeld && state === 'queued' ? { ...others, [threadId]: true as const } : others;
      if (state !== 'running' && s.writing[threadId]) {
        stopWriting(threadId);
        const { [threadId]: _, ...writing } = s.writing;
        return { states: { ...s.states, [threadId]: state }, held, writing };
      }
      return { states: { ...s.states, [threadId]: state }, held };
    }),
  markWriting: (threadId) => {
    stopWriting(threadId);
    writingTimers.set(
      threadId,
      setTimeout(() => {
        writingTimers.delete(threadId);
        set((s) => {
          const { [threadId]: _, ...writing } = s.writing;
          return { writing };
        });
      }, WRITING_PAUSE_MS),
    );
    // Only the start of writing changes state, so each token does not re-render.
    if (!get().writing[threadId]) set((s) => ({ writing: { ...s.writing, [threadId]: true } }));
  },
  resetLive: () => {
    for (const id of [...writingTimers.keys()]) stopWriting(id);
    set({ streams: {}, cardCuts: {}, states: {}, held: {}, writing: {}, tools: {} });
  },
}));

useUi.subscribe((s) => {
  try {
    localStorage.setItem(
      'leafbot.ui',
      JSON.stringify({
        botId: s.botId,
        threadId: s.threadId,
        roomId: s.roomId,
        panelOpen: s.panelOpen,
        sideThread: s.sideThread,
        sidebarWidth: s.sidebarWidth,
        computerFloat: s.computerFloat,
      }),
    );
  } catch {
    // Storage may be unavailable; the UI still works.
  }
});
