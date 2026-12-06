import type { Page, Request } from 'playwright-core';

/**
 * Requests whose answer changes what the page shows: a page or frame, a script, and the data a
 * script fetches. Pictures, fonts, styles and media go on loading without holding a step, and so do
 * live feeds (event streams, sockets), which never end.
 */
const PAGE_WORK: ReadonlySet<string> = new Set(['document', 'script', 'xhr', 'fetch']);

/** An open request is forgotten after this long: one may end with no event (a page torn down). */
const KEEP_MS = 60_000;

export interface RequestState {
  /** Open requests the current step started. */
  readonly pending: number;
  /** Whether one of them is the page itself moving to another address. */
  readonly navigating: boolean;
  /** Whether the page started moving to another address during the step, open or done. */
  readonly moved: boolean;
  /** When a request last started or ended. */
  readonly changedAt: number;
}

/**
 * The requests a page has open. A step marks its start with `begin`; requests open from before it
 * (a feed the page keeps open) do not count as the step's.
 */
export class PageRequests {
  readonly #open = new Map<Request, { at: number; navigation: boolean }>();
  #since: number;
  #changedAt = 0;
  #movedAt = -1;

  constructor(page: Page, now = Date.now()) {
    this.#since = now;
    page.on('request', (r) => {
      if (!PAGE_WORK.has(r.resourceType())) return;
      const at = Date.now();
      const navigation = isPageNavigation(page, r);
      this.#open.set(r, { at, navigation });
      if (navigation) this.#movedAt = at;
      this.#changedAt = at;
    });
    const end = (r: Request) => {
      if (this.#open.delete(r)) this.#changedAt = Date.now();
    };
    // A request the page drops when it moves on ends as failed. Those of an earlier step that never
    // end hold no step, and are forgotten in time.
    page.on('requestfinished', end);
    page.on('requestfailed', end);
  }

  begin(now = Date.now()): void {
    this.#since = now;
    for (const [r, o] of this.#open) if (now - o.at > KEEP_MS) this.#open.delete(r);
  }

  state(): RequestState {
    let pending = 0;
    let navigating = false;
    for (const o of this.#open.values()) {
      if (o.at < this.#since) continue;
      pending += 1;
      navigating ||= o.navigation;
    }
    return { pending, navigating, moved: this.#movedAt >= this.#since, changedAt: this.#changedAt };
  }
}

function isPageNavigation(page: Page, r: Request): boolean {
  try {
    return r.isNavigationRequest() && r.frame() === page.mainFrame();
  } catch {
    // A service worker's request has no frame.
    return false;
  }
}

const watched = new WeakMap<Page, PageRequests>();

/** The page's requests, watched from the first time they are asked for. */
export function pageRequests(page: Page): PageRequests {
  let r = watched.get(page);
  if (!r) {
    r = new PageRequests(page);
    watched.set(page, r);
  }
  return r;
}
