import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { wallClock, type Bot } from '@leafbot/shared';
import { SEGMENT_MS, type CaptureState } from '../browser/call-capture';
import { cleanName, cleanText, type MeetingReport } from '../browser/call-meeting';
import type { Ctx } from '../context';
import { translator } from '../i18n';
import { HttpError } from '../util';
import { workspacePaths } from '../workspace';
import type { Services } from './index';

/** The longest a call is listened to; listening then stops on its own. */
export const CALL_MAX_MS = 3 * 60 * 60_000;
/** A call in which nobody was heard for this long is taken as over. */
export const CALL_QUIET_MS = 15 * 60_000;
/** A recording larger than this is not the page's: 30 seconds of speech is about 100 KB. */
export const CALL_MAX_SEGMENT_BYTES = 5 * 1024 * 1024;
const SWEEP_MS = 30_000;
/** What of the transcript the bot reads while the call goes on, and at its end. */
const STATUS_LINES = 40;
/** More lines than this in a minute from the page are not written: a page is not a stream to follow without bound. */
const MAX_PAGE_LINES_PER_MIN = 240;
/** The bot's own chat messages remembered, so that they are not written a second time as the page shows them. */
const SENT_KEPT = 20;
const MAX_TRANSCRIPT_CHARS = 40_000;

/** Why listening stopped: the bot stopped it, the page left the call, or one of the limits above. */
export type CallEnd = 'bot' | 'left' | 'quiet' | 'long';

interface Listening {
  bot: Bot;
  threadId: string;
  userId: string;
  timezone: string;
  /** Where the transcript is written, and that path as the bot names it in its conversation folder. */
  file: string;
  name: string;
  startedAt: number;
  lastHeard: number;
  lines: number;
  /** Recordings not turned into text, for the bot to tell the person. */
  missed: number;
  /** The recordings are written in the order they were heard. */
  chain: Promise<void>;
  /** Set once stopping began; a second stop waits for the first. */
  stopping?: Promise<CallSummary>;
  /** Someone was heard in the page; then checks in a row with nobody, which end the call. */
  voices: boolean;
  empty: number;
  /** Checks in a row that found the page not listening, as while it loads another page. */
  away: number;
  /** The recordings' length, and what the meeting page showed (see `browser/call-meeting.ts`). */
  segmentMs: number;
  people: string[];
  /** Names marked as speaking since the last recording came in. */
  spoke: Set<string>;
  /** The page shows captions, and when the last caption line was written. */
  captions: boolean;
  captionAt: number;
  chatLabel: string;
  /** Texts the bot posted in the chat, as the page shows them (flattened). */
  sent: string[];
  rate: { from: number; n: number };
}

export interface CallSummary {
  file: string;
  lines: number;
  missed: number;
  minutes: number;
  /** The transcript's lines: the last ones while listening, all that fit once it stopped. */
  text: string;
  /** While listening: the people heard in the page now, and whether its sound runs. */
  state?: CaptureState | null;
  /** Earlier lines left out of `text`; they are in the file. */
  cut: boolean;
  /** The people the meeting page lists, and whether it shows captions (whose lines carry names). */
  people: string[];
  captions: boolean;
}

/**
 * Listening to a call the bot joined in its browser: the page's audio comes in short recordings
 * (see `browser/call-capture.ts`), each goes to the speech-to-text service and its words are added
 * to a transcript in the conversation's folder. No audio is kept. When the call ends on its own the
 * bot is started again in the same conversation to write up the call from the transcript.
 */
export class CallService {
  private calls = new Map<string, Listening>();
  /** Bots whose listening is being set up, so that a second start at the same time is refused. */
  private starting = new Set<string>();
  private sweep: ReturnType<typeof setInterval> | null = null;

  constructor(
    private ctx: Ctx,
    private services: Services,
    private clock: () => Date = () => new Date(),
  ) {}

  listening(botId: string): boolean {
    const c = this.calls.get(botId);
    return !!c && !c.stopping;
  }

