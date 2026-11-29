import type { Message } from '@leafbot/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './api';
import { openMicMonitor } from './micMonitor';
import { duckSpeech, speakAndWait, stopSpeech } from './speech';
import { answerAfter, answerIds, loudness, TurnDetector, useVoiceCall } from './voiceCall';

vi.mock('./speech', () => ({ speakAndWait: vi.fn(), stopSpeech: vi.fn(), duckSpeech: vi.fn() }));
vi.mock('./micMonitor', () => ({ openMicMonitor: vi.fn() }));
vi.mock('./api', () => ({ api: { transcribeStatus: vi.fn(), transcribe: vi.fn() } }));

const msg = (id: string, role: Message['role'], text = 'x'): Message => ({
  id,
  threadId: 't',
  role,
  author: role === 'user' ? 'user' : 'bot:b',
  text,
  props: {},
  clientId: null,
  turnId: null,
  createdAt: new Date().toISOString(),
});

describe('sesli görüşme', () => {
  it('sesin yüksekliğini ölçer', () => {
    expect(loudness(new Float32Array([0, 0, 0]))).toBe(0);
    expect(loudness(new Float32Array([0.5, -0.5]))).toBeCloseTo(0.5);
    expect(loudness(new Float32Array([]))).toBe(0);
  });

  it('konuşmanın başını kısa bir sesten sonra, sonunu sessizlikten sonra bulur', () => {
    const d = new TurnDetector({ silenceMs: 500, minSpeechMs: 200 });
    const talk = { level: 0.5, speech: true };
    const quiet = { level: 0, speech: false };
    // A short knock is not speech.
    expect(d.feed(talk, 0)).toBeNull();
    expect(d.feed(quiet, 100)).toBeNull();
    expect(d.feed(talk, 1000)).toBeNull();
    expect(d.feed(talk, 1150)).toBeNull();
    expect(d.feed(talk, 1200)).toBe('start');
    // A breath between words does not end it.
    expect(d.feed(quiet, 1300)).toBeNull();
    expect(d.feed(talk, 1600)).toBeNull();
    expect(d.feed(quiet, 1700)).toBeNull();
    expect(d.feed(quiet, 2100)).toBeNull();
    expect(d.feed(quiet, 2200)).toBe('end');
    // And starts over.
    expect(d.feed(quiet, 2300)).toBeNull();
    expect(d.feed(talk, 2400)).toBeNull();
    expect(d.feed(talk, 2600)).toBe('start');
  });

  it('yüksek ama konuşma olmayan ses (vantilatör, klavye) konuşmanın başı sayılmaz', () => {
    const d = new TurnDetector({ silenceMs: 500, minSpeechMs: 200 });
    for (let t = 0; t < 5000; t += 50) expect(d.feed({ level: 0.9, speech: false }, t)).toBeNull();
  });

  it('konuşmanın ortalama seviyesini kişinin sesini öğrenmek için tutar; konuşma dışı kareleri saymaz', () => {
    const d = new TurnDetector({ silenceMs: 100, minSpeechMs: 100 });
    d.feed({ level: 0.1, speech: true }, 0);
    d.feed({ level: 0.3, speech: true }, 100);
    d.feed({ level: 0.9, speech: false }, 150);
    d.feed({ level: 0, speech: false }, 250);
    expect(d.lastLevel).toBeCloseTo(0.2);
  });

  it('araya girmiş birinin konuşmasında yalnızca sonunu bekler', () => {
    const d = new TurnDetector({ silenceMs: 500, minSpeechMs: 200 });
    d.begin();
    expect(d.feed({ level: 0, speech: false }, 0)).toBeNull();
    expect(d.feed({ level: 0, speech: false }, 500)).toBe('end');
  });

  it('cevabı gönderilenden sonra gelen ve tur bitince alınan son mesaj sayar', () => {
    const before = answerIds([msg('a1', 'assistant'), msg('u1', 'user')]);
    const now = [
      msg('a1', 'assistant'),
      msg('u1', 'user'),
      msg('u2', 'user'),
      msg('a2', 'assistant', 'Merhaba'),
    ];
    expect(answerAfter(now, before, true)).toBeNull();
    expect(answerAfter(now, before, false)?.id).toBe('a2');
    expect(answerAfter([msg('a1', 'assistant')], before, false)).toBeNull();
    expect(answerAfter([...now, msg('e1', 'error')], before, false)?.id).toBe('e1');
  });
});

