import type { ChromeAnswer, ChromeAsk } from './chrome.js';
import type { ComputerAck, ComputerState } from './computer.js';
import type { PhoneAnswer, PhoneAsk, PhoneKind } from './phone.js';
import type { BrowserInput, TurnState } from './schemas.js';

/** Scope of a `refresh` push: the client refetches only that slice over HTTP. */
export type RefreshScope =
  | { scope: 'bots' }
  | { scope: 'groups' }
  | { scope: 'threads'; botId: string }
  | { scope: 'thread'; threadId: string; botId: string }
  | { scope: 'approvals' }
  | { scope: 'memory' }
  | { scope: 'routines' }
  /**
   * A bot set up a routine in a conversation: those who see it are offered to open it. Sent only
   * to them, since it names the routine.
   */
  | { scope: 'routineMade'; threadId: string; botId: string; routineId: string; name: string }
  | { scope: 'promises' }
  | { scope: 'routineSuggestions' }
  | { scope: 'skillSuggestions' }
  | { scope: 'rules' }
  | { scope: 'vault' }
  | { scope: 'connections' }
  | { scope: 'skills' }
  | { scope: 'rooms' }
  | { scope: 'channels' }
  | { scope: 'tickets' }
  | { scope: 'tables'; botId: string }
  | { scope: 'evaluations'; botId: string }
  | { scope: 'dashboards' }
  | { scope: 'actions'; botId: string }
  | { scope: 'info' }
  | { scope: 'people' }
  /** The Claude plan's usage windows changed, as a turn heard them. */
  | { scope: 'plan' }
  /** The person read a bot, or set one back to unread, on one of their devices. Sent to them alone. */
  | { scope: 'reads'; userId: string }
  /** The person muted a bot, or turned it on again, on one of their devices. Sent to them alone. */
  | { scope: 'mutes'; userId: string }
  /** The person's reading settings (voice, speed, language) changed, by a bot or on another device. Sent to them alone. */
  | { scope: 'speech'; userId: string }
  /** The person's saved apps changed, by a bot or on another device. Sent to them alone. */
  | { scope: 'pageApps'; userId: string };

export interface HelloEvent {
  bootId: string;
  /** Changes when a new version is deployed, not on a plain restart; null in development. */
  buildId?: string | null;
}

export interface DeltaEvent {
  threadId: string;
  turnId: string;
  /** Appended text for the in-progress assistant message. */
  text: string;
  /**
   * Where `text` starts in what the turn has shown so far, so a client that missed pieces (a
   * reconnect, a page opened mid-reply) notices the gap and fetches the text before it.
   */
  at?: number;
  /**
   * The turn's run started over (a retry after a cut or a crash, a fresh session, a backup model):
   * this text replaces what came before instead of being added to it.
   */
  restart?: boolean;
}

/**
 * Something the person may want to hear of while looking elsewhere: a bot's reply, a card that
 * waits for them, or a failed turn. The app decides whether to show it as a notification.
 */
export interface NoticeEvent {
  kind: 'reply' | 'needsYou' | 'error';
  /**
   * For `needsYou`: what kind of card waits, so each can sound different; `review`: no card, a
   * conversation review answered yes, so answering a card does not take it down. Missing from older
   * servers.
   */
  need?: 'tool' | 'question' | 'login' | 'review';
  botId: string;
  threadId: string;
  text: string;
  /**
   * For `needsYou`: the manager bot that `botId` reports to. While `botId` is muted its card still
   * reaches the person, under this manager's name, unless the manager is muted too. Missing when
   * the bot reports to no manager, and from older servers.
   */
  via?: string;
  /**
   * Only these people are told, instead of those who see the conversation: a step waits for their
   * second yes and they do not see the conversation, so `threadId` is empty.
   */
  to?: string[];
}

export interface TurnEvent {
  threadId: string;
  botId: string;
  state: TurnState;
  /**
   * The turn running in the conversation now, null when none runs. A streamed reply of any other
   * turn has ended, even when the conversation never came to rest between the two (a message sent
   * while the bot was busy, or right after a stop). Missing from older servers.
   */
  turnId?: string | null;
  /**
   * Why a queued turn has not started: `memory` while the server has no room for one more. Missing
   * when it only waits its turn, and on older servers.
   */
  held?: 'memory';
}

/** What a running turn has shown of its reply so far, for a client that missed some of it. */
export interface LiveText {
  turnId: string;
  text: string;
}