  /** Whether the bot listens to a call it started in this conversation. */
  listeningIn(botId: string, threadId: string): boolean {
    const c = this.calls.get(botId);
    return !!c && !c.stopping && c.threadId === threadId;
  }

  /** `segmentMs` shortens the recordings, for tests. */
  async start(o: {
    bot: Bot;
    threadId: string;
    userId: string;
    segmentMs?: number;
  }): Promise<{ file: string }> {
    if (this.calls.has(o.bot.id) || this.starting.has(o.bot.id)) throw new HttpError(409, 'call.already');
    this.starting.add(o.bot.id);
    try {
      return await this.begin(o);
    } finally {
      this.starting.delete(o.bot.id);
    }
  }

  private async begin(o: {
    bot: Bot;
    threadId: string;
    userId: string;
    segmentMs?: number;
  }): Promise<{ file: string }> {
    if (!(await this.services.transcribe.available())) throw new HttpError(409, 'call.noSpeech');
    const settings = await this.services.settings.all(o.userId);
    const now = this.clock();
    const w = wallClock(now, settings.timezone);
    const two = (n: number) => String(n).padStart(2, '0');
    const dir = workspacePaths(this.ctx.config.dataDir, o.bot.id, o.threadId, o.bot.groupId).threadDir;
    const stem = `calls/${w.year}-${two(w.month)}-${two(w.day)}-${two(w.hour)}${two(w.minute)}`;
    await mkdir(join(dir, 'calls'), { recursive: true, mode: 0o700 });
    const t = translator(settings.language ?? (await this.services.settings.locale()));
    const title = `# ${t('call.transcriptTitle', { when: `${w.year}-${two(w.month)}-${two(w.day)} ${two(w.hour)}:${two(w.minute)}` })}\n\n`;
    // Another call begun in the same minute gets a file of its own, never the earlier one's.
    let name = '';
    for (let n = 1; !name; n++) {
      const next = n === 1 ? `${stem}.md` : `${stem}-${n}.md`;
      try {
        await writeFile(join(dir, next), title, { mode: 0o600, flag: 'wx' });
        name = next;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST' || n >= 100) throw err;
      }
    }
    const file = join(dir, name);
    const call: Listening = {
      bot: o.bot,
      threadId: o.threadId,
      userId: o.userId,
      voices: false,
      empty: 0,
      away: 0,
      timezone: settings.timezone,
      file,
      name,
      startedAt: now.getTime(),
      lastHeard: now.getTime(),
      lines: 0,
      missed: 0,
      chain: Promise.resolve(),
      segmentMs: o.segmentMs ?? SEGMENT_MS,
      people: [],
      spoke: new Set(),
      captions: false,
      captionAt: 0,
      chatLabel: t('call.chatLabel'),
      sent: [],
      rate: { from: now.getTime(), n: 0 },
    };
    this.calls.set(o.bot.id, call);
    try {
      await this.ctx.browser.listen(
        o.bot.id,
        (audio) => this.heard(o.bot.id, audio),
        o.segmentMs,
        (report) => this.meeting(o.bot.id, report),
      );
    } catch (err) {
      if (this.calls.get(o.bot.id) === call) this.calls.delete(o.bot.id);
      throw err;
    }
    this.startSweep();
    return { file: name };
  }

  /**
   * What was written so far: the last lines of the transcript, for the bot to follow along. Only
   * in the conversation the call was started in: in another it is someone else's call.
   */
  async status(botId: string, threadId: string): Promise<CallSummary | null> {
    const c = this.calls.get(botId);
    if (!c || c.stopping || c.threadId !== threadId) return null;
    // What was heard before asking is in the answer.
    await c.chain;
    const state = await this.ctx.browser.listenState(botId).catch(() => null);
    return { ...(await this.summary(c, 'last')), state };
  }

