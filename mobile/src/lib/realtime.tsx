import {
  hasGap,
  type LiveText,
  type NoticeEvent,
  type RefreshScope,
  seedStream,
  streamEnded,
  type TurnState,
} from '@leafbot/shared';
import { coalescedInvalidate } from '@leafbot/app/src/lib/coalescedInvalidate';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { AppState } from 'react-native';
import { apiFor } from './api';
import { answerPhone, offeredKinds, onShareChange, sharedKinds } from './phone';
import { expoDevice } from './phoneDevice';
import { usePush } from './push';
import { useServer } from './server';
import { createBatcher } from './deltaBatch';
import { launchMark } from './launchMarks';
import { refreshAll } from './refreshAll';
import { tunnelSocket } from './tunnelSocket';
import { appendPieces, dropStream, type Stream, type StreamPiece, type Streams } from './stream';

/** What the socket has said that is not saved on the server yet: replies being written and turn states. */
class LiveStore {
  streams: Streams = {};
  states: Readonly<Record<string, TurnState>> = {};
  tools: Readonly<Record<string, string | null>> = {};
  /** How much of its turn's streaming text had arrived when each card (by message id) did. */
  cardCuts: Readonly<Record<string, number>> = {};
  connected = false;
  /** Whether a live channel said hello since the server or sign-in last changed. */
  greeted = false;
  /** Fetches what a running turn has shown of its reply so far; set while a socket is open. */
  fetchLive: ((threadId: string) => Promise<LiveText | null>) | null = null;
  private listeners = new Set<() => void>();
  /** The conversations on screen, counted by how many views show each. */
  private watched = new Map<string, number>();
  private fetching = new Set<string>();

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };

  private emit() {
    for (const fn of this.listeners) fn();
  }

  /** Adds the pieces of one frame, so the screens draw once for all of them. */
  append(pieces: readonly StreamPiece[]) {
    const { streams, gaps } = appendPieces(this.streams, pieces);
    this.streams = streams;
    this.emit();
    // Words before these went missing: what the bot has written so far is fetched.
    for (const threadId of gaps) this.catchUp(threadId);
  }

  /**
   * Brings in what the bot has written so far of the reply it is writing, when the phone missed
   * some of it (the socket was down, the screen opened mid-reply). Pieces that came meanwhile
   * follow it. A few fetches in a row at most; the next missing piece tries again.
   */
  catchUp(threadId: string, round = 1) {
    const fetchLive = this.fetchLive;
    if (!fetchLive || this.fetching.has(threadId)) return;
    this.fetching.add(threadId);
    let again = false;
    void fetchLive(threadId)
      .then((live) => {
        if (!live) return;
        const next = seedStream(this.streams[threadId], live);
        again = hasGap(next);
        if (next === this.streams[threadId]) return;
        this.streams = { ...this.streams, [threadId]: next };
        this.emit();
      })
      .catch(() => undefined)
      .finally(() => {
        this.fetching.delete(threadId);
        if (again && round < CATCH_UP_ROUNDS) this.catchUp(threadId, round + 1);
      });
  }

  /** Catches up every conversation on screen; after a reconnect nothing live is trusted. */
  catchUpWatched() {
    for (const id of this.watched.keys()) this.catchUp(id);
  }

  /** Keeps a conversation's live reply whole while it is on screen; returns the release. */
  watch(threadId: string): () => void {
    this.watched.set(threadId, (this.watched.get(threadId) ?? 0) + 1);
    this.catchUp(threadId);
    return () => {
      const n = (this.watched.get(threadId) ?? 1) - 1;
      if (n > 0) this.watched.set(threadId, n);
      else this.watched.delete(threadId);
    };
  }

  drop(threadId: string, turnId?: string) {
    const next = dropStream(this.streams, threadId, turnId);
    if (next === this.streams) return;
    this.streams = next;
    this.emit();
  }

  setState(threadId: string, state: TurnState) {
    this.states = { ...this.states, [threadId]: state };
    this.emit();
  }

  setTool(threadId: string, tool: string | null) {
    if ((this.tools[threadId] ?? null) === tool) return;
    this.tools = { ...this.tools, [threadId]: tool };
    this.emit();
  }

  /** Notes where cards were asked in their turn's text; a card's first note stays. */
  markCards = (cuts: Record<string, number>) => {
    this.cardCuts = { ...cuts, ...this.cardCuts };
    this.emit();
  };

  setConnected(on: boolean) {
    this.connected = on;
    this.emit();
  }

  reset() {
    this.streams = {};
    this.states = {};
    this.tools = {};
    this.cardCuts = {};
    this.emit();
  }
}

/** Fetches in a row for one conversation while words keep going missing. */
const CATCH_UP_ROUNDS = 5;

const LiveContext = createContext<LiveStore | null>(null);

function useLive(): LiveStore {
  const store = useContext(LiveContext);
  if (!store) throw new Error('useLive outside RealtimeProvider');
  return store;
}

/** The reply being written in a conversation right now, if any. */
export function useStream(threadId: string | undefined): Stream | undefined {
  const store = useLive();
  return useSyncExternalStore(store.subscribe, () => (threadId ? store.streams[threadId] : undefined));
}