/** A browser's speech recognition the test drives: what it hears, and whether it listens. */
class FakeRecognition {
  static last: FakeRecognition | null = null;
  lang = '';
  continuous = false;
  interimResults = false;
  listening = false;
  onresult: ((e: unknown) => void) | null = null;
  onerror: ((e: { error: string }) => void) | null = null;
  onend: (() => void) | null = null;
  constructor() {
    FakeRecognition.last = this;
  }
  start() {
    if (this.listening) throw new Error('already started');
    this.listening = true;
  }
  stop() {
    this.abort();
  }
  abort() {
    if (!this.listening) return;
    this.listening = false;
    this.onend?.();
  }
  hear(text: string) {
    const result = Object.assign([{ transcript: text }], { isFinal: true });
    this.onresult?.({ resultIndex: 0, results: [result] });
  }
}

function setup(transcribe: boolean) {
  vi.mocked(api.transcribeStatus).mockResolvedValue({ available: transcribe } as never);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  const send = vi.fn();
  const onError = vi.fn();
  const hook = renderHook(
    (p: { messages: Message[]; busy: boolean }) =>
      useVoiceCall({ locale: 'tr', serverVoice: false, send, onError, ...p }),
    { wrapper, initialProps: { messages: [msg('a0', 'assistant')], busy: false } },
  );
  return { hook, send, onError };
}

describe('sesli görüşme kancası', () => {
  beforeEach(() => {
    (window as unknown as { SpeechRecognition: unknown }).SpeechRecognition = FakeRecognition;
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    delete (window as unknown as { SpeechRecognition?: unknown }).SpeechRecognition;
    FakeRecognition.last = null;
    vi.mocked(speakAndWait).mockReset();
    vi.mocked(stopSpeech).mockReset();
    vi.mocked(duckSpeech).mockReset();
    vi.mocked(openMicMonitor).mockReset();
  });

  it('söyleneni gönderir, cevabı okurken dinlemeyi keser, sonra yeniden dinler', async () => {
    const { hook, send } = setup(false);
    let read!: () => void;
    vi.mocked(speakAndWait).mockReturnValue(new Promise<void>((r) => (read = r)));
    await waitFor(() => expect(hook.result.current.supported).toBe(true));
    act(() => hook.result.current.start());
    const rec = FakeRecognition.last!;
    expect(hook.result.current.state).toBe('listening');
    expect(rec.listening).toBe(true);

    act(() => rec.hear('Yarın hava nasıl?'));
    expect(send).toHaveBeenCalledWith('Yarın hava nasıl?');
    expect(hook.result.current.state).toBe('waiting');

    // The bot is still working: nothing is read yet.
    hook.rerender({ messages: [msg('a0', 'assistant'), msg('u1', 'user')], busy: true });
    expect(hook.result.current.state).toBe('waiting');

    hook.rerender({
      messages: [msg('a0', 'assistant'), msg('u1', 'user'), msg('a1', 'assistant', 'Güneşli.')],
      busy: false,
    });
    expect(hook.result.current.state).toBe('speaking');
    expect(vi.mocked(speakAndWait).mock.calls[0]?.slice(0, 2)).toEqual(['a1', 'Güneşli.']);
    // While the answer is read the bot's own voice is not heard as the person's.
    expect(rec.listening).toBe(false);
    act(() => rec.hear('Güneşli.'));
    expect(send).toHaveBeenCalledTimes(1);

    await act(async () => read());
    expect(hook.result.current.state).toBe('listening');
    expect(rec.listening).toBe(true);
  });

  it('dinlerken botun kendiliğinden başlattığı cevabı okur; öncekileri ve hataları okumaz', async () => {
    const { hook, send } = setup(false);
    let read!: () => void;
    vi.mocked(speakAndWait).mockReturnValue(new Promise<void>((r) => (read = r)));
    await waitFor(() => expect(hook.result.current.supported).toBe(true));
    act(() => hook.result.current.start());
    expect(speakAndWait).not.toHaveBeenCalled();

    // An error and a reply still being worked on are not read.
    hook.rerender({ messages: [msg('a0', 'assistant'), msg('e1', 'error')], busy: false });
    hook.rerender({ messages: [msg('a0', 'assistant'), msg('e1', 'error')], busy: true });
    expect(speakAndWait).not.toHaveBeenCalled();

    // A routine's reply arrives with nobody having spoken.
    hook.rerender({
      messages: [msg('a0', 'assistant'), msg('e1', 'error'), msg('a2', 'assistant', 'Sabah özeti hazır.')],
      busy: false,
    });
    expect(hook.result.current.state).toBe('speaking');
    expect(vi.mocked(speakAndWait).mock.calls[0]?.slice(0, 2)).toEqual(['a2', 'Sabah özeti hazır.']);
    expect(FakeRecognition.last!.listening).toBe(false);
    expect(send).not.toHaveBeenCalled();

    await act(async () => read());
    expect(hook.result.current.state).toBe('listening');
    // Once read, it is not read again.
    expect(speakAndWait).toHaveBeenCalledTimes(1);
  });

  it('kapatınca dinlemeyi bırakır; sonradan gelen söz gönderilmez', async () => {
    const { hook, send } = setup(false);
    await waitFor(() => expect(hook.result.current.supported).toBe(true));
    act(() => hook.result.current.start());
    const rec = FakeRecognition.last!;
    act(() => hook.result.current.hangUp());
    expect(hook.result.current.state).toBe('off');
    expect(rec.listening).toBe(false);
    act(() => rec.hear('geç kalan söz'));
    expect(send).not.toHaveBeenCalled();
  });

  it('mikrofon izni kapattıktan sonra gelirse mikrofonu hemen bırakır', async () => {
    const stopTrack = vi.fn();
    let grant!: (s: MediaStream) => void;
    vi.stubGlobal('MediaRecorder', Object.assign(vi.fn(), { isTypeSupported: () => true }));
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: () => new Promise<MediaStream>((r) => (grant = r)) },
    });
    // Only the server's speech-to-text: the browser's own recognition is not there.
    delete (window as unknown as { SpeechRecognition?: unknown }).SpeechRecognition;
    const { hook } = setup(true);
    await waitFor(() => expect(hook.result.current.supported).toBe(true));
    act(() => hook.result.current.start());
    act(() => hook.result.current.hangUp());
    await act(async () => grant({ getTracks: () => [{ stop: stopTrack }] } as unknown as MediaStream));
    expect(stopTrack).toHaveBeenCalled();
    expect(openMicMonitor).not.toHaveBeenCalled();
    expect(hook.result.current.state).toBe('off');
    Reflect.deleteProperty(navigator, 'mediaDevices');
  });
});

