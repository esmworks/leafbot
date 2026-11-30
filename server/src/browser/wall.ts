import type { Page } from 'playwright-core';
import { puzzleShot } from './puzzle';

/**
 * What a page put in front of the bot: `checking`, an interstitial that clears by itself after a
 * few seconds ("Just a moment..."); `check`, a check that asks to be answered (a box to tick, a
 * control to hold, a picture to read, a frame with no token yet); `blocked`, a refusal ("Access
 * denied", a bare 403 or 429, the site's own block page); or `clear`.
 *
 * The browser itself goes as far as a person's own hand would, once for each document and in this
 * order: the waiting page is given its seconds; a box with a checkbox is given the seconds it needs
 * to pass on its own (an early click reads as a bot) and then one click; a held-down control is
 * pressed and held. A picture is not answered here but handed on: `puzzlePicture` cuts the box out
 * once and the bot reads it, so a puzzle takes one more try of the bot's, and the person's step
 * comes after that. What still stays is handed to the person. Never: a reload loop, an outside
 * solver service, hiding that the browser is automated.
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
  /** Where a control that is held down sits, in viewport points; null when there is none. */
  hold: { x: number; y: number } | null;
  /** The HTTP status of the page's own response, when known. */
  status?: number | null;
  /** Identifies the document, so wait budgets follow a page and not an address. */
  doc?: string;
}

/**
 * Elements that only a challenge page carries. The selectors keep their site paths and names; what
 * each one means is said in its own comment, so the code reads without knowing whose page it is.
 */
export const MARKERS = {
  /** The waiting page that runs by itself. */
  waiting:
    '#challenge-running, #challenge-stage, #cf-challenge-running, .cf-browser-verification, #cf-please-wait',
  waitingPage: 'script[src*="/cdn-cgi/challenge-platform/"][src*="/orchestrate/chl_page/"]',
  /** The refusal page, with its own code and details. */
  blockPage: '#cf-error-details, .cf-error-code',
  /** A box with a checkbox to tick, and the field that says it passed. */
  tickBox: 'iframe[src*="challenges.cloudflare.com"], .cf-turnstile',
  tickBoxField: 'input[name="cf-turnstile-response"]',
  /** A picture puzzle in a frame, of the two families that draw one. */
  puzzleFrameA: 'iframe[src*="recaptcha"], .g-recaptcha',
  puzzleFrameB: 'iframe[src*="hcaptcha.com"], .h-captcha',
  /** A control that is held down, and the frame one is drawn in. */
  hold: '#px-captcha',
  holdFrame: 'iframe[src*="captcha-delivery.com"]',
  /** A whole document that is the challenge. */
  puzzleDocument: 'iframe[src*="_Incapsula_Resource"]',
  /** A small box that runs a verification of its own on a page. */
  securityScript: '#sec-if-cpt-container, #sec-cpt-if, #sec-container',
  /** A picture to read and type back, and a page that only waits. */
  codeBox: 'body > #captcha-container',
  waitingBox: 'body > #challenge-container',
} as const;

/** Response fields that carry a passed widget's token: a widget with one has passed. */
export const TOKENS = {
  tickToken: 'input[name="cf-turnstile-response"]',
  puzzleTokenA: 'textarea[name="g-recaptcha-response"]',
  puzzleTokenB: 'textarea[name="h-captcha-response"]',
} as const;

const CHECKING =
  /just a moment|checking your browser|checking if the site connection is secure|performing security verification|verifying you are human|verifying\.\.\.|ddos-guard|please wait while we (?:verify|check)|bir dakika l(?:ü|u)tfen|taray(?:ı|i)c(?:ı|i)n(?:ı|i)z kontrol ediliyor/i;
const BLOCKED =
  /access denied|you have been blocked|sorry, you have been blocked|unusual traffic|request blocked|too many requests|forbidden|are you a robot|incapsula incident id|reference #\s*\d+\.[0-9a-f]+|sign in to confirm you(?:'|’)re not a bot|eri(?:ş|s)im engellendi/i;
const PUZZLE = /press (?:and|&) hold|complete the security check/i;

/**
 * The frame a picture puzzle is drawn in, of both families: their challenge frame, not the small
 * one a box is drawn in. A frame of a normal size that matches this is a picture to read.
 */
export const PUZZLE_FRAME = /\/recaptcha\/(?:api2|enterprise)\/bframe|hcaptcha\.com.*frame=challenge/;
/** Words that name a waiting page only in its title: in a page's text they also end a sign-up. */
const CHECKING_TITLE = /one more step/i;

/** A page that is little more than its own challenge, where a token field means nothing yet. */
const short = (look: PageLook) => look.text.length < 1500;

