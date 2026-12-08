import { ApiError, endpoints, NoAnswerError, readAnswer, type Transport } from '@leafbot/client';
import { TunnelError, type Tunnel, type TunnelEndCode } from '@leafbot/client/tunnel';
import type { Approval, Bot, BotSummary } from '@leafbot/shared';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { account, type ServerEntry } from '@/bots/account';
import { isNewServer, openServer, thisComputer } from '@/bots/connect';
import { passing } from '@/bots/reconnect';
import { getT, useLocale } from '@/i18n';
import { desktop } from '@/lib/desktop';
import {
  forgetIdle,
  hostRetryDelay,
  islandKey,
  islandRetryDelay,
  islandServers,
  noteTurn,
  orderIslandCards,
  orderIslandWork,
  workingBots,
} from '@/lib/island';
import { tunnelSocket, type AppSocket } from '@/lib/tunnelSocket';
import { waitingOf, type CardAnswer } from './waitingCards';

/**
 * The cards of every server the person has, for the strip at the top of the screen: this
 * computer's own and the account's, each reached through a tunnel of its own, so a question is seen
 * whichever server the window shows. Each server is watched on its own: one out of reach is tried
 * again later and never holds up the others. Besides the cards, the bots at work, which the strip
 * shows while nothing waits: read from each server's sidebar lines, again whenever a turn there
 * starts or ends.
 */

/** A slow fetch besides the live one, for an event lost while a server restarted. */
const POLL_MS = 30_000;
/** How often the list of servers is read again, for one added or taken away meanwhile. */
const LIST_MS = 10 * 60_000;
/** Where the window keeps the server it shows (see `BotsApp`), which the strip puts first. */
const SHOWN_KEY = 'leafbot.web.server';

export interface IslandServer {
  id: string;
  name: string;
}

export interface IslandCard {
  /** The card's id together with its server's, as the same id may come from two servers. */
  key: string;
  server: IslandServer;
  serverId: string;
  createdAt: string;
  a: Approval;
  bot: Bot | undefined;
}

/** A bot at work, and the conversation the strip opens for it (null when none is known). */
export interface IslandWork {
  /** The bot's id together with its server's. */
  key: string;
  server: IslandServer;
  serverId: string;
  bot: Bot | undefined;
  threadId: string | null;
}

interface Slot {
  server: IslandServer;
  approvals: Approval[];
  bots: Bot[];
  summaries: BotSummary[];
  /** The conversation each bot was last seen at work in, from the server's turn events. */
  busy: Map<string, string>;
  /** The latest read of the sidebar lines asked for, so an earlier one that answers late is dropped. */
  workRead: number;
  loaded: boolean;
}

interface Snapshot {
  cards: IslandCard[];
  work: IslandWork[];
  /** Whether any server has answered yet. */
  loaded: boolean;
  /** How many servers are watched. */
  servers: number;
  /** Cards that were already waiting when their server was first reached, which are not news. */
  quiet: ReadonlySet<string>;
}

type Api = ReturnType<typeof endpoints>;

/** Requests to one server through its tunnel, read the way the app reads its own server's answers. */
function over(get: () => Tunnel | null): Transport {
  return async <T>(
    method: string,
    path: string,
    body?: unknown,
    opts: { headers?: Record<string, string> } = {},
  ) => {
    const tunnel = get();
    if (!tunnel) throw new NoAnswerError('closed');
    const hasBody = method !== 'GET' && method !== 'DELETE';
    const headers: Record<string, string> = {
      ...(hasBody && { 'content-type': 'application/json' }),
      ...opts.headers,
      'accept-language': useLocale.getState().locale,
    };
    let res: Response;
    let text: string;
    try {
      res = await tunnel.fetch(path, {
        method,
        headers,
        body: hasBody ? JSON.stringify(body ?? {}) : undefined,
      });
      text = await res.text();
    } catch (err) {
      throw new NoAnswerError(err instanceof Error ? err.message : String(err));
    }
    const { data, reason } = readAnswer(text);
    if (!res.ok)
      throw new ApiError(
        res.status,
        reason ?? getT()('error.requestFailed', { status: res.status }),
        reason !== null,
      );
    return data as T;
  };
}

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