/**
 * The tool a running turn is using now, as the engine reports it (`Bash`, `mcp__notion__search`);
 * null once no tool runs. Live only, never stored: the "Working" line names it.
 */
export interface ToolEvent {
  threadId: string;
  tool: string | null;
}

/**
 * A bot's browser: `off` (not running), `idle`, `bot` (the bot is using it), `user` (a person took
 * control; the bot waits) or `window` (open as an ordinary window on the server's computer for a
 * person to use directly; the bot waits until it closes).
 */
export type BrowserStatus = 'off' | 'idle' | 'bot' | 'user' | 'window';

/** One open tab of a bot's browser; `id` names it for the person's tab inputs while it is open. */
export interface BrowserTab {
  id: string;
  url: string | null;
  title: string | null;
  active: boolean;
}

export interface BrowserState {
  botId: string;
  status: BrowserStatus;
  url: string | null;
  title: string | null;
  tabs: number;
  /** The open tabs in order; left out by a server that does not list them. */
  tabList?: BrowserTab[];
}

/** One picture of the browser's screen, as JPEG bytes. Sent only to people watching that bot. */
export interface BrowserFrame {
  botId: string;
  data: ArrayBuffer | Uint8Array;
  width: number;
  height: number;
}

export type BrowserAck = { ok: true } | { ok: false; error: string };

export interface ServerToClientEvents {
  hello: (e: HelloEvent) => void;
  refresh: (e: RefreshScope) => void;
  delta: (e: DeltaEvent) => void;
  turn: (e: TurnEvent) => void;
  tool: (e: ToolEvent) => void;
  notice: (e: NoticeEvent) => void;
  'browser:state': (e: BrowserState) => void;
  'browser:frame': (e: BrowserFrame) => void;
  'computer:state': (e: ComputerState) => void;
  /** Screen bytes (RFB) for the one socket that opened the view. */
  'vnc:data': (e: { botId: string; data: ArrayBuffer | Uint8Array }) => void;
  'vnc:closed': (e: { botId: string }) => void;
  /** A bot reads from the person's phone; only the phone app, which offered that kind, answers. */
  'phone:ask': (e: PhoneAsk, ack: (a: PhoneAnswer) => void) => void;
  /** A bot reads from the person's Chrome; only the extension's panel that shares it answers. */
  'chrome:ask': (e: ChromeAsk, ack: (a: ChromeAnswer) => void) => void;
}

export interface ClientToServerEvents {
  /** Start receiving a bot's screen; the answer is its current state. */
  'browser:watch': (botId: string, ack: (s: BrowserState | null) => void) => void;
  'browser:unwatch': (botId: string) => void;
  /** Take control (the browser starts if it is off) or give it back to the bot. */
  'browser:control': (e: { botId: string; on: boolean }, ack: (r: BrowserAck) => void) => void;
  'browser:input': (e: { botId: string; input: BrowserInput }) => void;
  /** Follow a bot's computer state; the answer is its current state (null: no computer). */
  'computer:watch': (botId: string, ack: (s: ComputerState | null) => void) => void;
  'computer:unwatch': (botId: string) => void;
  /** Start (wake) the desktop. */
  'computer:wake': (botId: string, ack: (r: ComputerAck) => void) => void;
  /** Take the mouse and keyboard, or give them back to the bot. */
  'computer:control': (e: { botId: string; on: boolean }, ack: (r: ComputerAck) => void) => void;
  /** Open a live screen stream (RFB) to the desktop; it must be running. */
  'vnc:open': (botId: string, ack: (r: ComputerAck) => void) => void;
  /** Bytes from the viewer. Input is dropped unless this socket's person has control. */
  'vnc:data': (e: { botId: string; data: ArrayBuffer | Uint8Array }) => void;
  'vnc:close': (botId: string) => void;
  /** The phone app says what its person lets bots read from it now; an empty list takes it back. */
  'phone:offer': (kinds: PhoneKind[]) => void;
  /** The extension's panel says whether its person shares this Chrome with their bots now. */
  'chrome:offer': (sharing: boolean) => void;
  /**
   * The conversation the page's person is looking at now (in front, at the keys), said again about
   * once a minute; null when they look away. Their phone is not notified about it meanwhile.
   */
  view: (threadId: string | null) => void;
  /** Likewise the conversation shown beside the chat; null when none is or they look away. */
  'view:side': (threadId: string | null) => void;
}
