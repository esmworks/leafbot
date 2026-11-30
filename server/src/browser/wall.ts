import type { Page } from 'playwright-core';
import { puzzleShot } from './puzzle';
import { FRAME_VENDORS, HOLD_AT, VENDORS, type Vendor } from './vendors';

/**
 * What a page put in front of the bot: `checking`, an interstitial that clears by itself after a
 * few seconds ("Just a moment..."); `check`, a check that asks to be answered (a box to tick, a
 * control to hold, a picture to read, a frame with no token yet); `blocked`, a refusal ("Access
 * denied", a bare 403 or 429, the site's own block page); or `clear`.
 *
 * Words only ever make the bot wait; a gesture is made only where a vendor's own markup names the
 * card. A wrong wait costs seconds, while a wrong press can hold a page's own "delete" button, and
 * the words a check says are said by ordinary pages too, in every language; a vendor's frame or
 * element is not carried by a page by accident. A card no vendor names is handed to the person.
 *
 * The browser itself goes as far as a person's own hand would, once for each document and in this
 * order: the waiting page is given its seconds; a box with a checkbox is given the seconds it needs
 * to pass on its own (an early click reads as a bot) and then one click; a vendor's held-down
 * control is pressed and held. A picture is not answered here but handed on: `puzzlePicture` cuts
 * the box out once and the bot reads it, so a puzzle takes one more try of the bot's, and the
 * person's step comes after that. What still stays is handed to the person. Never: a reload loop
 * or an outside solver service.
 *
 * Every read of one document shares its waiting: a read that has already spent the time reports
 * `checking` and asks for another read rather than waiting again, so ten steps on one page cannot
 * wait ten times over. A check may also change kind while it is waited out (a waiting page turns
 * into a box), so each decision is made on a fresh look, never on the one that started the wait.
 */
export type WallState = 'clear' | 'checking' | 'check' | 'blocked';

export interface PageLook {
  title: string;
  /** The start of the page's visible text. */
  text: string;
  /** Which of `MARKERS` the page holds, and which of `TOKENS` are already filled. */
  markers: string[];
  /** What kind of wall the page carries, as its own markup says: `tick-box`, `hold`, `puzzle`. */
  mark: string | null;
  /** The page shows a puzzle a click on a checkbox cannot pass. */
  puzzle: boolean;
  /** Where a vendor's control that is held down sits, in viewport points; null when there is none. */
  hold: { x: number; y: number } | null;
  /** The HTTP status of the page's own response, when known. */
  status?: number | null;
  /** Identifies the document, so wait budgets follow a page and not an address. */
  doc?: string;
}

/**
 * Elements that only a challenge page carries. The selectors keep their site paths and names; a
 * vendored card takes them from the vendor named in `vendors.ts`, so its markup is written once.
 */
export const MARKERS = {
  /** The waiting page that runs by itself. */
  waiting:
    '#challenge-running, #challenge-stage, #cf-challenge-running, .cf-browser-verification, #cf-please-wait',
  waitingPage: 'script[src*="/cdn-cgi/challenge-platform/"][src*="/orchestrate/chl_page/"]',
  /** The refusal page, with its own code and details. */
  blockPage: '#cf-error-details, .cf-error-code',
  /** A box with a checkbox to tick, and the field that says it passed. */
  tickBox: `${VENDORS.turnstile.frame}, ${VENDORS.turnstile.card}`,
  tickBoxField: 'input[name="cf-turnstile-response"]',
  /** A picture puzzle in a frame, of the two families that draw one. */
  puzzleFrameA: `${VENDORS.recaptcha.frame}, ${VENDORS.recaptcha.card}`,
  puzzleFrameB: `${VENDORS.hcaptcha.frame}, ${VENDORS.hcaptcha.card}`,
  /** A control that is held down, and the frame one is drawn in. */
  hold: VENDORS.perimeterx.card,
  holdFrame: VENDORS.datadome.frame,
  /** A whole document that is the challenge. */
  puzzleDocument: VENDORS.imperva.frame,
  /** A small box that runs a verification of its own on a page. */
  securityScript: VENDORS.akamai.card,
  /** A picture to read and type back, and a page that only waits. */
  codeBox: VENDORS.awsWaf.card,
  waitingBox: 'body > #challenge-container',
} as const;