/**
 * Reads a page's look into a state. Vendor markup that a normal page also carries counts only on a
 * short page: Akamai leaves its challenge script behind after the check passed, and a long article
 * with a captcha at its foot is a page to work with, not a wall.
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
  if ((look.status === 403 || look.status === 429) && look.text.length < 3000) return 'blocked';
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
  if ((CHECKING.test(look.title) || CHECKING_TITLE.test(look.title)) && brief) return 'checking';
  if (has('puzzleDocument') && brief) return 'checking';
  if (has('waitingBox') && brief) return 'checking';
  if (CHECKING.test(words) && brief) return 'checking';
  return 'clear';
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
  const seen = (selector, all) => { try { return all ? !!document.querySelector(selector) : (document.querySelector(selector) !== null); } catch { return false; } };
  const markers = Object.keys(m).filter((k) => seen(m[k], false));
  for (const key of Object.keys(t))
    if ([...document.querySelectorAll(t[key])].some((el) => (el.value || '').length > 0)) markers.push(key);
  const text = (document.body && document.body.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 4000);
  // A challenge frame drawn large is a puzzle to solve, not a box to tick.
  const puzzleFrame = new RegExp(${JSON.stringify(PUZZLE_FRAME.source)}, 'i');
  const puzzle = [...document.querySelectorAll('iframe')].some((el) => {
    if (!puzzleFrame.test(el.src || '')) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 100 && rect.height > 100 && getComputedStyle(el).visibility !== 'hidden';
  });
  // A control that is held down, and the document that draws one: where it is, if it fits.
  const hold = (() => {
    const selectors = ['#px-captcha', 'iframe[src*="captcha-delivery.com"]', 'iframe[src*="_Incapsula_Resource"]', '#sec-container'];
    for (const selector of selectors) {
      for (const element of document.querySelectorAll(selector)) {
        const rect = element.getBoundingClientRect();
        if (rect.width < 40 || rect.height < 20 || rect.width > 900 || rect.height > 900) continue;
        if (rect.left < 0 || rect.top < 0 || rect.right > innerWidth || rect.bottom > innerHeight) continue;
        if (getComputedStyle(element).visibility === 'hidden') continue;
        return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
      }
    }
    return null;
  })();
  document.documentElement.dataset.leafbotDoc ||= Math.random().toString(36).slice(2);
  return { title: document.title || '', text, markers, puzzle, hold, doc: document.documentElement.dataset.leafbotDoc };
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

/** What was already spent on a document: its waiting, and whether a checkbox was clicked. */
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
/** How long a control is held down, and how long the page is then given to pass. */
const HOLD_MS = 5_000;
const AFTER_HOLD_MS = 5_000;
const STEP_MS = 1_000;

/** Where the checkbox of such a box sits: 28 px in from the frame's left edge, halfway down. */
async function tickBoxPoint(page: Page): Promise<{ x: number; y: number } | null> {
  for (const frame of page.frames()) {
    if (!frame.url().includes('challenges.cloudflare.com')) continue;
    const el = await frame.frameElement().catch(() => null);
    if (!el) continue;
    await el.scrollIntoViewIfNeeded({ timeout: 2_000 }).catch(() => {});
    const box = await el.boundingBox().catch(() => null);
    if (!box || box.width < 100 || box.height < 40 || box.height > 120) continue;
    return { x: box.x + 28, y: box.y + box.height / 2 };
  }
  return null;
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

/** Reads the page `ms` at a time until it stops being `from`, or the budget runs out. */
async function waitWhile(
  page: Page,
  budget: Budget,
  from: WallState,
  ms: number,
  opts: WallOptions = {},
): Promise<WallState> {
  const waitMs = opts.waitMs ?? WAIT_MS;
  const stepMs = opts.stepMs ?? STEP_MS;
  const start = Date.now();
  let first = true;
  for (;;) {
    if (page.isClosed() || Date.now() - start >= ms) return from;
    if (!first && waitMs - budget.waited <= 0) return from;
    first = false;
    await page.waitForTimeout(stepMs);
    budget.waited += stepMs;
    const state = wallState(await lookAt(page));
    if (state !== from) return state;
  }
}

/**
 * Waits out what the page put in front of the bot, as far as the bot may go by itself: an
 * interstitial that clears, a widget that passes on its own, one click on a checkbox, and a wait
 * for it. Returns the state the page ends in.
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

  if (state === 'checking') {
    state = await waitWhile(page, budget, 'checking', opts.waitMs ?? WAIT_MS, opts);
    if (await settle()) return { state, look: now, budget, was };
    // A waiting page that turned into a box is a box: its widget gets the seconds it would have
    // had if it had been there from the start.
  }

  // A box with a checkbox often passes by itself; a picture puzzle never does.
  if (state === 'check' && now.mark === 'tick-box' && !now.puzzle) {
    state = await waitWhile(page, budget, 'check', opts.selfPassMs ?? SELF_PASS_MS, opts);
    if (await settle()) return { state, look: now, budget, was };
  }
  // A control that is held down: no click passes it, and no picture is read.
  if (state === 'check' && now.hold && !budget.held) {
    budget.held = true;
    const { x, y } = now.hold;
    await page.mouse.move(x, y).catch(() => undefined);
    await page.mouse.down().catch(() => undefined);
    await page.waitForTimeout(opts.holdMs ?? HOLD_MS);
    await page.mouse.up().catch(() => undefined);
    state = await waitWhile(page, budget, 'check', opts.afterHoldMs ?? AFTER_HOLD_MS, opts);
    if (await settle()) return { state, look: now, budget, was };
  }
  // A picture is not clicked: it is cut out and given to the bot to read.
  if (state === 'check' && !budget.clicked && !now.puzzle) {
    const point = await tickBoxPoint(page);
    if (point) {
      budget.clicked = true;
      await page.mouse.click(point.x, point.y).catch(() => undefined);
      state = await waitWhile(page, budget, 'check', opts.afterClickMs ?? AFTER_CLICK_MS, opts);
      if (await settle()) return { state, look: now, budget, was };
    }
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
