import { INTL_LOCALE, type Locale, type Message } from '@leafbot/shared';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { CutIn, DUCK_VOLUME, judgeHeard, learnOwnLevel, type Frame } from '@/lib/bargeIn';
import { dictationError, type DictationError } from '@/lib/dictation';
import { openMicMonitor, type MicMonitor } from '@/lib/micMonitor';
import { duckSpeech, speakAndWait, stopSpeech } from '@/lib/speech';

/**
 * Talking with a bot like on a call: the app listens, sends what was said once the person stops,
 * reads the bot's answer aloud and listens again. Talking over the answer stops it, once what is
 * heard is shown to be someone speaking words the answer did not just say (see `CutIn`).
 *
 * - `listening`: waiting for the person to speak
 * - `hearing`: they are speaking
 * - `sending`: what they said is being written out and sent
 * - `waiting`: the bot is working on its answer
 * - `speaking`: the answer is read aloud
 */
export type CallState = 'off' | 'listening' | 'hearing' | 'sending' | 'waiting' | 'speaking';

export { loudness } from '@/lib/bargeIn';

export interface DetectorOptions {
  /** Quiet this long after speech ends what was said. */
  silenceMs: number;
  /** Speech shorter than this (a cough, a door) is not taken as something said. */
  minSpeechMs: number;
}

export const DEFAULT_DETECTOR: DetectorOptions = { silenceMs: 900, minSpeechMs: 250 };

/**
 * Tells from the microphone's frames when someone starts speaking and when they have finished:
 * `start` once speech has lasted `minSpeechMs`, `end` once it is followed by `silenceMs` without.
 * What is speech is the frame's own say (`speech`), so a loud fan is not; the level is only kept to
 * learn how loud the person speaks.
 */
export class TurnDetector {
  private speechSince: number | null = null;
  private quietSince: number | null = null;
  private speaking = false;
  private levelSum = 0;
  private levelCount = 0;
  /** The average level of the speech in the turn that ended last. */
  lastLevel = 0;

  constructor(private o: DetectorOptions = DEFAULT_DETECTOR) {}

  feed(frame: Frame, now: number): 'start' | 'end' | null {
    if (!this.speaking) {
      if (!frame.speech) {
        this.speechSince = null;
        this.levelSum = 0;
        this.levelCount = 0;
        return null;
      }
      this.speechSince ??= now;
      this.take(frame);
      if (now - this.speechSince < this.o.minSpeechMs) return null;
      this.speaking = true;
      this.quietSince = null;
      return 'start';
    }
    if (frame.speech) {
      this.quietSince = null;
      this.take(frame);
      return null;
    }
    this.quietSince ??= now;
    if (now - this.quietSince < this.o.silenceMs) return null;
    this.lastLevel = this.levelCount ? this.levelSum / this.levelCount : 0;
    this.reset();
    return 'end';
  }

  /** The person is known to be speaking already (they cut in on the answer): only their end is awaited. */
  begin() {
    this.reset();
    this.speaking = true;
  }

  reset() {
    this.speechSince = null;
    this.quietSince = null;
    this.speaking = false;
    this.levelSum = 0;
    this.levelCount = 0;
  }

  private take(frame: Frame) {
    this.levelSum += frame.level;
    this.levelCount++;
  }
}

/** The bot's answers and errors in a conversation, by id: what was there before a message was sent. */
export const answerIds = (messages: readonly Message[]) =>
  new Set(messages.filter((m) => m.role === 'assistant' || m.role === 'error').map((m) => m.id));

/**
 * The bot's answer to what was sent: its newest answer or error that was not there before
 * (`before`), once its turn has ended. Null while it still works or has not answered. Ids, not
 * times, since this device's clock and the server's may differ.
 */
export function answerAfter(
  messages: readonly Message[],
  before: ReadonlySet<string>,
  busy: boolean,
): Message | null {
  if (busy) return null;
  const fresh = messages.filter((m) => (m.role === 'assistant' || m.role === 'error') && !before.has(m.id));
  return fresh.at(-1) ?? null;
}

/** How often the microphone is looked at. */
const FRAME_MS = 50;
/** A recording with nothing said is started again after this long, so it does not grow. */
const IDLE_RESTART_MS = 20_000;