/** Response fields that carry a passed widget's token: a widget with one has passed. */
export const TOKENS = {
  tickToken: 'input[name="cf-turnstile-response"]',
  puzzleTokenA: 'textarea[name="g-recaptcha-response"]',
  puzzleTokenB: 'textarea[name="h-captcha-response"]',
} as const;

/**
 * What a waiting page says, in its title or its body. These words only make the bot wait, so a
 * page that borrows them costs no more than the seconds of the wait.
 */
const WAITING =
  /just a moment|checking your browser|checking if the site connection is secure|performing security verification|verifying you are human|verifying\.\.\.|ddos-guard|please wait while we (?:verify|check)|bir dakika l(?:ü|u)tfen|(?:taray(?:ı|i)c(?:ı|i)n(?:ı|i)z|ba(?:ğ|g)lant(?:ı|i)n(?:ı|i)z) kontrol ediliyor/i;
/** A waiting page's title, which a sign-up page says in its body as an ordinary step of its own. */
const WAITING_TITLE = /one more step/i;
const BLOCKED =
  /access denied|you have been blocked|sorry, you have been blocked|unusual traffic|request blocked|too many requests|forbidden|are you a robot|incapsula incident id|reference #\s*\d+\.[0-9a-f]+|sign in to confirm you(?:'|’)re not a bot|eri(?:ş|s)im engellendi/i;

/** A phrase that only a check uses. */
const PUZZLE = /complete the security check/i;

/**
 * The frame a picture puzzle is drawn in, of both families: their challenge frame, not the small
 * one a box is drawn in. A frame of a normal size that matches this is a picture to read.
 */
export const PUZZLE_FRAME = /\/recaptcha\/(?:api2|enterprise)\/bframe|hcaptcha\.com.*frame=challenge/;

/** A page that is little more than its own challenge, where a token field means nothing yet. */
const short = (look: PageLook) => look.text.length < 1500;

/**
 * Reads a page's look into a state. Vendor markup that a normal page also carries counts only on a
 * short page: a challenge script is left behind after the check passed, and a long article with a
 * captcha at its foot is a page to work with, not a wall.
 */