/** A conversation's turn state as the socket last told it; undefined before it said anything. */
export function useLiveState(threadId: string | undefined): TurnState | undefined {
  const store = useLive();
  return useSyncExternalStore(store.subscribe, () => (threadId ? store.states[threadId] : undefined));
}

/** The tool a running turn uses now (`Bash`, `mcp__notion__search`), null when none. */
export function useLiveTool(threadId: string | undefined): string | null {
  const store = useLive();
  return useSyncExternalStore(store.subscribe, () => (threadId ? (store.tools[threadId] ?? null) : null));
}

/** Where the cards of streaming turns were asked, and how to note new ones. */
export function useCardCuts(): [Readonly<Record<string, number>>, (cuts: Record<string, number>) => void] {
  const store = useLive();
  const cuts = useSyncExternalStore(store.subscribe, () => store.cardCuts);
  return [cuts, store.markCards];
}

/** Keeps a conversation's live reply whole while it is on screen (see `LiveStore.catchUp`). */
export function useLiveCatchUp(threadId: string | undefined): void {
  const store = useLive();
  useEffect(() => (threadId ? store.watch(threadId) : undefined), [store, threadId]);
}

/** Whether the socket to the server is up, for the connection dot. */
export function useConnected(): boolean {
  const store = useLive();
  return useSyncExternalStore(store.subscribe, () => store.connected);
}

const notices = new Set<(e: NoticeEvent) => void>();

/** Hears every notice the server sends (a reply, a card that waits, a failed turn). */
export function onNotice(fn: (e: NoticeEvent) => void): () => void {
  notices.add(fn);
  return () => void notices.delete(fn);
}

/**
 * Keeps the socket to the server open while signed in. Pushes only say what changed; anything
 * lasting is refetched over HTTP. The tunnel the phone opened, and the person it proved, signs it in.
 */
export function RealtimeProvider({ children }: { children: ReactNode }) {
  const { origin, phase } = useServer();
  const qc = useQueryClient();
  const [store] = useState(() => new LiveStore());
  // Asked only while the tunnel is open: a request made before that would wait for it.
  const session = useQuery({
    queryKey: ['session', origin],
    queryFn: () => apiFor().session(),
    enabled: !!origin && phase === 'online',
  });
  const signedIn = session.data?.authenticated === true;
  usePush(origin, signedIn);

  // The socket goes through the tunnel, so it is opened when the tunnel is, alongside the first
  // reads; a sign-in kept from the last launch does not wait for the session to be read again. A
  // socket left trying while the tunnel was away would be backing off for seconds when it is back.
  const online = phase === 'online';
  useEffect(() => {
    if (!origin || !signedIn || !online) return;
    return connect(origin, qc, store);
  }, [origin, signedIn, online, qc, store]);
  // What the channel said stays on screen while the tunnel opens again, until the next channel says
  // hello; it belongs to one server and sign-in, so it goes when either changes.
  useEffect(
    () => () => {
      store.reset();
      store.greeted = false;
    },
    [origin, signedIn, store],
  );

  return <LiveContext.Provider value={store}>{children}</LiveContext.Provider>;
}

