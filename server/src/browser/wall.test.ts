import { describe, expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import { PUZZLE_FRAME, waitOutWall, wallState, type PageLook } from './wall';

const look = (o: Partial<PageLook>): PageLook => ({
  title: '',
  text: '',
  markers: [],
  mark: null,
  puzzle: false,
  hold: null,
  ...o,
});

/**
 * A fake page: each evaluate answers the next scripted look (the last one repeating); a look may
 * also be a function of how many clicks were made. `doc` stands for the document, so a page keeps
 * the budget of one document.
 */
const fakePage = (
  looks: (Partial<PageLook> | ((clicks: number, holds: number) => Partial<PageLook>))[],
  frames: unknown[] = [],
  doc = 'one',
) => {
  let read = 0;
  const clicks: [number, number][] = [];
  const holds: [number, number][] = [];
  return {
    clicks,
    holds,
    doc,
    url: () => 'https://example.com/',
    isClosed: () => false,
    waitForTimeout: async () => {},
    reload: async () => {},
    evaluate: async () => {
      const one = looks[Math.min(read++, looks.length - 1)];
      const o = typeof one === 'function' ? one(clicks.length, holds.filter(([, y]) => y !== 0).length) : one;
      return { title: '', text: '', markers: [], puzzle: false, hold: null, mark: null, ...o, doc };
    },
    mouse: {
      click: async (x: number, y: number) => void clicks.push([x, y]),
      move: async (x: number, y: number) => void holds.push([x, y]),
      down: async () => void holds.push([0, 0]),
      up: async () => undefined,
    },
    frames: () => frames,
  } as unknown as Page & { clicks: [number, number][]; holds: [number, number][]; doc: string };
};

/** A Turnstile frame; without a box it stands for the invisible mode, which no one clicks. */
const turnstileFrame = (box?: { x: number; y: number; width: number; height: number }) => ({
  url: () => 'https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/tickBox/if.html',
  frameElement: async () =>
    box ? { scrollIntoViewIfNeeded: async () => {}, boundingBox: async () => box } : null,
});

const opts = { waitMs: 5, stepMs: 1, selfPassMs: 2, afterClickMs: 3 };
const box = turnstileFrame({ x: 100, y: 200, width: 300, height: 65 });
const check = {
  title: 'Just a moment...',
  text: 'Verify you are human',
  markers: ['waiting', 'tickBox'],
};
const clear = { title: 'News', text: 'x'.repeat(300) };

describe('waitOutWall', () => {
  it('gives a box that shows after a waiting page its own seconds before any click', async () => {
    const tick = { title: 'Example', text: 'Verify you are human', markers: ['tickBox'] };
    const page = fakePage(
      [{ title: 'Just a moment...', text: 'Checking your browser', markers: ['waiting'] }, tick, tick, clear],
      [box],
    );
    expect((await waitOutWall(page, null, opts)).state).toBe('clear');
    expect(page.clicks).toEqual([]);
  });

  it('lets an interstitial clear without a click', async () => {
    const page = fakePage([
      { title: 'Just a moment...', text: 'Checking your browser', markers: ['waiting'] },
      clear,
    ]);
    expect((await waitOutWall(page, null, opts)).state).toBe('clear');
    expect(page.clicks).toEqual([]);
  });

  it('gives a widget its own seconds to pass before the checkbox is clicked', async () => {
    // The first read is a check, the second one clears: the wait for the widget alone was enough.
    const page = fakePage([check, clear], [box]);
    expect((await waitOutWall(page, null, opts)).state).toBe('clear');
    expect(page.clicks).toEqual([]);
  });

  it('clicks the checkbox once and leaves a check that stays to the person', async () => {
    const page = fakePage([check], [box]);
    const one = await waitOutWall(page, null, opts);
    expect(one.state).toBe('check');
    expect(one.was).toBe('check');
    expect(page.clicks).toEqual([[128, 232.5]]);
    // A second read of the same document never clicks again.
    await waitOutWall(page, null, opts);
    expect(page.clicks).toEqual([[128, 232.5]]);
  });

  it('reports a check that cleared after the click', async () => {
    const page = fakePage([(clicks: number) => (clicks > 0 ? clear : check)], [box]);
    const one = await waitOutWall(page, null, opts);
    expect(one.state).toBe('clear');
    expect(one.was).toBe('check');
    expect(page.clicks.length).toBe(1);
  });

  it('shares the waiting of a document between reads', async () => {
    // The first read spends the whole budget on the interstitial; the next one does not wait again.
    const page = fakePage([
      { title: 'Just a moment...', text: 'Checking your browser', markers: ['waiting'] },
    ]);
    expect((await waitOutWall(page, null, opts)).state).toBe('checking');
    expect((await waitOutWall(page, null, opts)).budget.waited).toBeGreaterThanOrEqual(opts.waitMs);
    expect((await waitOutWall(page, null, opts)).budget.waited).toBeGreaterThanOrEqual(opts.waitMs);
  });

  it('holds a held-down control once, and leaves it to the person when it stays', async () => {
    const wall = fakePage([{ ...check, puzzle: true, mark: 'hold', hold: { x: 40, y: 50 } }]);
    const one = await waitOutWall(wall, null, opts);
    expect(one.state).toBe('check');
    // The pointer went to the control and was pressed and let go: two marks and the point.
    expect(wall.holds).toContainEqual([40, 50]);
    expect(wall.clicks).toEqual([]);
    // A second read of the same document does not hold again.
    const before = wall.holds.length;
    await waitOutWall(wall, null, opts);
    expect(wall.holds.length).toBe(before);
  });

  it('does not hold a control the page shows while the box still passes by itself', async () => {
    const wall = fakePage([{ ...check, hold: { x: 40, y: 50 } }, clear]);
    expect((await waitOutWall(wall, null, opts)).state).toBe('clear');
    expect(wall.holds).toEqual([]);
  });

  it('decides on the page as it is after a wait, not on the look that started it', async () => {
    // A waiting page that turns into a held-down control: the hold is made, though the first look
    // was a waiting page and carried no control at all.
    const wall = fakePage([
      {
        title: 'Just a moment...',
        text: 'Checking your browser',
        markers: ['waiting'],
        mark: 'waiting-page',
      },
      { ...check, puzzle: true, mark: 'hold', hold: { x: 40, y: 50 } },
    ]);
    const one = await waitOutWall(wall, null, opts);
    expect(one.state).toBe('check');
    expect(wall.holds).toContainEqual([40, 50]);
  });

  it('does not click a puzzle, a frame with no checkbox, or the invisible mode', async () => {
    const puzzle = fakePage(
      [{ ...check, puzzle: true }],
      [turnstileFrame({ x: 10, y: 10, width: 400, height: 500 })],
    );
    expect((await waitOutWall(puzzle, null, opts)).state).toBe('check');
    expect(puzzle.clicks).toEqual([]);

    const invisible = fakePage([check], [turnstileFrame()]);
    expect((await waitOutWall(invisible, null, opts)).state).toBe('check');
    expect(invisible.clicks).toEqual([]);
  });

  it('does not wait out a refusal', async () => {
    const page = fakePage([{ title: 'Access denied', text: 'You do not have access' }]);
    const one = await waitOutWall(page, null, opts);
    expect(one.state).toBe('blocked');
    expect(one.budget.waited).toBe(0);
  });
});

describe('PUZZLE_FRAME', () => {
  it('matches the frame a picture is drawn in, of both families, and not the small box', () => {
    expect(PUZZLE_FRAME.test('https://www.google.com/recaptcha/api2/bframe?k=x&hl=tr')).toBe(true);
    expect(PUZZLE_FRAME.test('https://www.google.com/recaptcha/enterprise/bframe?k=x')).toBe(true);
    expect(PUZZLE_FRAME.test('https://newassets.hcaptcha.com/captcha/v1/x/frame=challenge')).toBe(true);
    // The small frames: an anchor checkbox and an invisible widget.
    expect(PUZZLE_FRAME.test('https://www.google.com/recaptcha/api2/anchor?k=x')).toBe(false);
    expect(PUZZLE_FRAME.test('https://newassets.hcaptcha.com/captcha/v1/x/frame=checkbox')).toBe(false);
  });
});

describe('wallState', () => {
  it('tells a self-clearing interstitial from a challenge a person answers', () => {
    expect(wallState(look({ title: 'Just a moment...', text: 'Checking your browser' }))).toBe('checking');
    expect(wallState(look({ markers: ['waiting'], text: 'Performing security verification' }))).toBe(
      'checking',
    );
    expect(wallState(look({ ...check, text: 'Verify you are human' }))).toBe('check');
    expect(wallState(look({ markers: ['puzzleFrameA'], text: 'Verify you are human' }))).toBe('check');
    expect(wallState(look({ markers: ['hold'], text: 'Press & Hold' }))).toBe('check');
  });

  it('takes "one more step" for a waiting page only in its title, not in a sign-up text', () => {
    expect(wallState(look({ title: 'One more step', text: 'Please wait' }))).toBe('checking');
    expect(wallState(look({ title: 'Welcome', text: 'One more step to finish your sign-up' }))).toBe('clear');
  });

  it('knows the vendors of the newer checks', () => {
    expect(wallState(look({ markers: ['holdFrame'], text: 'One more step' }))).toBe('check');
    expect(wallState(look({ markers: ['codeBox'], text: 'Verify' }))).toBe('check');
    expect(wallState(look({ markers: ['puzzleDocument'], text: 'Checking' }))).toBe('check');
    expect(wallState(look({ markers: ['puzzleDocument'], text: 'Checking', puzzle: true }))).toBe('check');
    expect(wallState(look({ markers: ['waitingBox'], text: 'Awaiting verification' }))).toBe('checking');
    expect(wallState(look({ markers: ['securityScript'], text: 'Verifying you are human' }))).toBe(
      'checking',
    );
  });

  it('reads a refusal as blocked, also the vendors own block pages', () => {
    expect(wallState(look({ title: 'Access denied', text: 'You do not have access' }))).toBe('blocked');
    expect(wallState(look({ status: 429, text: 'Too many requests' }))).toBe('blocked');
    expect(
      wallState(look({ markers: ['blockPage'], title: 'Attention Required!', text: 'error 1020 forbidden' })),
    ).toBe('blocked');
    expect(wallState(look({ text: 'Incapsula incident ID: 1234' }))).toBe('blocked');
    expect(wallState(look({ title: 'Access Denied', text: 'Reference #18.abc123' }))).toBe('blocked');
  });

  it('leaves ordinary pages alone, a long form with a reCAPTCHA at its foot too', () => {
    expect(wallState(look({ title: 'News', text: 'Today…' }))).toBe('clear');
    // A widget left on a long page of its own is not a wall; the interstitial's own markup is.
    expect(wallState(look({ markers: ['tickBox'], text: 'x'.repeat(3000) }))).toBe('clear');
    expect(wallState(look({ ...check, text: 'x'.repeat(3000) }))).toBe('checking');
    expect(wallState(look({ title: 'Sign up', text: 'x'.repeat(3000), markers: ['puzzleFrameA'] }))).toBe(
      'clear',
    );
    expect(wallState(look({ title: 'Docs: Forbidden errors', text: 'x'.repeat(3000), status: 200 }))).toBe(
      'clear',
    );
  });

  it('treats a widget with a token as passed', () => {
    expect(wallState(look({ markers: ['tickBox', 'tickToken'], text: 'Verify you are human' }))).toBe(
      'clear',
    );
    expect(wallState(look({ markers: ['puzzleFrameA', 'puzzleTokenA'], text: 'Verify' }))).toBe('clear');
    expect(wallState(look({ markers: ['puzzleFrameB', 'puzzleTokenB'], text: 'Verify' }))).toBe('clear');
  });
});
