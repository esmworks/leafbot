/**
 * What a meeting page shows about its people, read in the bot's browser while a call is listened to:
 * the live captions (which carry the speaker's name), who is in the call, who is marked as speaking,
 * and the messages of the meeting's chat. A script in every frame of the page (meeting sites draw
 * their call in a frame) looks at the page about once a second and reports what is new through a
 * binding; the server turns it into transcript lines (see `services/calls.ts`).
 *
 * The selectors below are the sites' own and change without notice; they are best effort. Each
 * site has a table of them in `ADAPTERS` and, for captions, a fallback that does not rely on class
 * names (a row is the part of the captions that holds one avatar). Whatever a site changes, the
 * bot's own audio listening still works as before: this only adds names, captions and chat.
 */

/** The page calls this with what is new, as JSON. */
export const MEETING_BINDING = '__leafbotMeetingReport';

/** How often the page is looked at. */
export const MEETING_TICK_MS = 1_000;

/** A caption row is final once it has not changed for this long, or is gone from the page. */
export const MEETING_SETTLE_MS = 3_000;

/** What the page reports: lines are what was said or written since the last report. */
export interface MeetingReport {
  /** People in the call, when the page lists them. */
  people?: string[];
  /** People the page marks as speaking right now. */
  speaking?: string[];
  /** The page shows a captions area. */
  captions?: boolean;
  lines?: MeetingLine[];
}

export interface MeetingLine {
  kind: 'caption' | 'chat';
  /** Who said or wrote it; empty when the page does not say. */
  who: string;
  text: string;
}

/**
 * Where a chat message is typed, tried in this order in every frame of the page. Typing and the
 * Enter key are the browser's own (a plain field is filled, a rich editor is typed into).
 */
export const CHAT_INPUT_SELECTORS = [
  // Jitsi
  '#usermsg',
  // Teams
  '[data-tid="ckeditor"][contenteditable="true"]',
  '[role="textbox"][contenteditable="true"][aria-label*="message" i]',
  // Zoom
  '.chat-rtf-box__editor-outer [contenteditable="true"]',
  'textarea.chat-box__chat-textarea',
  // Meet and anything else that follows the usual labels
  'textarea[aria-label*="message" i]',
  'textarea[placeholder*="message" i]',
  'textarea[aria-label*="mesaj" i]',
];

/**
 * Runs in the page's frames, on every new document once installed. Inert until
 * `__leafbotMeeting.start()`. Kept as text, not a function: a compiled function may call helpers of
 * the bundler that do not exist in the page.
 */