class IslandHub {
  private slots = new Map<string, Slot>();
  private apis = new Map<string, Api>();
  private stops = new Map<string, () => void>();
  private quiet = new Set<string>();
  private listeners = new Set<() => void>();
  private snapshot: Snapshot = { cards: [], work: [], loaded: false, servers: 0, quiet: this.quiet };
  private lastAccount: ServerEntry[] = [];
  private listTimer: ReturnType<typeof setInterval> | null = null;
  /** The next list while this computer's server has no id at the account yet (hostRetryDelay). */
  private hostTimer: ReturnType<typeof setTimeout> | null = null;
  private hostTries = 0;
  private running = false;

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };

  get = () => this.snapshot;

  /** Starts watching the person's servers; the function it returns stops it all. */
  start(hereName: string): () => void {
    this.running = true;
    void this.firstList(hereName);
    this.listTimer = setInterval(() => void this.list(hereName), LIST_MS);
    const stopChoices = desktop?.onIslandChoices?.(() => void this.list(hereName));
    return () => {
      this.running = false;
      stopChoices?.();
      if (this.listTimer) clearInterval(this.listTimer);
      this.listTimer = null;
      if (this.hostTimer) clearTimeout(this.hostTimer);
      this.hostTimer = null;
      for (const stop of this.stops.values()) stop();
      this.stops.clear();
      this.apis.clear();
      this.slots.clear();
      this.emit();
    };
  }

  /** Answers a card on its own server, and reads that server's cards again once it took it. */
  answer = async (card: IslandCard, d: Omit<CardAnswer, 'id'>) => {
    const api = this.apis.get(card.serverId);
    if (!api) throw new NoAnswerError('closed');
    await api.answer(card.a.id, {
      decision: d.decision,
      ...(d.answer !== undefined && { answer: d.answer }),
      ...(d.answers !== undefined && { answers: d.answers }),
    });
    await this.load(card.serverId, 'approvals');
  };

  /** A bot's conversation from the strip, on its own server; false when none is known to open. */
  openWork = (w: IslandWork): boolean => {
    if (!w.threadId) return false;
    void desktop?.islandOpen?.(w.serverId, w.threadId);
    return true;
  };

  /** The first list, tried again soon while the account is out of reach, not only in ten minutes. */
  private async firstList(hereName: string) {
    for (let attempt = 0; attempt < 10 && this.running; attempt++) {
      if (await this.list(hereName)) return;
      await sleep(30_000);
    }
  }

  /** Reads the person's servers and watches those not watched yet; false when the account did not answer. */
  private async list(hereName: string): Promise<boolean> {
    const here = await thisComputer(hereName);
    let listed = true;
    try {
      this.lastAccount = await account.servers();
    } catch {
      // Signed out or out of reach: the servers known so far stay watched, and this computer's.
      listed = false;
    }
    if (!this.running) return true;
    const all = islandServers(here, this.lastAccount);
    // Those the person turned off in the menu bar are left out; a shell that cannot say shows all.
    const allowed = await desktop?.islandFilter?.(all.map((s) => s.id)).catch(() => null);
    const servers = allowed ? all.filter((s) => allowed.includes(s.id)) : all;
    if (!this.running) return true;
    const ids = new Set(servers.map((s) => s.id));
    for (const [id, stop] of this.stops) {
      if (ids.has(id)) continue;
      stop();
      this.stops.delete(id);
      this.apis.delete(id);
      this.slots.delete(id);
    }
    for (const s of servers) {
      const slot = this.slots.get(s.id);
      if (slot) slot.server = { id: s.id, name: s.name };
      // The new Leaf Bot server refuses this app's tunnel; trying it again and again would only load its relay.
      if (!this.stops.has(s.id) && !isNewServer(s.id)) this.watch(s);
    }
    this.emit();
    const delay = hostRetryDelay(here, this.lastAccount.length, this.hostTries);
    if (delay !== null && !this.hostTimer) {
      this.hostTries++;
      this.hostTimer = setTimeout(() => {
        this.hostTimer = null;
        void this.list(hereName);
      }, delay);
    }
    return listed;
  }

  /** Keeps a tunnel open to one server, opening it again after it drops, until it is refused. */
  private watch(server: ServerEntry) {
    let live = true;
    let tunnel: Tunnel | null = null;
    let socket: AppSocket | null = null;
    let poll: ReturnType<typeof setInterval> | null = null;
    let ended: ((code: TunnelEndCode) => void) | null = null;
    this.apis.set(server.id, endpoints(over(() => tunnel)));
    this.slots.set(server.id, {
      server: { id: server.id, name: server.name },
      approvals: [],
      bots: [],
      summaries: [],
      busy: new Map(),
      workRead: 0,
      loaded: false,
    });

    const drop = () => {
      if (poll) clearInterval(poll);
      poll = null;
      socket?.removeAllListeners();
      socket?.close();
      socket = null;
      tunnel = null;
    };
    // A server that refuses (access taken away, too old) is left until the list is read again.
    const refused = () => {
      this.stops.delete(server.id);
      this.apis.delete(server.id);
      this.slots.delete(server.id);
      this.emit();
    };

    const run = async () => {
      for (let attempt = 0; live;) {
        // This attempt's own end, so a late word from a tunnel before cannot end the next one.
        let done: (code: TunnelEndCode) => void = () => {};
        const end = new Promise<TunnelEndCode>((resolve) => (done = resolve));
        ended = done;
        let opened: Tunnel;
        try {
          opened = await openServer(server, (code) => done(code));
        } catch (err) {
          if (!live) return;
          if (!passing(err)) return refused();
          await sleep(islandRetryDelay(attempt++));
          continue;
        }
        if (!live) return opened.close();
        tunnel = opened;
        attempt = 0;
        const s = tunnelSocket(opened, () => tunnel);
        socket = s;
        s.on('hello', () => void this.load(server.id, 'approvals', 'bots', 'work'));
        s.on('refresh', (e) => {
          if (e?.scope === 'approvals') void this.load(server.id, 'approvals');
          // A bot made or renamed while the strip is up; the page stays open for days.
          if (e?.scope === 'bots') void this.load(server.id, 'bots');
        });
        s.on('turn', (e) => {
          const slot = this.slots.get(server.id);
          if (slot) noteTurn(slot.busy, e);
          void this.load(server.id, 'work');
        });
        void this.load(server.id, 'approvals', 'bots', 'work');
        // The sidebar lines too: a turn's end lost while the tunnel was down would leave a bot at work.
        poll = setInterval(() => void this.load(server.id, 'approvals', 'work'), POLL_MS);
        const code = await end;
        drop();
        if (!live) return;
        if (!passing(new TunnelError(code))) return refused();
        await sleep(islandRetryDelay(attempt++));
      }
    };
    void run();
    this.stops.set(server.id, () => {
      live = false;
      const t = tunnel;
      drop();
      t?.close();
      ended?.('closed');
    });
  }

  private async load(serverId: string, ...what: ('approvals' | 'bots' | 'work')[]) {
    const api = this.apis.get(serverId);
    const before = this.slots.get(serverId);
    if (!api || !before) return;
    const read = what.includes('work') ? ++before.workRead : 0;
    const [approvals, bots, summaries] = await Promise.all([
      what.includes('approvals') ? api.approvals().catch(() => null) : null,
      what.includes('bots') ? api.bots().catch(() => null) : null,
      read ? api.summaries().catch(() => null) : null,
    ]);
    const slot = this.slots.get(serverId);
    if (!slot) return;
    if (bots) slot.bots = bots;
    if (summaries && read === slot.workRead) {
      slot.summaries = summaries;
      forgetIdle(slot.busy, summaries);
    }
    if (approvals) {
      slot.approvals = approvals;
      if (!slot.loaded) for (const a of waitingOf(approvals)) this.quiet.add(islandKey(serverId, a.id));
      slot.loaded = true;
    }
    this.emit();
  }

  private emit() {
    const cards: IslandCard[] = [];
    const work: IslandWork[] = [];
    for (const slot of this.slots.values()) {
      const byId = new Map(slot.bots.map((b) => [b.id, b]));
      for (const w of workingBots(slot.summaries, slot.busy))
        work.push({
          key: islandKey(slot.server.id, w.botId),
          server: slot.server,
          serverId: slot.server.id,
          bot: byId.get(w.botId),
          threadId: w.threadId,
        });
      for (const a of waitingOf(slot.approvals))
        cards.push({
          key: islandKey(slot.server.id, a.id),
          server: slot.server,
          serverId: slot.server.id,
          createdAt: a.createdAt,
          a,
          bot: byId.get(a.botId),
        });
    }
    this.snapshot = {
      cards,
      work,
      loaded: [...this.slots.values()].some((s) => s.loaded),
      servers: this.slots.size,
      quiet: this.quiet,
    };
    for (const fn of this.listeners) fn();
  }
}

function readShown(): string | null {
  try {
    return localStorage.getItem(SHOWN_KEY);
  } catch {
    return null;
  }
}

/** The server the window shows, which it keeps where this page can read it too, kept up to date. */
function useShownServer(): string | null {
  const [shown, setShown] = useState(readShown);
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === SHOWN_KEY) setShown(e.newValue);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);
  return shown;
}

/** The cards of all the person's servers and their bots at work, those of the server the window shows first. */
export function useIslandCards(hereName: string) {
  const hub = useMemo(() => new IslandHub(), []);
  useEffect(() => hub.start(hereName), [hub, hereName]);
  const snap = useSyncExternalStore(hub.subscribe, hub.get);
  const shown = useShownServer();
  const cards = useMemo(() => orderIslandCards(snap.cards, shown), [snap.cards, shown]);
  const work = useMemo(() => orderIslandWork(snap.work, shown), [snap.work, shown]);
  return {
    cards,
    work,
    loaded: snap.loaded,
    servers: snap.servers,
    quiet: snap.quiet,
    answer: hub.answer,
    openWork: hub.openWork,
  };
}