  /**
   * Stops listening; once the last recording is written, says where the transcript is. The bot
   * stops only a call of the conversation it works in (`threadId`).
   */
  async stop(botId: string, why: CallEnd, threadId?: string): Promise<CallSummary | null> {
    const c = this.calls.get(botId);
    if (!c || (threadId !== undefined && c.threadId !== threadId)) return null;
    c.stopping ??= (async () => {
      // The page hands over its last recording while it stops: the call is still known until then.
      await this.ctx.browser.unlisten(botId).catch(() => {});
      this.calls.delete(botId);
      if (!this.calls.size) this.stopSweep();
      await c.chain;
      const summary = await this.summary(c, 'all');
      if (why !== 'bot') await this.wakeBot(c, why, summary).catch(() => {});
      return summary;
    })();
    return c.stopping;
  }

  async shutdown() {
    this.stopSweep();
    for (const botId of [...this.calls.keys()]) {
      this.calls.delete(botId);
      await this.ctx.browser.unlisten(botId).catch(() => {});
    }
  }

  /** Each minute or so: a page that left the call, a call gone quiet, or one past the limit ends. */
  async check(now = this.clock().getTime()) {
    for (const [botId, c] of [...this.calls]) {
      if (c.stopping) continue;
      const state = await this.ctx.browser.listenState(botId).catch(() => null);
      // A page not listening may be loading the next one, as joining a call does; it starts
      // listening again once loaded. Not listening for two checks in a row, it left. No state at
      // all means the tab or the browser is gone (see `listenState`): that ends it at once.
      c.away = state && !state.listening ? c.away + 1 : 0;
      if (state && !state.listening && c.away < 2) continue;
      if (state?.tracks) c.voices = true;
      // Nobody left in the call for two checks in a row, after someone was: the call is over.
      c.empty = c.voices && state && !state.tracks ? c.empty + 1 : 0;
      if (!state?.listening || c.empty >= 2) await this.stop(botId, 'left');
      else if (now - c.startedAt >= CALL_MAX_MS) await this.stop(botId, 'long');
      else if (now - c.lastHeard >= CALL_QUIET_MS) await this.stop(botId, 'quiet');
    }
  }

  private heard(botId: string, audio: Buffer) {
    const c = this.calls.get(botId);
    if (!c || !audio.length || audio.length > CALL_MAX_SEGMENT_BYTES) return;
    // A recording comes only with sound in it: someone is in the call.
    c.voices = true;
    const at = this.clock();
    // Who the page marked as speaking while this part was recorded; one name is taken as the speaker.
    const named = [...c.spoke];
    c.spoke.clear();
    // The meeting's own captions are on and came in during this part: they name their speakers and
    // say the same words, so the recording is not written out a second time.
    const captioned = c.captionAt > 0 && at.getTime() - c.captionAt <= c.segmentMs + 5_000;
    if (captioned) return;
    c.chain = c.chain.then(async () => {
      try {
        // No language is given: people in a call may speak another one than the person's.
        const text = (await this.services.transcribe.transcribe(audio, 'audio/webm')).replace(/\s+/g, ' ');
        if (!text.trim()) return;
        await this.write(c, at, named.length === 1 ? `${named[0]}: ${text.trim()}` : text.trim());
        c.lastHeard = Math.max(c.lastHeard, at.getTime());
      } catch {
        // Words the speech service could not give back were still someone speaking: a failing
        // service is no quiet call. Only sound that holds no words (noise) leaves the call quiet.
        c.lastHeard = Math.max(c.lastHeard, at.getTime());
        c.missed++;
      }
    });
  }

  /** One line of the transcript, stamped with the time of day. */
  private async write(c: Listening, at: Date, line: string) {
    const w = wallClock(at, c.timezone);
    const stamp = `${String(w.hour).padStart(2, '0')}:${String(w.minute).padStart(2, '0')}`;
    await appendFile(c.file, `[${stamp}] ${line}\n`);
    c.lines++;
  }