const MEETING = `(binding, tickMs, settleMs) => {
  if (window.__leafbotMeeting) return;
  const ADAPTERS = {
    meet: {
      captions: { roots: ['[role="region"][aria-label*="aption" i]', '[role="region"][aria-label*="altyaz" i]'],
        row: '.nMcdL', speaker: '.NWpY1d, .KcIKyf', text: '.ygicle, .VbkSUe' },
      people: ['[role="list"][aria-label*="articipant" i] [role="listitem"]', '[role="list"][aria-label*="atılımcı" i] [role="listitem"]'],
      speaking: [],
      chat: { item: '[data-message-id]', sender: '[data-sender-name]', senderAttr: 'data-sender-name', text: '[data-message-text], .oIy2qc' },
    },
    teams: {
      captions: { roots: ['[data-tid="closed-caption-renderer-wrapper"]', '[data-tid="closed-captions-renderer"]'],
        row: '[data-tid="closed-caption-message"], .ui-chat__item', speaker: '[data-tid="author"]', text: '[data-tid="closed-caption-text"]' },
      people: ['[data-tid="roster-list"] [role="listitem"]', '[data-tid^="participant-item"]'],
      speaking: [],
      chat: { item: '[data-tid="chat-pane-message"]', sender: '[data-tid="message-author-name"]', text: '[data-tid="message-body-content"], [data-tid="chat-pane-message"]' },
    },
    jitsi: {
      captions: { roots: ['.transcription-subtitles', '#subtitles'], splitName: true },
      people: ['.videocontainer .displayname', '#localDisplayName'],
      speaking: ['.videocontainer.active-speaker .displayname'],
      chat: { item: '#chatconversation .chatmessage', sender: '.display-name', text: '.usermessage, .messagecontent' },
    },
    zoom: {
      captions: { roots: ['#live-transcription-subtitle', '.live-transcription-subtitle__box'], splitName: true },
      people: ['.participants-item__display-name'],
      speaking: ['.participants-item__item--speaking .participants-item__display-name'],
      chat: { item: '.chat-message__container', sender: '.chat-message__sender', text: '.chat-message__text-box' },
    },
  };
  const platform = () => {
    const h = location.hostname;
    if (h === 'meet.google.com') return 'meet';
    if (/(^|\\.)(teams\\.microsoft\\.com|teams\\.live\\.com|teams\\.cloud\\.microsoft)$/.test(h)) return 'teams';
    if (/(^|\\.)zoom\\.(us|com)$/.test(h)) return 'zoom';
    if (document.querySelector('#videoconference_page, #largeVideoContainer, .videocontainer')) return 'jitsi';
    return null;
  };

  const clean = (s, max) => String(s || '').replace(/[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029]+/g, ' ').replace(/\\s+/g, ' ').trim().slice(0, max);
  const all = (root, sel) => { try { return sel ? Array.from(root.querySelectorAll(sel)) : []; } catch { return []; } };
  const first = (root, sel) => { try { return sel ? root.querySelector(sel) : null; } catch { return null; } };
  const visible = (el) => !el.hidden && el.getAttribute('aria-hidden') !== 'true';
  // The pieces of text in an element, in order: elements with no element inside them.
  const leaves = (el) => all(el, '*').filter((e) => !e.children.length && !e.closest('button') && clean(e.textContent, 400))
    .map((e) => clean(e.textContent, 400));
  const splitName = (s) => { const m = /^([^:]{1,60}):\\s*([\\s\\S]+)$/.exec(s); return m ? [m[1].trim(), m[2].trim()] : ['', s]; };

  // The rows of a captions area: the site's own row selector, else the part of the area that holds
  // one avatar, else the whole area as one row.
  const rowsOf = (root, cfg) => {
    const own = all(root, cfg.row).filter(visible);
    if (own.length) return own;
    const imgs = all(root, 'img');
    if (imgs.length) {
      const rows = [];
      for (const img of imgs) {
        let el = img;
        while (el.parentElement && el.parentElement !== root && all(el.parentElement, 'img').length === 1) el = el.parentElement;
        if (!rows.includes(el)) rows.push(el);
      }
      return rows;
    }
    return [root];
  };
  const parseRow = (row, cfg) => {
    const sp = first(row, cfg.speaker), tx = first(row, cfg.text);
    if (sp && tx) return [clean(sp.textContent, 80), clean(tx.textContent, 2000)];
    if (cfg.splitName || row.children.length === 0) return splitName(clean(row.textContent, 2000));
    const parts = leaves(row);
    if (parts.length >= 2) return [clean(parts[0], 80), clean(parts.slice(1).join(' '), 2000)];
    return ['', clean(parts[0] || row.textContent, 2000)];
  };

  let on = false, timer = null, last = '';
  let rows = new Map();
  const seen = new WeakSet();
  let pending = [];

  const flush = (st, force, now) => {
    if (!st.text || st.text === st.sent) return;
    if (!force && now - st.changed < settleMs) return;
    const text = st.sent && st.text.startsWith(st.sent) ? st.text.slice(st.sent.length).trim() : st.text;
    st.sent = st.text;
    if (text) pending.push({ kind: 'caption', who: st.who, text });
  };

  const tick = (final) => {
    const ad = ADAPTERS[platform()];
    if (!ad) return;
    const now = Date.now();
    let area = null;
    for (const sel of ad.captions.roots) { area = first(document, sel); if (area) break; }
    const present = new Set();
    if (area) {
      for (const row of rowsOf(area, ad.captions)) {
        present.add(row);
        const [who, text] = parseRow(row, ad.captions);
        let st = rows.get(row);
        if (st && st.who !== who) { flush(st, true, now); st = null; }
        if (!st) { st = { who, text: '', sent: '', changed: now }; rows.set(row, st); }
        if (text !== st.text) { st.text = text; st.changed = now; }
      }
    }
    for (const [row, st] of rows) {
      if (!present.has(row)) { flush(st, true, now); rows.delete(row); }
      else flush(st, !!final, now);
    }
    const people = [];
    for (const sel of ad.people) for (const el of all(document, sel)) {
      const name = clean(el.getAttribute('aria-label') || leaves(el)[0] || el.textContent, 80);
      if (name && !people.includes(name)) people.push(name);
    }
    const speaking = [];
    for (const sel of ad.speaking) for (const el of all(document, sel)) {
      const name = clean(el.textContent, 80);
      if (name && !speaking.includes(name)) speaking.push(name);
    }
    for (const el of all(document, ad.chat.item)) {
      if (seen.has(el)) continue;
      const tx = clean((first(el, ad.chat.text) || el).textContent, 1000);
      if (!tx) continue;
      seen.add(el);
      const sender = first(el, ad.chat.sender) || (ad.chat.senderAttr && el.closest('[' + ad.chat.senderAttr + ']'));
      const who = clean(sender ? (ad.chat.senderAttr && sender.getAttribute(ad.chat.senderAttr)) || sender.textContent : '', 80);
      pending.push({ kind: 'chat', who, text: tx });
    }
    const report = { captions: !!area, people: people.slice(0, 100), speaking, lines: pending.splice(0, 50) };
    const key = JSON.stringify([report.captions, report.people, report.speaking]);
    const send = window[binding];
    if (typeof send !== 'function') { pending = report.lines.concat(pending); return; }
    if (report.lines.length || key !== last) {
      last = key;
      if (!report.lines.length) delete report.lines;
      send(JSON.stringify(report));
    }
  };

  window.__leafbotMeeting = {
    start() { if (on) return; on = true; timer = setInterval(() => tick(false), tickMs); tick(false); },
    stop() { if (!on) return; on = false; clearInterval(timer); tick(true); },
  };
}`;

