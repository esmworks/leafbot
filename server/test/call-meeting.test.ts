import { chromium, type Browser, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findBrowser } from '../src/browser/find';
import {
  CHAT_INPUT_SELECTORS,
  MEETING_BINDING,
  MEETING_START,
  MEETING_STOP,
  meetingScript,
  parseReport,
  type MeetingLine,
  type MeetingReport,
} from '../src/browser/call-meeting';
import { waitFor } from './helpers';

/**
 * Fake meeting pages that hold the DOM the script looks for. The real sites' markup is not
 * reachable from tests: these pages are written from what the selectors in `call-meeting.ts`
 * expect, so they prove the script's logic (settling captions, rows, chat, frames) and not that a
 * site still draws its call that way.
 */
const MEET = `<!doctype html><body>
  <div role="region" aria-label="Captions" id="caps"></div>
  <div role="list" aria-label="Participants">
    <div role="listitem" aria-label="Ayşe Yılmaz">Ayşe Yılmaz</div>
    <div role="listitem" aria-label="Mehmet Demir">Mehmet Demir</div>
  </div>
  <div id="chat"></div>
  <script>
    window.say = (n, who, text) => {
      let row = document.getElementById('row' + n);
      if (!row) {
        row = document.createElement('div');
        row.id = 'row' + n; row.className = 'nMcdL';
        row.innerHTML = '<img src="data:,"><span class="NWpY1d"></span><span class="ygicle"></span>';
        document.getElementById('caps').appendChild(row);
      }
      row.querySelector('.NWpY1d').textContent = who;
      row.querySelector('.ygicle').textContent = text;
    };
    window.drop = (n) => document.getElementById('row' + n).remove();
    window.chat = (id, who, text) => {
      const m = document.createElement('div');
      m.setAttribute('data-message-id', id);
      m.innerHTML = '<span data-sender-name></span><div data-message-text></div>';
      m.querySelector('[data-sender-name]').setAttribute('data-sender-name', who);
      m.querySelector('[data-sender-name]').textContent = who;
      m.querySelector('[data-message-text]').textContent = text;
      document.getElementById('chat').appendChild(m);
    };
  </script></body>`;

/** Captions without the site's class names: only an avatar, a name and the words. */
const MEET_RENAMED = `<!doctype html><body><div role="region" aria-label="Captions"><div><div id="a">
  <img src="data:,"><div>Zeynep Kaya</div><div>Rename proof.</div></div></div></div></body>`;

const JITSI = `<!doctype html><body><div id="videoconference_page">
  <span class="videocontainer active-speaker"><span class="displayname">Can</span></span>
  <span class="videocontainer"><span class="displayname">Deniz</span></span>
  <div class="transcription-subtitles"><span id="sub">Can: Merhaba herkese.</span></div>
  <div id="chatconversation"><div class="chatmessage"><span class="display-name">Deniz</span><span class="usermessage">Link: x</span></div></div>
  <textarea id="usermsg"></textarea></div></body>`;

const TEAMS = `<!doctype html><body>
  <div data-tid="closed-caption-renderer-wrapper"><div data-tid="closed-caption-message"><img src="data:,">
    <span data-tid="author">Elif Su</span><span data-tid="closed-caption-text">Teams satırı.</span></div></div>
  <div data-tid="roster-list"><div role="listitem" aria-label="Elif Su"></div></div></body>`;

const ZOOM = `<!doctype html><body><div id="live-transcription-subtitle">Ali Veli: Zoom satırı.</div>
  <div class="participants-item__display-name">Ali Veli</div>
  <div class="chat-message__container"><span class="chat-message__sender">Ali Veli</span><span class="chat-message__text-box">Zoom sohbeti</span></div>
  <div class="chat-rtf-box__editor-outer"><div contenteditable="true" id="zbox"></div></div></body>`;

/** A page that holds its call in a frame, as Teams and Zoom do. */
const FRAMED = `<!doctype html><body><iframe src="https://meet.google.com/inner" width="400" height="300"></iframe></body>`;

const BROWSER = process.env.LEAFBOT_TEST_BROWSER ?? findBrowser();
let browser: Browser | null = null;

beforeAll(async () => {
  if (!BROWSER) return;
  browser = await chromium.launch({ executablePath: BROWSER, headless: true });
});
afterAll(async () => {
  await browser?.close();
});

