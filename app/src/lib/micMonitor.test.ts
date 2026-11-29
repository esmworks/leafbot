import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openMicMonitor } from './micMonitor';
import { loadVad } from './vad';

vi.mock('./vad', () => ({ loadVad: vi.fn() }));
vi.mock('./speech', () => ({ playingAudio: vi.fn(() => null) }));

/** How loud the pretend microphone is right now; every analyser reads it. */
let micLevel = 0;
const close = vi.fn();

class FakeAudioContext {
  state = 'running';
  destination = {};
  createAnalyser() {
    return {
      fftSize: 0,
      connect: vi.fn(),
      getFloatTimeDomainData: (buf: Float32Array) => buf.fill(micLevel),
    };
  }
  createMediaStreamSource() {
    return { connect: vi.fn() };
  }
  close() {
    close();
    return Promise.resolve();
  }
}

const stream = {} as MediaStream;
/** The model's frame callback and the handle handed back, once it "loads". */
function modelLoads() {
  let report!: (p: number) => void;
  const stop = vi.fn();
  vi.mocked(loadVad).mockImplementation((_s, _a, onProbability) => {
    report = onProbability;
    return Promise.resolve({ stop });
  });
  return { report: (p: number) => report(p), stop };
}

describe('mikrofon izleyicisi', () => {
  beforeEach(() => {
    vi.stubGlobal('AudioContext', FakeAudioContext);
    micLevel = 0;
    close.mockClear();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.mocked(loadVad).mockReset();
  });

  it('model yüklenemezse sessizce ses yüksekliğine döner', async () => {
    vi.mocked(loadVad).mockResolvedValue(null);
    const m = openMicMonitor(stream);
    await Promise.resolve();
    expect(m.modelled).toBe(false);
    micLevel = 0.5;
    expect(m.read(0)).toEqual({ level: 0.5, speech: true });
    micLevel = 0.005;
    expect(m.read(50).speech).toBe(false);
    m.close();
  });

  it('model hazır olunca konuşmayı model söyler: yüksek ama konuşma olmayan ses konuşma sayılmaz', async () => {
    const model = modelLoads();
    const m = openMicMonitor(stream);
    // Still loading: loudness decides, as when it cannot load.
    micLevel = 0.5;
    expect(m.read(0).speech).toBe(true);
    await Promise.resolve();
    expect(m.modelled).toBe(true);

    model.report(0.05);
    expect(m.read(Date.now())).toEqual({ level: 0.5, speech: false });
    // Quiet, but the model says it is speech.
    micLevel = 0.01;
    model.report(0.9);
    expect(m.read(Date.now()).speech).toBe(true);
    m.close();
  });

  it('konuşma açılma eşiğinden sonra daha düşük bir eşikte kalır, model susarsa bırakır', async () => {
    const model = modelLoads();
    const m = openMicMonitor(stream);
    await Promise.resolve();
    model.report(0.4);
    expect(m.read(Date.now()).speech).toBe(false);
    model.report(0.6);
    expect(m.read(Date.now()).speech).toBe(true);
    model.report(0.4);
    expect(m.read(Date.now()).speech).toBe(true);
    model.report(0.2);
    expect(m.read(Date.now()).speech).toBe(false);
    m.close();
  });

  it('uzun süredir haber vermeyen model çağrıyı sağır etmez: ses yüksekliği devreye girer', async () => {
    const model = modelLoads();
    const m = openMicMonitor(stream);
    await Promise.resolve();
    model.report(0.95);
    micLevel = 0.5;
    expect(m.read(Date.now() + 5000).speech).toBe(true);
    micLevel = 0.001;
    expect(m.read(Date.now() + 5000).speech).toBe(false);
    m.close();
  });

  it('neyin karar verdiği, model yüklenince ya da yüklenemeyince belli olur', async () => {
    vi.mocked(loadVad).mockResolvedValue(null);
    const failed = openMicMonitor(stream);
    expect(failed.settled).toBe(false);
    await Promise.resolve();
    expect(failed.settled).toBe(true);
    expect(failed.modelled).toBe(false);
    failed.close();
    modelLoads();
    const loaded = openMicMonitor(stream);
    await Promise.resolve();
    expect(loaded.settled).toBe(true);
    expect(loaded.modelled).toBe(true);
    loaded.close();
  });

  it('kapanınca modeli bırakır; model kapandıktan sonra yüklenirse de bırakır', async () => {
    const model = modelLoads();
    const m = openMicMonitor(stream);
    await Promise.resolve();
    m.close();
    expect(model.stop).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalled();

    let late!: (h: { stop(): void }) => void;
    const stop = vi.fn();
    vi.mocked(loadVad).mockReturnValue(new Promise((r) => (late = r)));
    openMicMonitor(stream).close();
    late({ stop });
    await Promise.resolve();
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('sistem sesiyle okunurken okumanın seviyesi ölçülemez', async () => {
    vi.mocked(loadVad).mockResolvedValue(null);
    const m = openMicMonitor(stream);
    expect(m.output()).toBeNull();
    m.close();
  });
});