export function wallState(look: PageLook): WallState {
  const has = (k: keyof typeof MARKERS) => look.markers.includes(k);
  const token = (k: keyof typeof TOKENS) => look.markers.includes(k);
  const words = `${look.title}\n${look.text}`;
  const brief = short(look);

  // A refusal page.
  if (has('blockPage') && /blocked|error 10(?:0[0-9]|20)|access denied/i.test(words)) return 'blocked';
  if (/incapsula incident id/i.test(words)) return 'blocked';
  if (/^access denied/i.test(look.title) && /reference #\s*\d+/i.test(look.text)) return 'blocked';
  if (BLOCKED.test(look.title) && look.text.length < 1500) return 'blocked';

  // A challenge a person answers; a puzzle always is one, a widget only while it has no token.
  if (look.puzzle || (brief && PUZZLE.test(words))) return 'check';
  if (has('hold') || has('holdFrame')) return 'check';
  if (brief) {
    if (has('codeBox')) return 'check';
    if (has('puzzleDocument')) return 'check';
    if (has('puzzleFrameA') && !token('puzzleTokenA')) return 'check';
    if (has('puzzleFrameB') && !token('puzzleTokenB')) return 'check';
    if (has('tickBox') && !token('tickToken')) return 'check';
    if (has('tickBoxField') && !token('tickToken')) return 'check';
  }
  if (has('waiting') || has('waitingPage')) {
    if (brief && has('tickBox') && !token('tickToken')) return 'check';
    return 'checking';
  }
  if (has('puzzleDocument') && brief) return 'checking';
  if (has('waitingBox') && brief) return 'checking';
  if (brief && (WAITING.test(words) || WAITING_TITLE.test(look.title))) return 'checking';
  // A refusal by its status alone, read last: the checks themselves come with a 403 too (a waiting
  // page, a held-down card), and a check read as a refusal is handed to the person untried.
  if ((look.status === 403 || look.status === 429) && look.text.length < 3000) return 'blocked';
  return 'clear';
}

/** The vendor whose card a look carries, when the page names one. */
function vendorOf(look: PageLook): Vendor | null {
  const has = (marker: keyof typeof MARKERS) => look.markers.includes(marker);
  const vendored: [keyof typeof MARKERS, Vendor][] = [
    ['hold', VENDORS.perimeterx],
    ['holdFrame', VENDORS.datadome],
    ['puzzleDocument', VENDORS.imperva],
    ['codeBox', VENDORS.awsWaf],
    ['tickBox', VENDORS.turnstile],
    ['tickBoxField', VENDORS.turnstile],
    ['puzzleFrameA', VENDORS.recaptcha],
    ['puzzleFrameB', VENDORS.hcaptcha],
    ['securityScript', VENDORS.akamai],
  ];
  for (const [marker, vendor] of vendored) if (has(marker)) return vendor;
  return null;
}

/** What kind of wall a look carries, by the same marks that named it. */
function markOf(look: PageLook): string | null {
  if (look.mark) return look.mark;
  const has = (k: keyof typeof MARKERS) => look.markers.includes(k);
  if (has('blockPage')) return 'block-page';
  if (has('hold') || has('holdFrame')) return 'hold';
  if (has('puzzleDocument') || has('codeBox')) return 'puzzle';
  if (has('tickBox') || has('tickBoxField')) return 'tick-box';
  if (has('waiting') || has('waitingPage') || has('waitingBox')) return 'waiting-page';
  if (has('puzzleFrameB') || has('puzzleFrameA')) return 'puzzle';
  if (has('securityScript')) return 'small-box';
  return null;
}
const LOOK = (markers: Record<string, string>, tokens: Record<string, string>) => `(() => {
  const m = ${JSON.stringify(markers)};
  const t = ${JSON.stringify(tokens)};
  const seen = (selector) => { try { return document.querySelector(selector) !== null; } catch { return false; } };
  const markers = Object.keys(m).filter((k) => seen(m[k]));
  for (const key of Object.keys(t))
    if ([...document.querySelectorAll(t[key])].some((el) => (el.value || '').length > 0)) markers.push(key);
  const text = (document.body && document.body.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 4000);
  const puzzleFrame = new RegExp(${JSON.stringify(PUZZLE_FRAME.source)}, 'i');
  const puzzle = [...document.querySelectorAll('iframe')].some((el) => {
    if (!puzzleFrame.test(el.src || '')) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 100 && rect.height > 100 && getComputedStyle(el).visibility !== 'hidden';
  });
  // A vendor's control that is held down: where it is, if it fits in the screen. Only the vendor's
  // own markup is asked; a control that only its words name is the person's.
  const hold = (() => {
    for (const selector of ${JSON.stringify(HOLD_AT)})
      for (const element of document.querySelectorAll(selector)) {
        const rect = element.getBoundingClientRect();
        if (rect.width < 40 || rect.height < 20 || rect.width > 900 || rect.height > 900) continue;
        if (rect.left < 0 || rect.top < 0 || rect.right > innerWidth || rect.bottom > innerHeight) continue;
        if (getComputedStyle(element).visibility === 'hidden') continue;
        return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
      }
    return null;
  })();
  document.documentElement.dataset.leafbotDoc ||= Math.random().toString(36).slice(2);
  return {
    title: document.title || '',
    text,
    markers,
    puzzle,
    hold,
    doc: document.documentElement.dataset.leafbotDoc,
  };
})()`;

/** How the page in front of the bot looks. */
export async function lookAt(page: Page, status?: number | null): Promise<PageLook> {
  const got = (await page.evaluate(LOOK(MARKERS, TOKENS)).catch(() => null)) as Omit<
    PageLook,
    'status' | 'mark'
  > | null;
  const look = { ...(got ?? { title: '', text: '', markers: [], puzzle: false, hold: null }), status };
  return { ...look, mark: markOf(look as PageLook) };
}

/** What was already spent on a document: its waiting, and whether a gesture was made. */
interface Budget {
  doc: string | undefined;
  waited: number;
  clicked: boolean;
  /** A hold has already been given on this document. */
  held: boolean;
  /** The picture of the challenge has already been given to the bot. */
  shown: boolean;
}
const BUDGETS = new WeakMap<Page, Budget>();

function budgetFor(page: Page, doc: string | undefined): Budget {
  const have = BUDGETS.get(page);
  if (have && have.doc === doc) return have;
  const fresh: Budget = { doc, waited: 0, clicked: false, held: false, shown: false };
  BUDGETS.set(page, fresh);
  return fresh;
}
/** The most a check is waited out on one document, across every read of it. */
export const WAIT_MS = 15_000;
/** How long a widget gets to pass by itself before its checkbox is clicked. */
const SELF_PASS_MS = 3_000;
/** How long a click is given to pass the check. */
const AFTER_CLICK_MS = 6_000;
/**
 * How long a control is held down at most, and how long the page is then given to pass. A held
 * control of this kind is drawn as a ring that fills: letting go early resets it, so the press is
 * kept for the whole cap and only a page that has already moved ends it sooner.
 */
const HOLD_MS = 8_000;
const AFTER_HOLD_MS = 4_000;
/** How often the page is looked at while the control is held. */
const HOLD_STEP_MS = 400;
const STEP_MS = 1_000;

/** A frame address that belongs to a vendor whose card is passed by ticking its box. */
const isTickBoxFrame = (source: string | undefined) =>
  !!source &&
  FRAME_VENDORS.some((entry) => source.includes(entry.source) && entry.vendor.gesture === 'tick-box');

/** Where the checkbox sits in a box of the given frame: 28 px in from its left edge, halfway down. */
const checkboxIn = (box: { x: number; y: number; width: number; height: number }) =>
  box.width < 100 || box.height < 40 || box.height > 120
    ? null
    : { x: box.x + 28, y: box.y + box.height / 2 };

interface FrameNode {
  frame: { id: string };
  childFrames?: FrameNode[];
}

/** The frames below the main one, nearest first; a widget past a dozen is not one to look for. */
function childFrameIds(tree: FrameNode | undefined, into: string[] = []): string[] {
  for (const child of tree?.childFrames ?? []) {
    if (into.length >= 12) break;
    into.push(child.frame.id);
    childFrameIds(child, into);
  }
  return into;
}

/**
 * The browser's own account of the frames, for a frame Playwright does not list (an out-of-process
 * frame on the desktop bridge): the element that owns it places the checkbox, and nothing is read
 * from the frame's own process. A frame in another process of a browser Playwright started is not
 * in this tree at all, so this is the fallback and Playwright's list comes first. The screen's
 * size comes from the browser's layout metrics, because a page opened over the bridge gives no
 * viewport answer of its own.
 */
async function cdpTickBoxPoint(page: Page): Promise<{ x: number; y: number } | null> {
  const cdp = await page
    .context()
    .newCDPSession(page)
    .catch(() => null);
  if (!cdp) return null;
  try {
    const metrics = (await cdp.send('Page.getLayoutMetrics').catch(() => null)) as {
      cssVisualViewport?: { clientWidth?: number; clientHeight?: number };
    } | null;
    const size = page.viewportSize?.();
    const view = {
      width: metrics?.cssVisualViewport?.clientWidth ?? size?.width ?? 1280,
      height: metrics?.cssVisualViewport?.clientHeight ?? size?.height ?? 800,
    };
    const tree = (await cdp.send('Page.getFrameTree').catch(() => null)) as { frameTree?: FrameNode } | null;
    for (const frameId of childFrameIds(tree?.frameTree)) {
      const owner = (await cdp.send('DOM.getFrameOwner', { frameId }).catch(() => null)) as {
        backendNodeId?: number;
      } | null;
      if (!owner?.backendNodeId) continue;
      const described = (await cdp
        .send('DOM.describeNode', { backendNodeId: owner.backendNodeId })
        .catch(() => null)) as { node?: { attributes?: string[] } } | null;
      const attributes = described?.node?.attributes ?? [];
      let source: string | undefined;
      for (let index = 0; index + 1 < attributes.length; index += 2)
        if (attributes[index] === 'src') {
          source = attributes[index + 1];
          break;
        }
      if (!isTickBoxFrame(source)) continue;
      // The box is brought on to the screen first: one measured further down the page gives a
      // point the pointer cannot press, and the one click this document is allowed is spent.
      await cdp.send('DOM.scrollIntoViewIfNeeded', { backendNodeId: owner.backendNodeId }).catch(() => null);
      const model = (await cdp
        .send('DOM.getBoxModel', { backendNodeId: owner.backendNodeId })
        .catch(() => null)) as { model?: { border?: number[] } } | null;
      const border = model?.model?.border;
      if (!border || border.length < 8 || border.some((value) => !Number.isFinite(value))) continue;
      const xs = border.filter((_, index) => index % 2 === 0);
      const ys = border.filter((_, index) => index % 2 === 1);
      const left = Math.min(...xs);
      const top = Math.min(...ys);
      const point = checkboxIn({
        x: left,
        y: top,
        width: Math.max(...xs) - left,
        height: Math.max(...ys) - top,
      });
      // A frame that still hangs off the screen leaves a point the pointer cannot press.
      if (!point || point.x < 0 || point.y < 0 || point.x > view.width - 1 || point.y > view.height - 1)
        continue;
      return point;
    }
    return null;
  } catch {
    return null;
  } finally {
    await cdp.detach().catch(() => {});
  }
}

/** Where the checkbox of a vendor's box sits, by Playwright's frames first and the browser's next. */
async function tickBoxPoint(page: Page): Promise<{ x: number; y: number } | null> {
  for (const frame of page.frames()) {
    if (!isTickBoxFrame(frame.url())) continue;
    const el = await frame.frameElement().catch(() => null);
    if (!el) continue;
    await el.scrollIntoViewIfNeeded?.({ timeout: 2_000 })?.catch?.(() => {});
    const box = await el.boundingBox().catch(() => null);
    const point = box && checkboxIn(box);
    if (point) return point;
  }
  return cdpTickBoxPoint(page);
}

interface PointerPoint {
  x: number;
  y: number;
}

/** Where the pointer was left by the last gesture on this page. */
const POINTER_AT = new WeakMap<Page, PointerPoint>();

/** How long the box is pressed down, in milliseconds. */
const PRESS_MIN_MS = 40;
const PRESS_MAX_MS = 90;

/**
 * The steps the pointer takes towards the box: each one lands nearer than the one before, and none
 * of them on the straight line between where the pointer was and the box, because a pointer that
 * arrives along one line has plainly been placed there. The sideways wander is widest at the far
 * end and shrinks as the box is neared, so the press that follows still lands on the box itself.
 */
function approachSteps(from: PointerPoint | undefined, to: PointerPoint): PointerPoint[] {
  // Nothing has moved the pointer on this page yet: it is taken to come from just beside and below
  // the box, which is where a hand that had only just reached the page would be.
  const start = from ?? { x: to.x - 26, y: to.y + 30 };
  const steps: PointerPoint[] = [];
  // How much of the way to the box is still left when each step is made.
  for (const left of [0.45, 0.2, 0.06]) {
    const wander = 18 * left;
    steps.push({
      x: Math.max(0, start.x + (to.x - start.x) * (1 - left) + (Math.random() - 0.5) * wander),
      y: Math.max(0, start.y + (to.y - start.y) * (1 - left) + (Math.random() - 0.5) * wander),
    });
  }
  return steps;
}

/**
 * Presses the box the way a hand does: the pointer comes in over a few steps, and the button is
 * held for a moment instead of being let go at once. A widget that reads the press from the
 * element under the pointer needs the hold to last; it is still short enough to be a click.
 */
async function clickCheckbox(page: Page, point: PointerPoint) {
  for (const step of approachSteps(POINTER_AT.get(page), point))
    await page.mouse.move(step.x, step.y).catch(() => undefined);
  POINTER_AT.set(page, point);
  const press = PRESS_MIN_MS + Math.round(Math.random() * (PRESS_MAX_MS - PRESS_MIN_MS));
  await page.mouse.click(point.x, point.y, { delay: press }).catch(() => undefined);
}

/** How a check is waited out; the tests shorten it. */
export interface WallOptions {
  budget?: Budget;
  waitMs?: number;
  stepMs?: number;
  selfPassMs?: number;
  afterClickMs?: number;
  holdMs?: number;
  afterHoldMs?: number;
}

/**
 * Presses a vendor's held-down control and waits for its answer: no click passes such a control
 * and no picture is read for it, so this is the last thing tried on a document.
 */
async function pressAndHold(
  page: Page,
  budget: Budget,
  at: { x: number; y: number },
  opts: WallOptions,
): Promise<WallState> {
  budget.held = true;
  await page.mouse.move(at.x, at.y).catch(() => undefined);
  // A widget that counts the press from the element under the pointer wants the move to land.
  await page.waitForTimeout(60);
  await page.mouse.down().catch(() => undefined);
  // Kept down for the whole cap: the ring a page draws fills only while the press lasts, and a
  // control that flickers out of the read (a redraw, a frame that swaps its card) is no reason to
  // let go. Only a page that has already moved ends the press sooner.
  const held = Date.now();
  const cap = opts.holdMs ?? HOLD_MS;
  while (!page.isClosed() && Date.now() - held < cap) {
    await page.waitForTimeout(HOLD_STEP_MS);
    if (wallState(await lookAt(page)) !== 'check') break;
  }
  await page.mouse.up().catch(() => undefined);
  // The wait decides, not the control alone: a site may answer a hold with a picture, and a
  // control that merely went is not a page passed while the page still reads as a check.
  return waitWhile(page, budget, 'check', opts.afterHoldMs ?? AFTER_HOLD_MS, opts, false);
}

/**
 * Reads the page `ms` at a time until it stops being `from`, or the budget runs out. The
 * document's budget stops a page being waited out again and again by its own reads; a wait that
 * answers a gesture the bot made is capped by its own allowance instead, or a click made after a
 * long wait would be given no time at all to show whether it passed.
 */
async function waitWhile(
  page: Page,
  budget: Budget,
  from: WallState,
  ms: number,
  opts: WallOptions = {},
  withinBudget = true,
): Promise<WallState> {
  const waitMs = opts.waitMs ?? WAIT_MS;
  const stepMs = opts.stepMs ?? STEP_MS;
  const start = Date.now();
  let first = true;
  for (;;) {
    if (page.isClosed() || Date.now() - start >= ms) return from;
    if (withinBudget && !first && waitMs - budget.waited <= 0) return from;
    first = false;
    await page.waitForTimeout(stepMs);
    budget.waited += stepMs;
    const state = wallState(await lookAt(page));
    if (state !== from) return state;
  }
}

/**
 * Waits out what the page put in front of the bot, as far as the bot may go by itself: an
 * interstitial that clears, a vendor's box that passes on its own, one click on its checkbox, one
 * press on a vendor's held-down control, and a wait for it. A picture is not answered here (see
 * `puzzlePicture`). Returns the state the page ends in, and the budget it spent.
 */
export async function waitOutWall(page: Page, status?: number | null, opts: WallOptions = {}) {
  const look = await lookAt(page, status);
  const budget = opts.budget ?? budgetFor(page, look.doc);
  const was = wallState(look);
  // The look each decision is made on. A check may change while it is waited out (a waiting page
  // turns into a box, a box into a picture), so it is read again after every wait instead of
  // deciding on the page as it was when the wait started.
  let now = look;
  let state = was;
  if (state === 'clear' || state === 'blocked') return { state, look: now, budget, was };
  const settle = async () => {
    now = await lookAt(page);
    state = wallState(now);
    return state === 'clear' || state === 'blocked';
  };
  // Set once this read has looked for a box and found none, so it is not looked for twice.
  let noBox = false;

  if (state === 'checking') {
    state = await waitWhile(page, budget, 'checking', opts.waitMs ?? WAIT_MS, opts);
    if (await settle()) return { state, look: now, budget, was };
    // A waiting page that turned into a box is a box, and its widget gets the seconds it would
    // have had from the start. A box whose frame the document cannot see (a widget drawn in a
    // closed shadow root) leaves the page reading as "still waiting" for ever, so the frames, which
    // the browser knows and the page does not, are asked here.
    if (state === 'checking' && !budget.clicked) {
      if (await tickBoxPoint(page)) {
        now = { ...now, mark: 'tick-box', hold: null };
        state = 'check';
      } else noBox = true;
    }
  }

  // A box with a checkbox often passes by itself; a picture puzzle never does.
  if (state === 'check' && now.mark === 'tick-box' && !now.puzzle) {
    state = await waitWhile(page, budget, 'check', opts.selfPassMs ?? SELF_PASS_MS, opts);
    if (await settle()) return { state, look: now, budget, was };
  }
  // A vendor's control that is held down: no click passes it, and no picture is read.
  if (state === 'check' && now.hold && !budget.held) {
    state = await pressAndHold(page, budget, now.hold, opts);
    await settle();
    return { state, look: now, budget, was };
  }
  // One click on a vendor's box. A picture is not clicked: it is cut out and given to the bot to
  // read. A card its vendor passes by holding is not a box, and a click would only spend the one
  // this document is allowed. The box is measured just before the click, so a page that moved
  // while the widget was given its seconds is clicked where the box is now.
  if (
    (state === 'check' || state === 'checking') &&
    !budget.clicked &&
    !noBox &&
    !now.puzzle &&
    vendorOf(now)?.gesture !== 'hold'
  ) {
    const point = await tickBoxPoint(page);
    if (point) {
      budget.clicked = true;
      // Measured from the state the page is in: a document that already reads as a check in
      // progress would look changed the moment the click lands, and the seconds the click is given
      // would not be spent at all.
      const clickedIn = state;
      await clickCheckbox(page, point);
      state = await waitWhile(page, budget, clickedIn, opts.afterClickMs ?? AFTER_CLICK_MS, opts, false);
      if (await settle()) return { state, look: now, budget, was };
    }
  }
  // A click a vendor answered with its held-down control: the other gesture, once.
  if (state === 'check' && now.hold && !budget.held) {
    state = await pressAndHold(page, budget, now.hold, opts);
    await settle();
  }
  return { state, look: now, budget, was };
}

/**
 * A picture of the challenge, once for each document: the bot reads it and answers it, so it is
 * not sent again on every read. Null while the challenge is no picture, or was sent already.
 */
export async function puzzlePicture(
  page: Page,
  wall: { state: WallState; budget: { shown: boolean } },
): Promise<Buffer | null> {
  if (wall.state !== 'check' || wall.budget.shown) return null;
  const shot = await puzzleShot(page).catch(() => null);
  if (!shot) return null;
  wall.budget.shown = true;
  return shot;
}