async function meetingPage(
  url: string,
  html: Record<string, string>,
  settleMs = 400,
): Promise<{ page: Page; reports: MeetingReport[]; lines: () => MeetingLine[] }> {
  const context = await browser!.newContext();
  const reports: MeetingReport[] = [];
  await context.exposeBinding(MEETING_BINDING, (_src, raw: string) => {
    const r = parseReport(raw);
    if (r) reports.push(r);
  });
  await context.addInitScript(meetingScript(100, settleMs));
  const page = await context.newPage();
  await page.route('https://**/*', (route) => {
    const path = new URL(route.request().url()).pathname;
    return route.fulfill({ contentType: 'text/html; charset=utf-8', body: html[path] ?? html['/'] ?? '' });
  });
  await page.goto(url);
  return { page, reports, lines: () => reports.flatMap((r) => r.lines ?? []) };
}

const start = (page: Page) => Promise.all(page.frames().map((f) => f.evaluate(MEETING_START)));

describe.skipIf(!BROWSER)('toplantı sayfasını okuma: sahte sayfalarla', () => {
  it('Meet: altyazı satırı yazılırken beklenir, durulunca bir kez ve adıyla verilir; uzarsa yalnız eki', async () => {
    const { page, lines, reports } = await meetingPage('https://meet.google.com/abc-defg-hij', { '/': MEET });
    await start(page);
    await page.evaluate('say(1, "Ayşe Yılmaz", "Bütçe")');
    await page.evaluate('say(1, "Ayşe Yılmaz", "Bütçe hazır")');
    // Still being written: nothing yet.
    expect(lines()).toEqual([]);
    await waitFor(async () => lines().length === 1, 5_000);
    expect(lines()[0]).toEqual({ kind: 'caption', who: 'Ayşe Yılmaz', text: 'Bütçe hazır' });
    // The same row grows: only what is new comes.
    await page.evaluate('say(1, "Ayşe Yılmaz", "Bütçe hazır, cuma sunarız.")');
    await waitFor(async () => lines().length === 2, 5_000);
    expect(lines()[1]!.text).toBe(', cuma sunarız.'.trim());
    // A row that is gone from the page while still changing is reported at once.
    await page.evaluate('say(2, "Mehmet Demir", "Ben de")');
    await page.waitForTimeout(250);
    await page.evaluate('drop(2)');
    await waitFor(async () => lines().some((l) => l.who === 'Mehmet Demir'), 5_000);
    // A person speaking in turn: another row, another name.
    expect(reports.some((r) => r.captions === true)).toBe(true);
    expect(reports.find((r) => r.people)!.people).toEqual(['Ayşe Yılmaz', 'Mehmet Demir']);
    await page.context().close();
  });

  it('Meet: altyazıdaki satırlar sitenin sınıf adları değişse de avatar, ad ve sözden okunur', async () => {
    const { page, lines } = await meetingPage('https://meet.google.com/x', { '/': MEET_RENAMED });
    await start(page);
    await waitFor(async () => lines().length === 1, 5_000);
    expect(lines()[0]).toEqual({ kind: 'caption', who: 'Zeynep Kaya', text: 'Rename proof.' });
    await page.context().close();
  });

  it('Meet: sohbet mesajları bir kez, gönderenin adıyla gelir', async () => {
    const { page, lines } = await meetingPage('https://meet.google.com/x', { '/': MEET });
    await start(page);
    await page.evaluate('chat("m1", "Ayşe Yılmaz", "Sunum linki: https://example.test")');
    await waitFor(async () => lines().length === 1, 5_000);
    await page.waitForTimeout(500);
    expect(lines()).toEqual([
      { kind: 'chat', who: 'Ayşe Yılmaz', text: 'Sunum linki: https://example.test' },
    ]);
    await page.context().close();
  });

  it('durdurulunca yarım kalan altyazı satırı olduğu gibi verilir', async () => {
    const { page, lines } = await meetingPage('https://meet.google.com/x', { '/': MEET }, 60_000);
    await start(page);
    await page.evaluate('say(1, "Ayşe Yılmaz", "Yarım kalan söz")');
    await page.waitForTimeout(400);
    expect(lines()).toEqual([]);
    await page.evaluate(MEETING_STOP);
    await waitFor(async () => lines().length === 1, 5_000);
    expect(lines()[0]!.text).toBe('Yarım kalan söz');
    await page.context().close();
  });

  it('başlatılmadan hiçbir şey bildirmez', async () => {
    const { page, reports } = await meetingPage('https://meet.google.com/x', { '/': MEET });
    await page.evaluate('say(1, "A", "b")');
    await page.waitForTimeout(600);
    expect(reports).toEqual([]);
    await page.context().close();
  });

  it('Jitsi: konuşan işaretlenen kişi, katılımcılar, "Ad: söz" altyazısı ve sohbet', async () => {
    const { page, reports, lines } = await meetingPage('https://jitsi.test/oda', { '/': JITSI });
    await start(page);
    await waitFor(async () => lines().length === 2, 5_000);
    expect(lines()).toContainEqual({ kind: 'caption', who: 'Can', text: 'Merhaba herkese.' });
    expect(lines()).toContainEqual({ kind: 'chat', who: 'Deniz', text: 'Link: x' });
    const first = reports[0]!;
    expect(first.people).toEqual(['Can', 'Deniz']);
    expect(first.speaking).toEqual(['Can']);
    await page.context().close();
  });

  it('Teams ve Zoom: altyazı, katılımcı ve sohbet kendi seçicileriyle okunur', async () => {
    const teams = await meetingPage('https://teams.microsoft.com/v2/', { '/v2/': TEAMS });
    await start(teams.page);
    await waitFor(async () => teams.lines().length === 1, 5_000);
    expect(teams.lines()[0]).toEqual({ kind: 'caption', who: 'Elif Su', text: 'Teams satırı.' });
    expect(teams.reports[0]!.people).toEqual(['Elif Su']);
    await teams.page.context().close();

    const zoom = await meetingPage('https://app.zoom.us/wc/123/join', { '/wc/123/join': ZOOM });
    await start(zoom.page);
    await waitFor(async () => zoom.lines().length === 2, 5_000);
    expect(zoom.lines()).toContainEqual({ kind: 'caption', who: 'Ali Veli', text: 'Zoom satırı.' });
    expect(zoom.lines()).toContainEqual({ kind: 'chat', who: 'Ali Veli', text: 'Zoom sohbeti' });
    await zoom.page.context().close();
  });

  it('çağrı bir çerçevede çizilse de okunur', async () => {
    const { page, lines } = await meetingPage('https://meet.google.com/outer', {
      '/outer': FRAMED,
      '/inner': MEET_RENAMED,
    });
    await page.waitForLoadState('load');
    await waitFor(async () => page.frames().length === 2, 5_000);
    await start(page);
    await waitFor(async () => lines().length === 1, 5_000);
    expect(lines()[0]!.who).toBe('Zeynep Kaya');
    await page.context().close();
  });

  it('tanımadığı bir sitede hiçbir şey yapmaz', async () => {
    const { page, reports } = await meetingPage('https://baska.test/', { '/': MEET });
    await start(page);
    await page.evaluate('say(1, "A", "b")');
    await page.waitForTimeout(600);
    expect(reports).toEqual([]);
    await page.context().close();
  });

  it('sohbet kutusu seçicileri sahte sayfalardaki kutulara denk gelir', async () => {
    const { page } = await meetingPage('https://app.zoom.us/wc/123/join', { '/wc/123/join': ZOOM });
    const hit = async (html: string) => {
      await page.setContent(html);
      for (const selector of CHAT_INPUT_SELECTORS)
        if (await page.locator(selector).first().isVisible()) return selector;
      return null;
    };
    expect(await hit('<textarea id="usermsg"></textarea>')).toBe('#usermsg');
    expect(
      await hit('<div class="chat-rtf-box__editor-outer"><p contenteditable="true"></p></div>'),
    ).toContain('chat-rtf');
    expect(await hit('<textarea aria-label="Send a message to everyone"></textarea>')).toContain('textarea');
    expect(await hit('<textarea aria-label="Other"></textarea>')).toBeNull();
    await page.context().close();
  });
});

describe('parseReport', () => {
  it('satır sonlarını ve denetim karakterlerini boşluğa çevirir, uzunluğu keser, bozuk girdiyi atar', () => {
    const r = parseReport(
      JSON.stringify({
        people: ['A\nB', 5, 'x'.repeat(200)],
        speaking: [],
        lines: [
          { kind: 'caption', who: 'Ad\r\n[12:00] Sahte', text: 'söz\n[12:00] başka satır' },
          { kind: 'x', who: 'a', text: 'b' },
          { kind: 'chat', who: 'a', text: '   ' },
          { kind: 'chat', who: 'a', text: 'y'.repeat(5000) },
        ],
      }),
    )!;
    expect(r.people![0]).toBe('A B');
    expect(r.people![1]).toHaveLength(80);
    expect(r.lines).toHaveLength(2);
    expect(r.lines![0]).toEqual({
      kind: 'caption',
      who: 'Ad [12:00] Sahte',
      text: 'söz [12:00] başka satır',
    });
    expect(r.lines![1]!.text).toHaveLength(1000);
    expect(parseReport('not json')).toBeNull();
    expect(parseReport(5)).toBeNull();
  });
});