  /**
   * What the meeting page showed: who is in the call, who speaks, captions (one line per finished
   * caption, with the speaker's name) and chat messages. Everything in it was typed or said by
   * people in the call, so it is cleaned of line breaks here again and is outside text like the rest.
   */
  private meeting(botId: string, report: MeetingReport) {
    // Taken while stopping too: the page hands over the lines still settling as it stops, and the
    // call is forgotten only after that.
    const c = this.calls.get(botId);
    if (!c) return;
    const at = this.clock();
    if (report.people) c.people = report.people;
    for (const n of report.speaking ?? []) c.spoke.add(n);
    if (report.captions !== undefined) c.captions = report.captions;
    for (const l of report.lines ?? []) {
      if (at.getTime() - c.rate.from >= 60_000) c.rate = { from: at.getTime(), n: 0 };
      if (++c.rate.n > MAX_PAGE_LINES_PER_MIN) return;
      const who = cleanName(l.who);
      const text = cleanText(l.text, l.kind === 'chat' ? 1000 : 2000);
      if (!text) continue;
      if (l.kind === 'chat' && c.sent.includes(text)) continue;
      if (l.kind === 'caption') {
        c.captionAt = at.getTime();
        c.captions = true;
      }
      c.voices = true;
      c.lastHeard = Math.max(c.lastHeard, at.getTime());
      const line =
        l.kind === 'chat' ? `${who || '?'} [${c.chatLabel}]: ${text}` : who ? `${who}: ${text}` : text;
      c.chain = c.chain.then(() => this.write(c, at, line)).catch(() => {});
    }
  }

  /**
   * Posts a message in the chat of the meeting being listened to, in the conversation the call was
   * started in. Null when no call is listened to there; otherwise whether the page took it.
   */
  async chatSend(botId: string, threadId: string, text: string): Promise<boolean | null> {
    const c = this.calls.get(botId);
    if (!c || c.stopping || c.threadId !== threadId) return null;
    const flat = cleanText(text, 1000);
    if (!flat) return false;
    // Remembered first: the page may show the message before the browser answers.
    c.sent = [...c.sent, flat].slice(-SENT_KEPT);
    const result = await this.ctx.browser.callChatSend(botId, flat);
    if (result !== 'sent') {
      const i = c.sent.lastIndexOf(flat);
      if (i >= 0) c.sent.splice(i, 1);
      return false;
    }
    const at = this.clock();
    c.chain = c.chain
      .then(() => this.write(c, at, `${c.bot.name} [${c.chatLabel}]: ${flat}`))
      .catch(() => {});
    return true;
  }

  private async summary(c: Listening, part: 'last' | 'all'): Promise<CallSummary> {
    const raw = await readFile(c.file, 'utf8').catch(() => '');
    const lines = raw.split('\n').filter((l) => l.startsWith('['));
    let kept = part === 'last' ? lines.slice(-STATUS_LINES) : lines;
    while (kept.length > 1 && kept.join('\n').length > MAX_TRANSCRIPT_CHARS) kept = kept.slice(1);
    return {
      file: c.name,
      lines: c.lines,
      missed: c.missed,
      minutes: Math.round((this.clock().getTime() - c.startedAt) / 60_000),
      text: kept.join('\n'),
      cut: kept.length < lines.length,
      people: c.people,
      captions: c.captions,
    };
  }

  /** The call ended without the bot: it is started again to write up the call for the person. */
  private async wakeBot(c: Listening, why: Exclude<CallEnd, 'bot'>, s: CallSummary) {
    const settings = await this.services.settings.all(c.userId);
    const t = translator(settings.language ?? (await this.services.settings.locale()));
    await this.services.turns.enqueue({
      threadId: c.threadId,
      botId: c.bot.id,
      source: 'followup',
      prompt: t('call.endedPrompt', {
        file: s.file,
        lines: s.lines,
        minutes: s.minutes,
        why: t(`call.end.${why}`),
      }),
      // The transcript is what other people in the call said.
      outside: 'web',
      userId: c.userId,
    });
  }

  private startSweep() {
    if (this.sweep) return;
    this.sweep = setInterval(() => void this.check(), SWEEP_MS);
    this.sweep.unref();
  }

  private stopSweep() {
    if (this.sweep) clearInterval(this.sweep);
    this.sweep = null;
  }
}