/** The script for `addInitScript` and `evaluate`, with the look interval (shorter in tests). */
export function meetingScript(tickMs = MEETING_TICK_MS, settleMs = MEETING_SETTLE_MS): string {
  return `(${MEETING})(${JSON.stringify(MEETING_BINDING)}, ${tickMs}, ${settleMs});`;
}

export const MEETING_SCRIPT = meetingScript();

/** Starts the script in a frame: its first look, then every tick. */
export const MEETING_START = 'window.__leafbotMeeting && window.__leafbotMeeting.start()';
/** Stops it; the rows still being drawn are reported as they are. */
export const MEETING_STOP = 'window.__leafbotMeeting && window.__leafbotMeeting.stop()';

/** A report from the page as the server takes it: names and texts without line breaks or length beyond what a line holds. */
export function parseReport(raw: unknown): MeetingReport | null {
  if (typeof raw !== 'string' || raw.length > 400_000) return null;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const names = (a: unknown) =>
    Array.isArray(a)
      ? a
          .filter((x): x is string => typeof x === 'string')
          .map((x) => cleanName(x))
          .filter(Boolean)
          .slice(0, 100)
      : undefined;
  const lines: MeetingLine[] = [];
  if (Array.isArray(o.lines))
    for (const l of o.lines.slice(0, 50)) {
      if (!l || typeof l !== 'object') continue;
      const { kind, who, text } = l as Record<string, unknown>;
      if ((kind !== 'caption' && kind !== 'chat') || typeof text !== 'string') continue;
      const t = cleanText(text, kind === 'chat' ? 1000 : 2000);
      if (t) lines.push({ kind, who: typeof who === 'string' ? cleanName(who) : '', text: t });
    }
  return {
    ...(names(o.people) && { people: names(o.people) }),
    ...(names(o.speaking) && { speaking: names(o.speaking) }),
    ...(typeof o.captions === 'boolean' && { captions: o.captions }),
    ...(lines.length && { lines }),
  };
}

/** Control characters and line breaks become spaces, so that a name or text cannot start a transcript line. */
export function cleanText(s: string, max: number): string {
  return (
    s
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, max)
  );
}

export function cleanName(s: string): string {
  return cleanText(s, 80);
}