function recordingType(): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined;
  return ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'].find((t) =>
    MediaRecorder.isTypeSupported(t),
  );
}

interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult:
    | ((e: {
        resultIndex: number;
        results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }>;
      }) => void)
    | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort?(): void;
}

function browserRecognition(): (new () => Recognition) | null {
  const w = window as unknown as {
    SpeechRecognition?: new () => Recognition;
    webkitSpeechRecognition?: new () => Recognition;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

/**
 * A voice call with the bot of one conversation. With the server's speech-to-text service, the
 * app records and finds the pauses itself; without one, a browser with its own speech recognition
 * (Chrome, Safari) does both. Elsewhere `supported` is false.
 */
export function useVoiceCall(opts: {
  locale: Locale;
  /** Whether the bot is working on something in this conversation. */
  busy: boolean;
  /** The conversation's messages, newest last. */
  messages: readonly Message[];
  /** Sends what was said as the person's message. */
  send(text: string): void;
  /** Whether the server reads aloud with a voice of its own. */
  serverVoice: boolean;
  onError(error: DictationError): void;
}) {
  const { data } = useQuery({ queryKey: ['transcribe'], queryFn: api.transcribeStatus, staleTime: 60_000 });
  const server = !!data?.available && typeof MediaRecorder !== 'undefined' && !!navigator.mediaDevices;
  const Browser = typeof window === 'undefined' ? null : browserRecognition();
  const supported = server || !!Browser;
  const [state, setState] = useState<CallState>('off');
  const [level, setLevel] = useState(0);
  const latest = useRef(opts);
  useEffect(() => {
    latest.current = opts;
  });
  const stateRef = useRef<CallState>('off');
  const set = (s: CallState) => {
    stateRef.current = s;
    setState(s);
  };
  // What the running call holds, released on hang-up.
  const call = useRef<{ stop(): void; listen(): void; pause(): void } | null>(null);
  const before = useRef<ReadonlySet<string>>(new Set());
  // The answer being read aloud, to tell its echo from the person's words; and how loud this
  // person speaks, learned from the turns they sent.
  const reading = useRef('');
  const ownLevel = useRef<number | null>(null);
  // Which call is running: work that comes back after its call ended (a microphone granted late,
  // speech written out after hang-up) sees a different number and is dropped.
  const callNo = useRef(0);

  // Answers and errors the call has dealt with or that were there before it: never read as news.
  const heard = useRef<Set<string>>(new Set());
  const markHeard = () => answerIds(latest.current.messages).forEach((id) => heard.current.add(id));

  /** Reads an answer aloud, then the call listens again. */
  const speak = (answer: Message) => {
    set('speaking');
    reading.current = answer.text;
    call.current?.pause();
    void speakAndWait(
      answer.id,
      answer.text,
      latest.current.locale,
      latest.current.serverVoice,
      answer.author.startsWith('bot:') ? answer.author.slice(4) : undefined,
    ).then(() => {
      if (stateRef.current === 'speaking') call.current?.listen();
    });
  };

  // The answer to what was sent: read aloud, then the call listens again.
  useEffect(() => {
    if (state !== 'waiting') return;
    const answer = answerAfter(opts.messages, before.current, opts.busy);
    if (!answer) return;
    markHeard();
    if (answer.role === 'error' || !answer.text.trim()) {
      call.current?.listen();
      return;
    }
    speak(answer);
    // `speak` only reads refs and sets the state; it is not a reason to run again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, opts.messages, opts.busy]);

  // A reply from a turn the bot started itself (a routine, a teammate's result, a follow-up) that
  // finishes while the call is listening is read too, or the person would never know it came.
  useEffect(() => {
    if (state !== 'listening' || opts.busy) return;
    const fresh = opts.messages.filter((m) => !heard.current.has(m.id));
    const reply = fresh.filter((m) => m.role === 'assistant' && m.text.trim()).at(-1);
    if (fresh.length) markHeard();
    if (reply) speak(reply);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, opts.messages, opts.busy]);

  const said = (no: number, text: string) => {
    if (no !== callNo.current) return;
    const clean = text.trim();
    if (!clean) return call.current?.listen();
    before.current = answerIds(latest.current.messages);
    markHeard();
    set('waiting');
    latest.current.send(clean);
  };

  const startServer = async (no: number) => {
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch (e) {
      if (no !== callNo.current) return;
      set('off');
      latest.current.onError(dictationError((e as Error).name, (e as Error).message));
      return;
    }
    // Hung up, or left the conversation, while the microphone was being granted.
    if (no !== callNo.current) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    const monitor = openMicMonitor(stream);
    const detector = new TurnDetector();
    const type = recordingType();
    let recorder: { r: MediaRecorder; chunks: Blob[] } | null = null;
    let since = Date.now();

    const record = () => {
      since = Date.now();
      const r = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
      // Each recording keeps its own pieces: a stopped one still hands over its last piece after
      // the next has started.
      const chunks: Blob[] = [];
      r.ondataavailable = (e) => {
        if (e.data.size) chunks.push(e.data);
      };
      r.start();
      recorder = { r, chunks };
    };
    /** Ends the recording; `keep` sends what it holds to be written out. */
    const finish = (keep: boolean) => {
      const held = recorder;
      recorder = null;
      if (!held || held.r.state === 'inactive') return;
      const { r, chunks } = held;
      r.onstop = keep
        ? () => {
            if (no !== callNo.current) return;
            const blob = new Blob(chunks, { type: r.mimeType || type || 'audio/webm' });
            set('sending');
            api.transcribe(blob, latest.current.locale).then(
              ({ text }) => said(no, text),
              (e: Error) => {
                if (no !== callNo.current) return;
                latest.current.onError({ message: e.message });
                call.current?.listen();
              },
            );
          }
        : null;
      r.stop();
    };
    /** What the running recording holds so far, without ending it: the start of a webm file is one itself. */
    const snapshot = (): Promise<Blob | null> => {
      const held = recorder;
      if (!held || held.r.state !== 'recording') return Promise.resolve(null);
      return new Promise((resolve) => {
        held.r.addEventListener(
          'dataavailable',
          () => resolve(new Blob(held.chunks, { type: held.r.mimeType || type || 'audio/webm' })),
          { once: true },
        );
        // A recording stopped or broken meanwhile gives no more data: the check then has nothing.
        held.r.addEventListener('stop', () => resolve(null), { once: true });
        held.r.addEventListener('error', () => resolve(null), { once: true });
        try {
          held.r.requestData();
        } catch {
          resolve(null);
        }
      });
    };

    // Talking over the answer: the first words are recorded from the moment they may be a cut-in;
    // once it is a candidate the answer is turned down and the recording's start is written out. If
    // those words are not the answer's own, the answer stops and the recording goes on as the
    // person's next message.
    const cutIn = new CutIn(
      {
        begin: () => {
          if (!recorder) record();
        },
        discard: () => finish(false),
        duck: () => void duckSpeech(DUCK_VOLUME),
        restore: () => void duckSpeech(1),
        check: async () => {
          const blob = await snapshot();
          // Nothing to check the words by: the person spoke, so they are let in.
          if (!blob) return true;
          const { text } = await api.transcribe(blob, latest.current.locale);
          return judgeHeard(text, reading.current).novel;
        },
        stop: () => {
          stopSpeech();
          if (!recorder) record();
          detector.begin();
          set('hearing');
        },
      },
      () => ownLevel.current,
    );

    const timer = setInterval(() => {
      const now = Date.now();
      const frame = monitor.read(now);
      setLevel(frame.level);
      const s = stateRef.current;
      if (s === 'speaking') {
        cutIn.feed(frame, monitor.output(), now);
        return;
      }
      if (s !== 'listening' && s !== 'hearing') return;
      const event = detector.feed(frame, now);
      if (event === 'start') set('hearing');
      else if (event === 'end') {
        ownLevel.current = learnOwnLevel(ownLevel.current, detector.lastLevel);
        finish(true);
      } else if (s === 'listening' && now - since > IDLE_RESTART_MS) {
        finish(false);
        record();
      }
    }, FRAME_MS);

    call.current = {
      listen() {
        detector.reset();
        cutIn.reset();
        if (!recorder) record();
        set('listening');
      },
      // The microphone stays on while the answer is read, to hear the person talk over it; only the
      // recording stops, so the answer's own voice is not sent back as something said.
      pause() {
        cutIn.reset();
        finish(false);
      },
      stop() {
        clearInterval(timer);
        cutIn.reset();
        finish(false);
        stopSpeech();
        stream.getTracks().forEach((t) => t.stop());
        monitor.close();
      },
    };
    call.current.listen();
  };

  const startBrowser = (no: number) => {
    const r = new Browser!();
    r.lang = INTL_LOCALE[latest.current.locale];
    r.continuous = true;
    r.interimResults = false;
    let on = true;
    // While the answer is read, recognition is stopped: it would hear the bot's own voice and send
    // it back. Stopping drops what it had not finished, the answer's last words included.
    let paused = false;
    let running = false;
    const halt = () => (r.abort ? r.abort() : r.stop());
    const begin = () => {
      if (!on || paused || running) return;
      try {
        r.start();
        running = true;
      } catch {
        // Already started: its end starts it again.
      }
    };
    r.onresult = (e) => {
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const result = e.results[i]!;
        if (!result.isFinal) continue;
        const s = stateRef.current;
        if (!paused && (s === 'listening' || s === 'hearing')) said(no, result[0]!.transcript);
      }
    };
    r.onerror = (e) => {
      if (no !== callNo.current) return;
      if (e.error !== 'no-speech' && e.error !== 'aborted') {
        latest.current.onError(dictationError(e.error, e.error));
        call.current?.stop();
        call.current = null;
        set('off');
      }
    };
    // The browser stops listening by itself after a while; the call goes on.
    r.onend = () => {
      running = false;
      begin();
    };
    begin();

    // Talking over the answer is heard through a microphone of our own, opened only while the
    // answer is read, when the recognition is stopped anyway: a browser may not take two users of
    // the microphone at once, and the call must not break for it. Without one (not granted, not
    // there) the answer just plays out, as before. Nothing is written out here to compare, so
    // speech clearly above the answer's echo is enough, and what is said after that is
    // recognised as the next message.
    const cutIn = new CutIn(
      {
        begin() {},
        discard() {},
        duck() {},
        restore() {},
        stop: () => {
          stopSpeech();
          call.current?.listen();
        },
      },
      () => ownLevel.current,
    );
    let monitor: MicMonitor | null = null;
    let mic: MediaStream | null = null;
    let timer: ReturnType<typeof setInterval> | undefined;
    // Which opening of the microphone is wanted: one granted after it was released is dropped.
    let opening = 0;
    const tick = () => {
      const now = Date.now();
      const frame = monitor!.read(now);
      setLevel(frame.level);
      // Until it is known what tells speech (the model loading), no loudness alone cuts in.
      if (stateRef.current === 'speaking' && monitor!.settled) cutIn.feed(frame, monitor!.output(), now);
    };
    const release = () => {
      opening++;
      clearInterval(timer);
      timer = undefined;
      mic?.getTracks().forEach((t) => t.stop());
      monitor?.close();
      mic = null;
      monitor = null;
    };
    const overhear = () => {
      const mine = ++opening;
      void navigator.mediaDevices
        ?.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
        .then(
          (stream) => {
            if (mine !== opening || no !== callNo.current || !on) {
              return stream.getTracks().forEach((t) => t.stop());
            }
            mic = stream;
            monitor = openMicMonitor(stream);
            timer = setInterval(tick, FRAME_MS);
          },
          () => {},
        );
    };

    call.current = {
      listen() {
        // Released before the recognition starts, so the two never hold the microphone together.
        release();
        paused = false;
        cutIn.reset();
        set('listening');
        begin();
      },
      pause() {
        paused = true;
        cutIn.reset();
        halt();
        overhear();
      },
      stop() {
        on = false;
        release();
        cutIn.reset();
        halt();
        stopSpeech();
      },
    };
    call.current.listen();
  };

  const hangUp = () => {
    callNo.current++;
    call.current?.stop();
    call.current = null;
    setLevel(0);
    set('off');
  };
  // Leaving the conversation ends the call.
  useEffect(
    () => () => {
      callNo.current++;
      call.current?.stop();
    },
    [],
  );

  const start = () => {
    if (stateRef.current !== 'off') return;
    const no = ++callNo.current;
    heard.current = new Set(answerIds(latest.current.messages));
    ownLevel.current = null;
    set('listening');
    if (server) void startServer(no);
    else if (Browser) startBrowser(no);
  };

  return { supported, state, level, start, hangUp };
}