function connect(origin: string, qc: QueryClient, store: LiveStore): () => void {
  const s = tunnelSocket();
  // The sidebar summary is touched by every turn of every bot; it is refetched once for a burst.
  const inv = coalescedInvalidate(qc, new Set(['summaries']));
  // Words arrive far faster than the screen can show them: they are applied once per frame.
  const deltas = createBatcher<StreamPiece>(
    (pieces) => store.append(pieces),
    () => AppState.currentState !== 'active',
  );
  store.fetchLive = (threadId) =>
    apiFor()
      .live(threadId)
      .then((r) => r.live);

  // What the person lets bots read from this phone, said again whenever it may have changed: on
  // every connect, when a switch changes, and when the app comes back (a permission may be gone).
  const offer = () =>
    void sharedKinds(origin)
      .then((shared) => offeredKinds(shared, expoDevice))
      .then((kinds) => s.emit('phone:offer', kinds))
      .catch(() => undefined);
  const offShare = onShareChange(offer);
  const offActive = AppState.addEventListener('change', (state) => {
    if (state === 'active' && s.connected) offer();
  });
  s.on('phone:ask', (ask, ack) => {
    if (typeof ack !== 'function') return;
    void sharedKinds(origin)
      .then((shared) => answerPhone(ask, shared, expoDevice))
      .then(ack, () => ack({ ok: false, reason: 'failed' }));
  });

  s.on('connect', () => {
    store.setConnected(true);
    offer();
  });
  s.on('disconnect', (reason) => {
    deltas.flush();
    store.setConnected(false);
    // A server that shuts down drops every socket itself, and Socket.IO does not retry that alone.
    if (reason === 'io server disconnect') s.connect();
  });
  s.on('hello', () => {
    deltas.flush();
    launchMark('live hello');
    // A reconnect may have missed events, so nothing live is trusted after one.
    if (store.greeted) store.reset();
    store.greeted = true;
    void refreshAll(qc);
    // A reply being written while the socket was down is brought in from where it is now.
    store.catchUpWatched();
  });
  s.on('refresh', (e) => refresh(origin, e, inv));
  s.on('delta', (e) => deltas.push(e));
  s.on('tool', (e) => {
    deltas.flush();
    store.setTool(e.threadId, e.tool);
  });
  s.on('notice', (e) => notices.forEach((fn) => fn(e)));
  s.on('turn', (e) => {
    // The turn's own words are shown before its end is.
    deltas.flush();
    store.setState(e.threadId, e.state);
    if (e.state !== 'running') store.setTool(e.threadId, null);
    inv('summaries', origin);
    inv('threads', origin, e.botId);
    // Who speaks in a room changes with every turn there.
    inv('rooms', origin);
    if (e.state === 'idle') {
      inv('main-thread', origin, e.botId);
      inv('library', origin, e.botId);
      inv('file-text', origin, e.botId);
      inv('today', origin);
    }
    // The streamed turn ended, though the next may already run: its text goes once the saved
    // reply is in the cache, so it never blinks out. Left in place, it would stand for the next
    // turn's reply and hide that the bot is at work.
    const stream = store.streams[e.threadId];
    if (stream && streamEnded(stream.turnId, e)) {
      void qc.refetchQueries({ queryKey: ['messages', origin, e.threadId] }).then(() => {
        store.drop(e.threadId, stream.turnId);
      });
    } else if (e.state === 'idle') {
      void qc.refetchQueries({ queryKey: ['messages', origin, e.threadId] });
    }
  });

  return () => {
    // Words that came are shown; the next hello decides what of it is trusted.
    deltas.flush();
    inv.cancel();
    offShare();
    offActive.remove();
    s.removeAllListeners();
    s.close();
    store.fetchLive = null;
    store.setConnected(false);
  };
}

function refresh(origin: string, e: RefreshScope, inv: (...key: unknown[]) => void) {
  switch (e.scope) {
    case 'bots':
      inv('bots', origin);
      inv('summaries', origin);
      break;
    case 'groups':
      inv('groups', origin);
      break;
    case 'rooms':
      inv('rooms', origin);
      break;
    case 'threads':
      inv('threads', origin, e.botId);
      inv('summaries', origin);
      break;
    case 'thread':
      // A room's list entry shows its latest line and who speaks.
      inv('rooms', origin);
      inv('messages', origin, e.threadId);
      inv('turn-changes', origin, e.threadId);
      inv('thread', origin, e.threadId);
      inv('main-thread', origin, e.botId);
      inv('threads', origin, e.botId);
      inv('summaries', origin);
      inv('job', origin);
      break;
    case 'approvals':
      inv('approvals', origin);
      inv('second-yes', origin);
      inv('summaries', origin);
      // An answered card counts toward ways to ask less.
      inv('suggestions', origin);
      break;
    case 'promises':
      inv('promises', origin);
      break;
    case 'routineSuggestions':
      inv('routine-suggestions', origin);
      break;
    case 'skillSuggestions':
      inv('skill-suggestions', origin);
      break;
    case 'memory':
      inv('memory', origin);
      break;
    case 'reads':
      // Read, or set back to unread, on another device of the person.
      inv('summaries', origin);
      break;
    case 'mutes':
      // Muted, or turned on again, on one of the person's devices.
      inv('summaries', origin);
      break;
    case 'pageApps':
      // An app saved, renamed or removed, here or on another device.
      inv('page-apps', origin);
      inv('page-app', origin);
      inv('page-app-of', origin);
      break;
    case 'routines':
      inv('routines', origin);
      inv('routine-health', origin);
      // A routine's instruction may have changed, by a bot or on another device.
      inv('routine-rehearsals', origin);
      inv('routine-replayable', origin);
      inv('summaries', origin);
      // A run's line in a conversation shows how the run stands.
      inv('messages', origin);
      break;
    case 'rules':
      inv('rules', origin);
      inv('suggestions', origin);
      break;
    case 'people':
      inv('people', origin);
      // A changed role changes what this device may do.
      inv('session', origin);
      inv('bots', origin);
      break;
    case 'actions':
      inv('actions', origin, e.botId);
      break;
    case 'tables':
      inv('tables', origin, e.botId);
      inv('table-rows', origin);
      // A dashboard's table tiles are worked out from the rows as they are now.
      inv('dashboard', origin);
      break;
    case 'dashboards':
      inv('dashboards', origin);
      inv('dashboard', origin);
      break;
    case 'vault':
      inv('vault', origin);
      break;
    case 'skills':
      inv('skills', origin);
      break;
    case 'connections':
      inv('connections', origin);
      break;
    case 'channels':
      inv('telegram', origin);
      inv('whatsapp', origin);
      inv('slack', origin);
      inv('slack-link', origin);
      inv('discord', origin);
      inv('teams', origin);
      inv('teams-link', origin);
      inv('email', origin);
      break;
    case 'info':
      inv('info', origin);
      inv('providers', origin);
      break;
  }
}
