import { createServer as httpServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { BrowserInputEvent } from '@leafbot/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { findBrowser } from '../src/browser/find';
import { testServer, waitFor, warmBrowser, type TestServer } from './helpers';

/** Chromium's own sandbox cannot start as root; LEAFBOT_SANDBOX=0 turns it off where it is denied. */
const SANDBOX = process.getuid?.() !== 0 && process.env.LEAFBOT_SANDBOX !== '0';

/** A real browser: LEAFBOT_TEST_BROWSER, or one found on this machine. */
const BROWSER = process.env.LEAFBOT_TEST_BROWSER ?? findBrowser();

describe('a person’s tab input as it arrives', () => {
  it('is read as such, a new tab without a name and the others with one', () => {
    for (const input of [
      { type: 'tab', action: 'new' },
      { type: 'tab', action: 'select', id: 't1' },
      { type: 'tab', action: 'close', id: 't2' },
    ])
      expect(BrowserInputEvent.parse({ botId: 'b1', input }).input).toEqual(input);
    expect(BrowserInputEvent.safeParse({ botId: 'b1', input: { type: 'tab', action: 'move' } }).success).toBe(
      false,
    );
  });
});

describe.skipIf(!BROWSER)('the tabs of a bot’s browser', () => {
  let site: Server;
  let base: string;
  let t: TestServer;

  beforeAll(async () => {
    await warmBrowser(BROWSER!, SANDBOX);
    site = httpServer((req, res) => {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      const name = req.url === '/b' ? 'B' : 'A';
      res.end(`<title>${name}</title><h1>Sayfa ${name}</h1>`);
    });
    await new Promise<void>((r) => site.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((r) => site.close(() => r())));

  beforeEach(async () => {
    t = await testServer({ browserPath: BROWSER, browserSandbox: SANDBOX, browserLocalHosts: ['127.0.0.1'] });
  });
  afterEach(() => t.dispose());

  /** Two tabs, A behind and B in front, with the person in control. */
  const twoTabs = async () => {
    const bot = await t.bot();
    const browser = t.services.ctx.browser;
    await browser.setControl(bot.id, true);
    await browser.input(bot.id, { type: 'open', url: `${base}/a` });
    await waitFor(async () => browser.state(bot.id).title === 'A');
    await browser.input(bot.id, { type: 'tab', action: 'new' });
    await browser.input(bot.id, { type: 'open', url: `${base}/b` });
    await waitFor(async () => browser.state(bot.id).title === 'B');
    return { bot, browser };
  };

  it('lists every tab with its page, the one in front marked', async () => {
    const { bot, browser } = await twoTabs();
    const tabs = browser.state(bot.id).tabList!;
    expect(tabs).toHaveLength(2);
    expect(tabs[0]).toMatchObject({ url: `${base}/a`, title: 'A', active: false });
    expect(tabs[1]).toMatchObject({ url: `${base}/b`, title: 'B', active: true });
    expect(tabs[0]!.id).not.toBe(tabs[1]!.id);
  });

  it('lets the person in control bring a tab to the front and close one', async () => {
    const { bot, browser } = await twoTabs();
    const [a, b] = browser.state(bot.id).tabList!;

    await browser.input(bot.id, { type: 'tab', action: 'select', id: a!.id });
    // The tab's title is known at once, not only after its page is read again.
    expect(browser.state(bot.id)).toMatchObject({ url: `${base}/a`, title: 'A' });

    await browser.input(bot.id, { type: 'tab', action: 'close', id: a!.id });
    await waitFor(async () => browser.state(bot.id).tabList?.length === 1);
    expect(browser.state(bot.id).tabList![0]).toMatchObject({ id: b!.id, title: 'B', active: true });
    expect(browser.state(bot.id).url).toBe(`${base}/b`);
  });

  it('leaves the tabs alone for a person who does not hold the browser', async () => {
    const { bot, browser } = await twoTabs();
    const [a] = browser.state(bot.id).tabList!;
    await browser.setControl(bot.id, false);

    await browser.input(bot.id, { type: 'tab', action: 'select', id: a!.id });
    await browser.input(bot.id, { type: 'tab', action: 'close', id: a!.id });
    await browser.input(bot.id, { type: 'tab', action: 'new' });
    const tabs = browser.state(bot.id).tabList!;
    expect(tabs).toHaveLength(2);
    expect(tabs[1]).toMatchObject({ title: 'B', active: true });
  });
});
