import { loudness, LOUDNESS_THRESHOLD, type Frame } from './bargeIn';
import { playingAudio } from './speech';
import { loadVad, type VadHandle } from './vad';

/** A frame is speech once the model is this sure, and stays speech until it falls below the lower mark. */
const SPEECH_ON = 0.5;
const SPEECH_OFF = 0.35;
/** A model that has not reported for this long is not trusted: loudness decides until it does. */
const STALE_MS = 500;
/** What is left of the reading's level per look, so a pause between two words does not read as silence. */
const OUTPUT_DECAY = 0.9;

export interface MicMonitor {
  /** One look at the microphone: its level, and whether what it hears is a person speaking. */
  read(now: number): Frame;
  /** How loud the reading is (held a moment), or null when it cannot be measured. */
  output(): number | null;
  /** Whether a voice-activity model, not loudness, decides what is speech. */
  readonly modelled: boolean;
  /** Whether it is known what decides: the model has loaded, or has failed to and loudness is what is left. */
  readonly settled: boolean;
  close(): void;
}

/**
 * Listens to a call's microphone. Speech is told by a voice-activity model that starts loading when
 * this opens; until it is ready, and for good if it cannot load, loudness decides. Loudness alone
 * never decides once the model runs.
 */
export function openMicMonitor(stream: MediaStream): MicMonitor {
  const audio = new AudioContext();
  const analyser = audio.createAnalyser();
  analyser.fftSize = 1024;
  audio.createMediaStreamSource(stream).connect(analyser);
  const frame = new Float32Array(analyser.fftSize);

  let closed = false;
  let vad: VadHandle | null = null;
  let settled = false;
  let probability = 0;
  let probabilityAt = 0;
  let speaking = false;
  void loadVad(stream, audio, (p) => {
    probability = p;
    probabilityAt = Date.now();
  }).then((handle) => {
    if (closed) handle?.stop();
    else vad = handle;
    settled = true;
  });

  // The reading's own level, taken where the server's voice enters the audio graph. It is routed
  // through this graph only while the graph runs: in a suspended one it would go silent.
  let tapped: HTMLAudioElement | null = null;
  let tap: {
    source: MediaElementAudioSourceNode;
    analyser: AnalyserNode;
    frame: Float32Array<ArrayBuffer>;
  } | null = null;
  let held = 0;
  const attach = (el: HTMLAudioElement | null) => {
    tap?.source.disconnect();
    tap = null;
    tapped = el;
    held = 0;
    if (!el || audio.state !== 'running') return;
    try {
      const out = audio.createAnalyser();
      out.fftSize = 1024;
      const source = audio.createMediaElementSource(el);
      source.connect(out);
      out.connect(audio.destination);
      tap = { source, analyser: out, frame: new Float32Array(out.fftSize) };
    } catch {
      // Stays as it was: the reading cannot be measured.
    }
  };

  return {
    get modelled() {
      return vad !== null;
    },
    get settled() {
      return settled;
    },
    read(now) {
      analyser.getFloatTimeDomainData(frame);
      const level = loudness(frame);
      // A model that has stopped reporting (stalled, or its worklet died) would leave the call deaf.
      if (!vad || now - probabilityAt > STALE_MS) return { level, speech: level >= LOUDNESS_THRESHOLD };
      speaking = probability >= (speaking ? SPEECH_OFF : SPEECH_ON);
      return { level, speech: speaking };
    },
    output() {
      const el = playingAudio();
      if (el !== tapped) attach(el);
      if (!el || !tap) return null;
      tap.analyser.getFloatTimeDomainData(tap.frame);
      held = Math.max(loudness(tap.frame), held * OUTPUT_DECAY);
      return held;
    },
    close() {
      closed = true;
      vad?.stop();
      vad = null;
      tap?.source.disconnect();
      void audio.close();
    },
  };
}
