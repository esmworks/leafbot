import { describe, expect, it } from 'vitest';
import { type BotBrowser, CdpEndpoint, type Tab } from './endpoint';

class FakeTab implements Tab {
  sent: { method: string; sessionId: string }[] = [];
  closed = false;
  private n = 0;
  constructor(
    readonly targetId: string,
    readonly openerId: string | undefined = undefined,
  ) {}
  url() {
    return 'https://a.example/';
  }
  title() {
    return 'A';
  }
  async attach() {
    return `${this.targetId}-S${++this.n}`;
  }
  async detach() {}
  async send(method: string, _params: unknown, sessionId: string) {
    this.sent.push({ method, sessionId });
    return { echoed: method };
  }
  close() {
    this.closed = true;
  }
}

function setUp() {
  const tabs: FakeTab[] = [];
  const out: Record<string, unknown>[] = [];
  const browser: BotBrowser = {
    contextId: 'ctx',
    tabs: () => tabs,
    openTab: async () => {
      const t = new FakeTab(`T${tabs.length + 1}`);
      tabs.push(t);
      return t;
    },
    setDownloads: () => {},
    cancelDownload: () => {},
    getCookies: async () => [],
    setCookies: async () => {},
    clearCookies: async () => {},
    showWindow: async () => {},
    hideWindow: async () => {},
    viewport: () => ({ width: 1280, height: 800 }),
  };
  const unknown: string[] = [];
  const ep = new CdpEndpoint(
    browser,
    (m) => out.push(m as Record<string, unknown>),
    {
      product: 'Chrome/156.0.8078.96',
      userAgent: 'UA',
      v8: '14',
    },
    (m) => unknown.push(m),
  );
  let id = 0;
  const call = async (method: string, params: object = {}, sessionId?: string) => {
    const mid = ++id;
    await ep.receive(JSON.stringify({ id: mid, method, params, ...(sessionId && { sessionId }) }));
    return out.find((m) => m.id === mid)!;
  };
  return { tabs, out, ep, call, unknown };
}

describe('a bot’s browser as the server’s Playwright sees it', () => {
  it('announces the open tabs before it answers the automatic attach', async () => {
    const { tabs, out, call } = setUp();
    tabs.push(new FakeTab('T1'));
    const answer = await call('Target.setAutoAttach', { autoAttach: true, flatten: true });
    const attached = out.findIndex((m) => m.method === 'Target.attachedToTarget');
    expect(attached).toBeGreaterThanOrEqual(0);
    expect(attached).toBeLessThan(out.indexOf(answer));
    expect(out[attached]!.params).toMatchObject({
      sessionId: 'T1-S1',
      targetInfo: { targetId: 'T1', type: 'page', browserContextId: 'ctx' },
    });
  });

  it('opens a tab and announces it before giving its id', async () => {
    const { out, call } = setUp();
    await call('Target.setAutoAttach', { autoAttach: true });
    const answer = await call('Target.createTarget', { url: 'about:blank' });
    expect(answer.result).toEqual({ targetId: 'T1' });
    expect(out.findIndex((m) => m.method === 'Target.attachedToTarget')).toBeLessThan(out.indexOf(answer));
  });

  it('passes a session’s commands and events to its own tab, and frames’ sessions too', async () => {
    const { tabs, out, ep, call } = setUp();
    tabs.push(new FakeTab('T1'));
    await call('Target.setAutoAttach', { autoAttach: true });
    const answer = await call('Page.enable', {}, 'T1-S1');
    expect(answer).toMatchObject({ result: { echoed: 'Page.enable' }, sessionId: 'T1-S1' });
    expect(tabs[0]!.sent).toEqual([{ method: 'Page.enable', sessionId: 'T1-S1' }]);

    // A frame's session the page's session attached is routed to the same tab.
    ep.tabEvent(tabs[0]!, 'Target.attachedToTarget', { sessionId: 'FRAME' }, 'T1-S1');
    await call('Runtime.runIfWaitingForDebugger', {}, 'FRAME');
    expect(tabs[0]!.sent.at(-1)).toEqual({ method: 'Runtime.runIfWaitingForDebugger', sessionId: 'FRAME' });

    // Events of the app's own session to the page never reach the server.
    const before = out.length;
    ep.tabEvent(tabs[0]!, 'Page.loadEventFired', {}, undefined);
    expect(out.length).toBe(before);
    ep.tabEvent(tabs[0]!, 'Page.loadEventFired', {}, 'T1-S1');
    expect(out.at(-1)).toEqual({ method: 'Page.loadEventFired', params: {}, sessionId: 'T1-S1' });
  });

  it('gives a session of its own on the browser’s session, and says when its tab closes', async () => {
    const { tabs, out, ep, call } = setUp();
    tabs.push(new FakeTab('T1'));
    await call('Target.setAutoAttach', { autoAttach: true });
    const browserSession = ((await call('Target.attachToBrowserTarget')).result as { sessionId: string })
      .sessionId;
    const extra = await call('Target.attachToTarget', { targetId: 'T1', flatten: true }, browserSession);
    expect(extra.result).toEqual({ sessionId: 'T1-S2' });

    ep.tabClosed(tabs[0]!);
    const detached = out.filter((m) => m.method === 'Target.detachedFromTarget');
    expect(detached).toContainEqual({
      method: 'Target.detachedFromTarget',
      params: { sessionId: 'T1-S1', targetId: 'T1' },
    });
    expect(detached).toContainEqual({
      method: 'Target.detachedFromTarget',
      params: { sessionId: 'T1-S2', targetId: 'T1' },
      sessionId: browserSession,
    });
    expect((await call('Page.enable', {}, 'T1-S1')).error).toMatchObject({ code: -32001 });
  });

  it('refuses what it does not know, and a second browser context', async () => {
    const { call, unknown } = setUp();
    expect((await call('Browser.crash')).error).toMatchObject({ code: -32601 });
    expect(unknown).toEqual(['Browser.crash']);
    expect((await call('Target.createBrowserContext')).error).toBeDefined();
  });

  it('tells the server of downloads only once it asked for their events', async () => {
    const { tabs, out, ep, call } = setUp();
    tabs.push(new FakeTab('T1'));
    ep.downloadBegan({ tab: tabs[0]!, guid: 'g', url: 'https://a.example/f', suggestedFilename: 'f' });
    expect(out).toEqual([]);
    await call('Browser.setDownloadBehavior', {
      behavior: 'allowAndName',
      downloadPath: '/tmp/x',
      eventsEnabled: true,
    });
    ep.downloadBegan({ tab: tabs[0]!, guid: 'g', url: 'https://a.example/f', suggestedFilename: 'f' });
    expect(out.at(-1)).toEqual({
      method: 'Browser.downloadWillBegin',
      params: { frameId: 'T1', guid: 'g', url: 'https://a.example/f', suggestedFilename: 'f' },
    });
  });
});
