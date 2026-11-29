import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadVad } from './vad';

// A plain function for the failing case: a mock that returns a rejected promise is reported as
// an unhandled rejection by the test runner's own bookkeeping.
let fail = false;
const create = vi.fn();
vi.mock('@ricky0123/vad-web', () => ({
  MicVAD: { new: (o: unknown) => (fail ? Promise.reject(new Error('wasm blocked')) : create(o)) },
}));

describe('konuşma modeli', () => {
  beforeEach(() => {
    create.mockReset();
    fail = false;
  });

  it('yüklenemezse sessizce boş döner, çağrı ses yüksekliğiyle sürer', async () => {
    fail = true;
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    expect(await loadVad({} as MediaStream, {} as AudioContext, vi.fn())).toBeNull();
    debug.mockRestore();
  });

  it('çağrının mikrofonunu kullanır, mikrofonu durdurmaz ve kareleri iletir', async () => {
    const destroy = vi.fn().mockResolvedValue(undefined);
    create.mockResolvedValue({ destroy });
    const stream = {} as MediaStream;
    const onProbability = vi.fn();
    const vad = await loadVad(stream, {} as AudioContext, onProbability);
    const options = create.mock.calls[0]![0] as {
      getStream(): Promise<MediaStream>;
      pauseStream(s: MediaStream): Promise<void>;
      onFrameProcessed(p: { isSpeech: number }): void;
      baseAssetPath: string;
    };
    expect(await options.getStream()).toBe(stream);
    const track = { stop: vi.fn() };
    await options.pauseStream({ getTracks: () => [track] } as unknown as MediaStream);
    expect(track.stop).not.toHaveBeenCalled();
    expect(options.baseAssetPath.endsWith('vad/')).toBe(true);
    options.onFrameProcessed({ isSpeech: 0.9 });
    expect(onProbability).toHaveBeenCalledWith(0.9);
    vad!.stop();
    expect(destroy).toHaveBeenCalled();
  });
});