/** A recorder the test drives: what is recorded, and when it was asked for its pieces. */
class FakeRecorder extends EventTarget {
  static all: FakeRecorder[] = [];
  static isTypeSupported = () => true;
  state: 'inactive' | 'recording' = 'inactive';
  mimeType = 'audio/webm';
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  constructor() {
    super();
    FakeRecorder.all.push(this);
  }
  start() {
    this.state = 'recording';
  }
  requestData() {
    this.ondataavailable?.({ data: new Blob(['audio']) });
    this.dispatchEvent(new Event('dataavailable'));
  }
  stop() {
    this.state = 'inactive';
    this.requestData();
    this.onstop?.();
  }
}

/** What the pretend microphone shows the call, and the monitor handed to it. */
const mic = {
  frame: { level: 0, speech: false },
  output: null as number | null,
  settled: true,
  close: vi.fn(),
};
const TALK = { level: 0.3, speech: true };
const QUIET = { level: 0, speech: false };
const FAN = { level: 0.6, speech: false };

describe('okurken araya girme (kanca)', () => {
  const stopTrack = vi.fn();

  beforeEach(() => {
    mic.frame = QUIET;
    mic.output = null;
    mic.settled = true;
    mic.close.mockClear();
    stopTrack.mockClear();
    FakeRecorder.all = [];
    vi.mocked(openMicMonitor).mockReturnValue({
      read: () => mic.frame,
      output: () => mic.output,
      modelled: true,
      get settled() {
        return mic.settled;
      },
      close: mic.close,
    });
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: () =>
          Promise.resolve({ getTracks: () => [{ stop: stopTrack }] } as unknown as MediaStream),
      },
    });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    Reflect.deleteProperty(navigator, 'mediaDevices');
    delete (window as unknown as { SpeechRecognition?: unknown }).SpeechRecognition;
    FakeRecognition.last = null;
    vi.mocked(speakAndWait).mockReset();
    vi.mocked(stopSpeech).mockReset();
    vi.mocked(duckSpeech).mockReset();
    vi.mocked(openMicMonitor).mockReset();
    vi.mocked(api.transcribe).mockReset();
  });

  /** Lets the microphone show `frame` for `ms`, one look every 50 ms. */
  const show = (frame: { level: number; speech: boolean }, ms: number) => {
    mic.frame = frame;
    act(() => {
      vi.advanceTimersByTime(ms);
    });
  };
  const settle = () =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });

  /** A call that has started and is reading a reply the bot began by itself. */
  async function reading(transcribe: boolean) {
    vi.stubGlobal('MediaRecorder', FakeRecorder);
    if (!transcribe) {
      (window as unknown as { SpeechRecognition: unknown }).SpeechRecognition = FakeRecognition;
    }
    const { hook, send } = setup(transcribe);
    await waitFor(() => expect(hook.result.current.supported).toBe(true));
    vi.useFakeTimers();
    let finish!: () => void;
    vi.mocked(speakAndWait).mockReturnValue(new Promise<void>((r) => (finish = r)));
    act(() => hook.result.current.start());
    await settle();
    // With the server's speech-to-text the microphone is held for the whole call; with the
    // browser's recognition only while an answer is read.
    expect(openMicMonitor).toHaveBeenCalledTimes(transcribe ? 1 : 0);
    hook.rerender({
      messages: [msg('a0', 'assistant'), msg('a2', 'assistant', 'Sabah özeti hazır. Üç toplantınız var.')],
      busy: false,
    });
    expect(hook.result.current.state).toBe('speaking');
    await settle();
    expect(openMicMonitor).toHaveBeenCalledTimes(1);
    return { hook, send, finish };
  }

  it('ses sunucusunda: yüksek ama konuşma olmayan ses (vantilatör) okumayı ne durdurur ne kısar', async () => {
    const { hook } = await reading(true);
    show(FAN, 5000);
    expect(duckSpeech).not.toHaveBeenCalled();
    expect(stopSpeech).not.toHaveBeenCalled();
    expect(FakeRecorder.all.filter((r) => r.state === 'recording')).toHaveLength(0);
    expect(hook.result.current.state).toBe('speaking');
  });

  it('dinlerken de konuşma yoksa yüksek ses dinlemeyi "duyuyor" yapmaz', async () => {
    vi.stubGlobal('MediaRecorder', FakeRecorder);
    const { hook } = setup(true);
    await waitFor(() => expect(hook.result.current.supported).toBe(true));
    vi.useFakeTimers();
    act(() => hook.result.current.start());
    await settle();
    show(FAN, 3000);
    expect(hook.result.current.state).toBe('listening');
    show(TALK, 300);
    expect(hook.result.current.state).toBe('hearing');
  });

  it('kısa bir konuşma sesini kısar; duyulanlar botun kendi sözüyse sesi geri açar ve okumayı sürdürür', async () => {
    const { hook, send } = await reading(true);
    vi.mocked(api.transcribe).mockResolvedValue({ text: 'Sabah özeti hazır, üç toplantınız var' });
    show(TALK, 250);
    expect(duckSpeech).not.toHaveBeenCalled();
    show(TALK, 100);
    expect(duckSpeech).toHaveBeenLastCalledWith(0.25);
    // Only checked once a second or so of it is in; the reading is not stopped meanwhile.
    expect(api.transcribe).not.toHaveBeenCalled();
    show(TALK, 900);
    await settle();
    expect(api.transcribe).toHaveBeenCalledTimes(1);
    expect(duckSpeech).toHaveBeenLastCalledWith(1);
    expect(stopSpeech).not.toHaveBeenCalled();
    expect(hook.result.current.state).toBe('speaking');
    expect(FakeRecorder.all.filter((r) => r.state === 'recording')).toHaveLength(0);
    expect(send).not.toHaveBeenCalled();
  });

  it('duyulanda botun söylemediği sözcükler varsa okumayı durdurur, kaydı kişinin sonraki mesajı olarak sürdürür', async () => {
    const { hook, send } = await reading(true);
    vi.mocked(api.transcribe).mockResolvedValue({ text: 'Dur, bir dakika' });
    show(TALK, 1250);
    await settle();
    expect(duckSpeech).toHaveBeenCalledWith(0.25);
    expect(stopSpeech).toHaveBeenCalledTimes(1);
    expect(hook.result.current.state).toBe('hearing');
    // The same recording goes on, from the first words.
    const recording = FakeRecorder.all.filter((r) => r.state === 'recording');
    expect(recording).toHaveLength(1);
    expect(api.transcribe).toHaveBeenCalledTimes(1);

    vi.mocked(api.transcribe).mockResolvedValue({ text: 'Dur, bir dakika, toplantıları yarına al' });
    show(TALK, 500);
    show(QUIET, 1000);
    await settle();
    expect(recording[0]!.state).toBe('inactive');
    expect(api.transcribe).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenCalledWith('Dur, bir dakika, toplantıları yarına al');
    expect(hook.result.current.state).toBe('waiting');
  });

  it('hiçbir şey ya da dolgu sesi duyulduysa eko sayar', async () => {
    const { hook } = await reading(true);
    vi.mocked(api.transcribe).mockResolvedValue({ text: 'hımm' });
    show(TALK, 1250);
    await settle();
    expect(stopSpeech).not.toHaveBeenCalled();
    expect(duckSpeech).toHaveBeenLastCalledWith(1);
    expect(hook.result.current.state).toBe('speaking');
  });

  it('okuma bitince bekleyen denetimin sonucu okumayı yeniden kesmez', async () => {
    const { hook } = await reading(true);
    let answer!: (r: { text: string }) => void;
    vi.mocked(api.transcribe).mockReturnValue(new Promise((r) => (answer = r)));
    show(TALK, 1250);
    await settle();
    act(() => hook.result.current.hangUp());
    answer({ text: 'Dur bir dakika' });
    await settle();
    expect(hook.result.current.state).toBe('off');
    expect(mic.close).toHaveBeenCalled();
  });

  it('tarayıcı tanımasında: konuşma ve seviye yeterse, sözcük denetimi olmadan durdurur ve dinlemeye döner', async () => {
    const { hook, send } = await reading(false);
    const rec = FakeRecognition.last!;
    expect(rec.listening).toBe(false);
    // A fan, then a cough, do not stop it.
    show(FAN, 3000);
    show(TALK, 100);
    show(QUIET, 500);
    expect(stopSpeech).not.toHaveBeenCalled();
    show(TALK, 350);
    expect(stopSpeech).toHaveBeenCalledTimes(1);
    expect(duckSpeech).not.toHaveBeenCalled();
    expect(api.transcribe).not.toHaveBeenCalled();
    expect(hook.result.current.state).toBe('listening');
    expect(rec.listening).toBe(true);
    // The microphone of our own is let go before the recognition holds it again.
    expect(mic.close).toHaveBeenCalledTimes(1);
    expect(stopTrack).toHaveBeenCalled();
    act(() => rec.hear('Bir saniye'));
    expect(send).toHaveBeenCalledWith('Bir saniye');
  });

  it('tarayıcı tanımasında neyin konuşma sayılacağı belli olmadan (model yükleniyor) yalnız ses yüksekliği araya girmez', async () => {
    mic.settled = false;
    const { hook } = await reading(false);
    show(TALK, 2000);
    expect(stopSpeech).not.toHaveBeenCalled();
    expect(hook.result.current.state).toBe('speaking');
    mic.settled = true;
    show(TALK, 400);
    expect(stopSpeech).toHaveBeenCalledTimes(1);
  });

  it('tarayıcı tanımasında okuma kendiliğinden biterse mikrofon bırakılır ve tanıma yeniden başlar', async () => {
    const { hook, finish } = await reading(false);
    const rec = FakeRecognition.last!;
    expect(mic.close).not.toHaveBeenCalled();
    expect(rec.listening).toBe(false);
    await act(async () => finish());
    expect(hook.result.current.state).toBe('listening');
    expect(mic.close).toHaveBeenCalledTimes(1);
    expect(rec.listening).toBe(true);
  });

  it('tarayıcı tanımasında mikrofon verilmezse okuma eskisi gibi sonuna kadar sürer', async () => {
    vi.mocked(openMicMonitor).mockClear();
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: () => Promise.reject(new Error('NotAllowedError')) },
    });
    (window as unknown as { SpeechRecognition: unknown }).SpeechRecognition = FakeRecognition;
    const { hook } = setup(false);
    await waitFor(() => expect(hook.result.current.supported).toBe(true));
    act(() => hook.result.current.start());
    await act(async () => {});
    expect(openMicMonitor).not.toHaveBeenCalled();
    expect(hook.result.current.state).toBe('listening');
  });
});
