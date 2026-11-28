/** A running voice-activity model; `stop` releases it. */
export interface VadHandle {
  stop(): void;
}

/**
 * Where the model, its audio worklet and the WebAssembly it runs on are served: the app's own
 * origin (see the `leafbot-vad-assets` plugin in `vite.config.ts`), never another site.
 */
const ASSETS = `${import.meta.env.BASE_URL}vad/`;

/**
 * Starts a model that tells speech from other sound on the call's microphone and reports, for
 * every 32 ms frame, how likely the frame is speech (0 to 1). It is loaded only here, when a call
 * starts, so the page does not carry it otherwise. Resolves to null when it cannot run (an old
 * browser, WebAssembly or audio worklets blocked, files missing): the call then goes by loudness.
 */
export async function loadVad(
  stream: MediaStream,
  audio: AudioContext,
  onProbability: (speech: number) => void,
): Promise<VadHandle | null> {
  try {
    const { MicVAD } = await import('@ricky0123/vad-web');
    const vad = await MicVAD.new({
      model: 'v5',
      audioContext: audio,
      baseAssetPath: ASSETS,
      onnxWASMBasePath: ASSETS,
      // The call owns the microphone; the model only listens to it.
      getStream: async () => stream,
      pauseStream: async () => {},
      resumeStream: async () => stream,
      ortConfig: (ort) => {
        ort.env.logLevel = 'error';
        // Threads need a cross-origin isolated page and workers the page's policy may not allow;
        // one thread is plenty for a frame every 32 ms.
        ort.env.wasm.numThreads = 1;
      },
      onFrameProcessed: (p) => onProbability(p.isSpeech),
    });
    return {
      stop() {
        void vad.destroy().catch(() => {});
      },
    };
  } catch (e) {
    console.debug('Voice activity model unavailable; going by loudness', e);
    return null;
  }
}
