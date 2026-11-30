import { describe, expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import { MARKERS, PUZZLE_FRAME, waitOutWall, wallState, type PageLook } from './wall';
import { HOLD_AT, PUZZLE_AT, VENDORS } from './vendors';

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
  cdp: unknown = null,
) => {
  let read = 0;
  const clicks: [number, number][] = [];
  const holds: [number, number][] = [];
  const paths: [number, number][] = [];
  const pressDelays: number[] = [];
  return {
    clicks,
    holds,
    paths,
    pressDelays,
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
      click: async (x: number, y: number, options?: { delay?: number }) => {
        clicks.push([x, y]);
        pressDelays.push(options?.delay ?? 0);
      },
      move: async (x: number, y: number) => {
        holds.push([x, y]);
        paths.push([x, y]);
      },
      down: async () => void holds.push([0, 0]),
      up: async () => undefined,
    },
    frames: () => frames,
    context: () => ({ newCDPSession: async () => cdp }),
  } as unknown as Page & {
    clicks: [number, number][];
    holds: [number, number][];
    paths: [number, number][];
    pressDelays: number[];
    doc: string;
  };
};

/** A CDP stand-in that knows one Turnstile frame, measured at the given border quad. */
const cdpWithBox = (
  border = [100, 200, 400, 200, 400, 265, 100, 265],
  screen = { width: 1280, height: 800 },
) => {
  const calls: string[] = [];
  return {
    calls,
    send: async (method: string, params?: { frameId?: string; backendNodeId?: number }) => {
      calls.push(method);
      if (method === 'Page.getFrameTree')
        return { frameTree: { frame: { id: 'main' }, childFrames: [{ frame: { id: 'widget' } }] } };
      if (method === 'Page.getLayoutMetrics')
        return { cssVisualViewport: { clientWidth: screen.width, clientHeight: screen.height } };
      if (method === 'DOM.getFrameOwner' && params?.frameId === 'widget') return { backendNodeId: 7 };
      if (method === 'DOM.describeNode')
        return { node: { attributes: ['src', 'https://challenges.cloudflare.com/widget'] } };
      if (method === 'DOM.scrollIntoViewIfNeeded') return {};
      if (method === 'DOM.getBoxModel') return { model: { border } };
      throw new Error(`Unexpected CDP call: ${method}`);
    },
    detach: async () => {},
  };
};

/** A Turnstile frame; without a box it stands for the invisible mode, which no one clicks. */
const turnstileFrame = (box?: { x: number; y: number; width: number; height: number }) => ({
  url: () => 'https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/tickBox/if.html',
  frameElement: async () =>
    box ? { scrollIntoViewIfNeeded: async () => {}, boundingBox: async () => box } : null,
});

const opts = { waitMs: 5, stepMs: 1, selfPassMs: 2, afterClickMs: 3, holdMs: 2, afterHoldMs: 3 };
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

  it('approaches the checkbox over several steps, and holds the press a moment', async () => {
    const page = fakePage([check], [box]);
    await waitOutWall(page, null, opts);
    expect(page.clicks).toEqual([[128, 232.5]]);
    // A few steps that close in on the box, and then the click itself on the box.
    expect(page.paths).toHaveLength(3);
    expect(page.pressDelays).toHaveLength(1);
    expect(page.pressDelays[0]).toBeGreaterThanOrEqual(40);
    expect(page.pressDelays[0]).toBeLessThanOrEqual(90);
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

  it('clicks the box first, and holds a vendor control only when the click brought one', async () => {
    // The gesture a person makes at a box is a click; a hold is the second, when the vendor answers
    // the click with a held-down control of its own markup.
    const wall = fakePage(
      [
        (clicks: number) =>
          clicks === 0 ? check : { ...check, markers: ['holdFrame'], mark: 'hold', hold: { x: 40, y: 50 } },
      ],
      [box],
    );
    const one = await waitOutWall(wall, null, opts);
    expect(wall.clicks).toEqual([[128, 232.5]]);
    expect(wall.holds).toContainEqual([40, 50]);
    expect(one.state).toBe('check');
  });

  it('never presses a control that only its own words name, whatever the page says', async () => {
    // A site's own card, or a page's own "hold to delete": no vendor names it, so the page is only
    // waited out and the control is the person's.
    for (const page of [
      { title: 'Bağlantınız kontrol ediliyor', text: 'Devam etmek için butona basılı tutun' },
      { title: 'Hesabım', text: 'Bir dakika lütfen. Hesabı silmek için basılı tutun' },
      { title: 'Account', text: 'Just a moment: press and hold to delete your account' },
    ]) {
      const wall = fakePage([page]);
      const one = await waitOutWall(wall, null, opts);
      expect(one.state).toBe('checking');
      expect(wall.holds).toEqual([]);
      expect(wall.clicks).toEqual([]);
    }
  });

  it('looks for a box once on a read that found none, and not at all after the click', async () => {
    // A browser that knows no frame at all: the page is a waiting page and nothing more.
    const empty = { send: async () => ({}), detach: async () => {} };
    let sessions = 0;
    const wall = fakePage([{ title: 'Just a moment...', text: 'Checking your browser' }]);
    (wall as unknown as { context: () => unknown }).context = () => ({
      newCDPSession: async () => (sessions++, empty),
    });
    await waitOutWall(wall, null, opts);
    expect(sessions).toBe(1);

    const clicked = fakePage([check], [box]);
    await waitOutWall(clicked, null, opts);
    expect(clicked.clicks.length).toBe(1);
    (clicked as unknown as { frames: () => unknown[] }).frames = () => {
      throw new Error('looked for a box after the click');
    };
    await waitOutWall(clicked, null, opts);
  });

  it('clicks a checkbox whose frame the page cannot see, instead of waiting for ever', async () => {
    // The widget is drawn in a closed shadow root: the document never sees the frame, so the page
    // reads as if it were still waiting and no click would ever come.
    const frame = {
      url: () => 'https://challenges.cloudflare.com/x',
      evaluate: async () => null,
      frameElement: async () => ({
        scrollIntoViewIfNeeded: async () => {},
        boundingBox: async () => ({ x: 100, y: 100, width: 300, height: 65 }),
      }),
    };
    const wall = fakePage(
      [{ title: 'Bir dakika lütfen...', text: 'Güvenlik doğrulaması yapılıyor' }],
      [
        { url: () => 'https://ornek.test/', evaluate: async () => null, frameElement: async () => null },
        frame,
      ],
    );
    await waitOutWall(wall, null, opts);
    expect(wall.clicks.length).toBe(1);
  });

  it('finds a cross-origin checkbox through CDP when Playwright omits its frame', async () => {
    // The desktop bridge can leave an out-of-process frame out of page.frames(). Its owner element
    // still has a box in the top-level document, which CDP can measure without reading the frame.
    const cdp = {
      send: async (method: string, params?: { frameId?: string; backendNodeId?: number }) => {
        if (method === 'Page.getFrameTree')
          return { frameTree: { frame: { id: 'main' }, childFrames: [{ frame: { id: 'widget' } }] } };
        if (method === 'DOM.getFrameOwner' && params?.frameId === 'widget') return { backendNodeId: 7 };
        if (method === 'DOM.describeNode' && params?.backendNodeId === 7)
          return { node: { attributes: ['src', 'https://challenges.cloudflare.com/widget'] } };
        if (method === 'DOM.getBoxModel' && params?.backendNodeId === 7)
          return { model: { border: [100, 200, 400, 200, 400, 265, 100, 265] } };
        throw new Error(`Unexpected CDP call: ${method}`);
      },
      detach: async () => {},
    };
    const wall = fakePage(
      [{ title: 'Bir dakika lütfen...', text: 'Güvenlik doğrulaması yapılıyor' }],
      [],
      'one',
      cdp,
    );
    await waitOutWall(wall, null, opts);
    expect(wall.clicks).toEqual([[128, 232.5]]);
  });

  it('brings a frame checkbox on to the screen before it is clicked', async () => {
    // A frame the document cannot see may still sit further down the page: measured where it is,
    // its box gives a point the pointer cannot press, and the one click of this document is lost.
    const calls: string[] = [];
    const cdp = {
      send: async (method: string, params?: { frameId?: string; backendNodeId?: number }) => {
        calls.push(method);
        if (method === 'Page.getFrameTree')
          return { frameTree: { frame: { id: 'main' }, childFrames: [{ frame: { id: 'widget' } }] } };
        if (method === 'DOM.getFrameOwner' && params?.frameId === 'widget') return { backendNodeId: 7 };
        if (method === 'DOM.describeNode')
          return { node: { attributes: ['src', 'https://challenges.cloudflare.com/widget'] } };
        if (method === 'DOM.scrollIntoViewIfNeeded') return {};
        if (method === 'DOM.getBoxModel')
          return { model: { border: [100, 200, 400, 200, 400, 265, 100, 265] } };
        throw new Error(`Unexpected CDP call: ${method}`);
      },
      detach: async () => {},
    };
    const wall = fakePage(
      [{ title: 'Bir dakika lütfen...', text: 'Güvenlik doğrulaması yapılıyor' }],
      [],
      'one',
      cdp,
    );
    await waitOutWall(wall, null, opts);
    expect(calls).toContain('DOM.scrollIntoViewIfNeeded');
    expect(wall.clicks).toEqual([[128, 232.5]]);
  });

  it('spends no click on a frame box the screen does not hold', async () => {
    const cdp = {
      send: async (method: string, params?: { frameId?: string; backendNodeId?: number }) => {
        if (method === 'Page.getFrameTree')
          return { frameTree: { frame: { id: 'main' }, childFrames: [{ frame: { id: 'widget' } }] } };
        if (method === 'DOM.getFrameOwner' && params?.frameId === 'widget') return { backendNodeId: 7 };
        if (method === 'DOM.describeNode')
          return { node: { attributes: ['src', 'https://challenges.cloudflare.com/widget'] } };
        if (method === 'DOM.scrollIntoViewIfNeeded') return {};
        // Below the 800-pixel screen, even after the scroll: the point is not one to press.
        if (method === 'DOM.getBoxModel')
          return { model: { border: [100, 900, 400, 900, 400, 965, 100, 965] } };
        throw new Error(`Unexpected CDP call: ${method}`);
      },
      detach: async () => {},
    };
    const wall = fakePage(
      [{ title: 'Bir dakika lütfen...', text: 'Güvenlik doğrulaması yapılıyor' }],
      [],
      'one',
      cdp,
    );
    await waitOutWall(wall, null, opts);
    expect(wall.clicks).toEqual([]);
  });

  it('takes the screen the browser reports, not a guessed one', async () => {
    // The desktop bridge opens the page over CDP, where a page's own viewport answer is not to be
    // had; the browser's own layout metrics are what the screen really is.
    const short = cdpWithBox([100, 700, 400, 700, 400, 765, 100, 765], { width: 1280, height: 500 });
    const wall = fakePage(
      [{ title: 'Bir dakika lütfen...', text: 'Güvenlik doğrulaması yapılıyor' }],
      [],
      'one',
      short,
    );
    await waitOutWall(wall, null, opts);
    expect(wall.clicks).toEqual([]);

    const tall = cdpWithBox([100, 700, 400, 700, 400, 765, 100, 765], { width: 1280, height: 800 });
    const page = fakePage(
      [{ title: 'Bir dakika lütfen...', text: 'Güvenlik doğrulaması yapılıyor' }],
      [],
      'one',
      tall,
    );
    await waitOutWall(page, null, opts);
    expect(page.clicks).toEqual([[128, 732.5]]);
  });

  it('waits out the click even while the page still reads as checking', async () => {
    // A widget whose frame the page cannot see leaves the document reading as a check in progress.
    // The click still needs its seconds afterwards, or nothing tells whether it passed.
    const slow = { waitMs: 20, stepMs: 1, selfPassMs: 2, afterClickMs: 10 };
    const wall = fakePage(
      [{ title: 'Bir dakika lütfen...', text: 'Güvenlik doğrulaması yapılıyor' }],
      [],
      'one',
      cdpWithBox(),
    );
    const one = await waitOutWall(wall, null, slow);
    expect(wall.clicks.length).toBe(1);
    // The waiting spent is the waiting page's plus the whole wait the click is given.
    expect(one.budget.waited).toBeGreaterThanOrEqual(slow.waitMs + slow.afterClickMs);
  });

  it('leaves a card its vendor passes by holding unclicked', async () => {
    // The held card is named by its markup, and a box is drawn on the page as well: the click is
    // the wrong gesture for the card, and it is the only one this document is allowed.
    const wall = fakePage(
      [{ ...check, markers: ['waiting', 'hold', 'tickBox'] }],
      [turnstileFrame({ x: 100, y: 200, width: 300, height: 65 })],
    );
    await waitOutWall(wall, null, opts);
    expect(wall.clicks).toEqual([]);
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

describe('VENDORS', () => {
  it('names each vendor once, and the markers are built from those names', () => {
    // A vendor's markup is written in one place; the page read, the hold lookup and the picture all
    // take it from there, so the same frame address is not spelled out three times.
    expect(MARKERS.hold).toBe(VENDORS.perimeterx.card);
    expect(MARKERS.holdFrame).toBe(VENDORS.datadome.frame);
    expect(MARKERS.puzzleDocument).toBe(VENDORS.imperva.frame);
    expect(MARKERS.securityScript).toBe(VENDORS.akamai.card);
    expect(MARKERS.codeBox).toBe(VENDORS.awsWaf.card);
    expect(MARKERS.tickBox).toContain(VENDORS.turnstile.frame);
    expect(HOLD_AT).toContain(VENDORS.datadome.frame);
    expect(PUZZLE_AT).toContain(VENDORS.imperva.frame);
    // The gesture each card takes is part of the vendor's entry, not a guess from the words.
    expect(VENDORS.perimeterx.gesture).toBe('hold');
    expect(VENDORS.turnstile.gesture).toBe('tick-box');
    expect(VENDORS.recaptcha.gesture).toBe('puzzle');
    // Akamai's box runs by itself and lets the page through: it is waited out, never pressed.
    expect(VENDORS.akamai.gesture).toBe('wait');
    expect(HOLD_AT.some((selector) => VENDORS.akamai.card.split(', ').includes(selector))).toBe(false);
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

  it('reads a page that says it is checking only in its body', () => {
    // A waiting page may carry its words in the body alone, in any of the languages it comes in.
    expect(wallState(look({ text: 'Bir dakika lütfen, bağlantınız kontrol ediliyor' }))).toBe('checking');
    expect(wallState(look({ text: 'Tarayıcınız kontrol ediliyor' }))).toBe('checking');
    expect(wallState(look({ text: 'Bağlantınız kontrol ediliyor...' }))).toBe('checking');
    expect(wallState(look({ text: 'DDoS-Guard by Station X' }))).toBe('checking');
    expect(wallState(look({ text: 'Verifying you are human' }))).toBe('checking');
  });

  it('reads a page that only borrows the words of a wait as one to wait, never as a check', () => {
    // An account page with "hold to delete" and a payment screen that says it is being checked: no
    // vendor names a card, so at most the page is waited out, and its controls are its own.
    expect(wallState(look({ text: 'Hesabım. Silmek için basılı tut.' }))).toBe('clear');
    expect(wallState(look({ text: 'Ödemeniz kontrol ediliyor. Onaylamak için basılı tut.' }))).toBe('clear');
    expect(wallState(look({ text: 'One more step: press and hold to delete your account.' }))).toBe('clear');
    expect(wallState(look({ text: 'Bir dakika lütfen. Hesabı silmek için basılı tutun.' }))).toBe('checking');
  });

  it('knows the frame kinds of the newer checks', () => {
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
    expect(wallState(look({ status: 403, title: 'Forbidden', text: 'Not here' }))).toBe('blocked');
    expect(wallState(look({ status: 403, text: 'Nothing for you here' }))).toBe('blocked');
  });

  it('reads a check that comes with a 403 as the check, not as a refusal', () => {
    // A held-down card, a waiting page and a box are all served with a 403 while they stand.
    const held = { title: 'Access to this page has been denied', markers: ['hold'] };
    expect(
      wallState(look({ ...held, status: 403, text: 'Bağlantınız kontrol ediliyor... Basılı Tut' })),
    ).toBe('check');
    expect(wallState(look({ status: 403, title: 'Just a moment...', markers: ['waiting'] }))).toBe(
      'checking',
    );
    expect(wallState(look({ status: 403, markers: ['tickBox'], text: 'Verify you are human' }))).toBe(
      'check',
    );
    expect(wallState(look({ status: 403, text: 'Bağlantınız kontrol ediliyor...' }))).toBe('checking');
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
