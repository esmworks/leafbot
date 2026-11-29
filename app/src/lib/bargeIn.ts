/**
 * The decisions behind talking over an answer that is being read aloud. A loud moment alone never
 * stops the reading: a fan, a TV, a keyboard or the answer's own echo in the microphone is loud
 * too. Only speech that is clearly above the echo, lasts a little, and turns out to be words the
 * answer did not just say, cuts the reading off. Everything here is pure, so it is tested with
 * made-up frames and sentences instead of a microphone.
 */

/** One look at the microphone: how loud it is, and whether what is heard is a person speaking. */
export interface Frame {
  level: number;
  speech: boolean;
}

/** How loud the microphone is: the root mean square of a frame of samples, 0 to 1. */
export function loudness(samples: Float32Array): number {
  let sum = 0;
  for (const s of samples) sum += s * s;
  return samples.length ? Math.sqrt(sum / samples.length) : 0;
}

/** Without a voice-activity model, louder than this counts as speech. */
export const LOUDNESS_THRESHOLD = 0.02;
/** Speech this long, above the echo, is a candidate for someone cutting in. */
export const CANDIDATE_MS = 300;
/** How much of the candidate audio is checked before deciding, counted from where it began. */
export const CHECK_MS = 1200;
/** What the reading is turned down to while the candidate is checked. */
export const DUCK_VOLUME = 0.25;
/** How long the words heard are waited for before the person is let in anyway. */
export const CHECK_GIVE_UP_MS = 4000;
/** After a check found only echo, the next one waits this long. */
export const COOLDOWN_MS = 2000;
/** Speech has gaps between words; a candidate survives a gap this long. */
const GAP_MS = 150;

/**
 * When the level of the reading is unknown (the system's voice cannot be measured), the microphone
 * must be this loud: well above the threshold, since the speakers are right there.
 */
const UNKNOWN_OUTPUT_LEVEL = 0.08;
/** How much of the reading's own level is expected to come back into the microphone. */
const ECHO_COUPLING = 0.5;
/** And by how much more than that someone's voice has to stand out. */
const ECHO_MARGIN = 1.5;
/** Someone cutting in is at least this loud compared with how they usually sound. */
const OWN_VOICE_FRACTION = 0.35;
/**
 * The most that is ever asked, so that someone speaking at their usual level can always cut in:
 * a share of that level when it is known, else a fixed level. Where the words are checked
 * afterwards the level only has to filter out the obvious, so the share is lower; without that
 * check it is the whole of their usual level.
 */
const CAP_OWN_VERIFIED = 0.8;
const CAP_OWN_UNVERIFIED = 1;
const CAP_FIXED_VERIFIED = 0.1;
const CAP_FIXED_UNVERIFIED = 0.12;

/**
 * How loud the microphone has to be for speech to count as someone cutting in: above what the
 * reading itself puts into it (`output`, its level, or null when it cannot be measured), and near
 * how loud this person usually speaks (`own`, or null while not yet known). `verified`: what is
 * heard is checked against the answer afterwards, which lets the level be asked for less.
 */
export function requiredLevel(output: number | null, own: number | null, verified = true): number {
  const echo =
    output === null
      ? UNKNOWN_OUTPUT_LEVEL
      : Math.max(LOUDNESS_THRESHOLD * 2, output * ECHO_COUPLING * ECHO_MARGIN);
  const voice = own === null ? 0 : own * OWN_VOICE_FRACTION;
  const cap =
    own === null
      ? verified
        ? CAP_FIXED_VERIFIED
        : CAP_FIXED_UNVERIFIED
      : own * (verified ? CAP_OWN_VERIFIED : CAP_OWN_UNVERIFIED);
  return Math.max(Math.min(echo, cap), voice);
}

/** How loud this person speaks, from the turns they sent: the previous estimate moves toward the new turn. */
export function learnOwnLevel(previous: number | null, turn: number): number | null {
  if (!(turn >= LOUDNESS_THRESHOLD)) return previous;
  return previous === null ? turn : previous * 0.6 + turn * 0.4;
}

/**
 * Finds speech that could be someone cutting in while the answer is read. `maybe` when speech above
 * the required level begins (so a recording can start and nothing of the first words is lost),
 * `candidate` once it has lasted `CANDIDATE_MS`, `lost` when it stopped before that.
 */
export class BargeInDetector {
  private since: number | null = null;
  private lastGood = 0;
  private fired = false;

  /** When the speech being watched began. */
  get onset(): number | null {
    return this.since;
  }

  feed(frame: Frame, required: number, now: number): 'maybe' | 'candidate' | 'lost' | null {
    const good = frame.speech && frame.level >= required;
    if (this.since === null) {
      if (!good) return null;
      this.since = now;
      this.lastGood = now;
      this.fired = false;
      return 'maybe';
    }
    if (good) {
      this.lastGood = now;
      if (this.fired || now - this.since < CANDIDATE_MS) return null;
      this.fired = true;
      return 'candidate';
    }
    if (now - this.lastGood <= GAP_MS) return null;
    const lost = !this.fired;
    this.reset();
    return lost ? 'lost' : null;
  }

  reset() {
    this.since = null;
    this.lastGood = 0;
    this.fired = false;
  }
}

/** Sounds people make while thinking (uh, hmm, ee), which a transcript may hold when nothing was said. */
const FILLER = /^(?:[aei]{1,4}|[aeou]h{1,2}m?|(?:u|h|hi|hu)?m{1,4}|mhm)$/;

/**
 * Words as they are compared: case, accents and punctuation do not matter, in Turkish or English
 * (a transcript may write "Işık" where the answer has "ışık", or drop the cedilla).
 */
export function wordsOf(text: string): string[] {
  return (
    text
      .toLowerCase()
      .replace(/ı/g, 'i')
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      // An apostrophe joins ("İstanbul’da" is one word to the ear, and a transcript writes it so).
      .replace(/['\u2018\u2019`]/g, '')
      .split(/[^\p{L}\p{N}]+/u)
      .filter(Boolean)
  );
}

/** Equal, or one letter off for longer words: speech-to-text mishears a letter of a word it was given. */
function sameWord(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.length < 5 || b.length < 5 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  const rest = (s: string) => s.slice(i + 1);
  if (a.length === b.length) return rest(a) === rest(b);
  const [long, short] = a.length > b.length ? [a, b] : [b, a];
  return long.slice(i + 1) === short.slice(i);
}

export interface Heard {
  /** The words are not (mostly) the ones being read: someone is really speaking. */
  novel: boolean;
  /** The words heard, without fillers. */
  words: string[];
  /** Those of them the answer does not contain. */
  fresh: string[];
}

/**
 * Whether what the microphone picked up while the answer was read is someone speaking or only the
 * answer coming back through the speakers. Nothing, or only fillers, is echo; so is a transcript
 * most of whose words are in the answer. Words the answer does not have, a half or more of what
 * was heard, mean a person has cut in.
 */
export function judgeHeard(heard: string, read: string): Heard {
  const words = wordsOf(heard).filter((w) => !FILLER.test(w));
  const own = wordsOf(read);
  const fresh = words.filter((w) => !own.some((o) => sameWord(w, o)));
  return { novel: words.length > 0 && fresh.length * 2 >= words.length, words, fresh };
}

export interface CutInActions {
  /** Speech that may be someone cutting in began: start recording it, so none of its first words is lost. */
  begin(): void;
  /** It was not: throw that recording away. */
  discard(): void;
  /** A candidate was found: turn the reading down while it is checked. */
  duck(): void;
  /** It was only echo: turn the reading back up. */
  restore(): void;
  /**
   * Whether the audio of the candidate holds words the answer does not. Without it nothing is
   * checked beyond the speech and level, and a candidate stops the reading at once.
   */
  check?(): Promise<boolean>;
  /** Someone really cut in: stop the reading. */
  stop(): void;
}

/**
 * Decides, frame by frame while an answer is read, whether someone is talking over it. A candidate
 * (speech clearly above the echo, lasting `CANDIDATE_MS`) turns the reading down; once `CHECK_MS`
 * of it are in, `check` says whether the words are new, which stops the reading, or the answer's
 * own, which turns it back up and waits `COOLDOWN_MS` before looking again.
 */
export class CutIn {
  private detector = new BargeInDetector();
  private checking: { at: number; asked: boolean; giveUpAt: number } | null = null;
  private cooldownUntil = 0;
  private round = 0;
  private now = 0;

  constructor(
    private a: CutInActions,
    /** How loud this person usually speaks, once known. */
    private own: () => number | null,
  ) {}

  feed(frame: Frame, output: number | null, now: number) {
    this.now = now;
    if (this.checking) {
      if (!this.checking.asked && now >= this.checking.at) this.ask();
      // An answer that never comes would leave the reading turned down for good: the person did
      // speak, so they are let in, as talking over the answer always did.
      else if (this.checking.asked && now >= this.checking.giveUpAt) this.letIn();
      return;
    }
    if (now < this.cooldownUntil) return;
    const event = this.detector.feed(frame, requiredLevel(output, this.own(), !!this.a.check), now);
    if (event === 'maybe') this.a.begin();
    else if (event === 'lost') this.a.discard();
    else if (event === 'candidate') {
      if (!this.a.check) return this.a.stop();
      const at = (this.detector.onset ?? now) + CHECK_MS;
      this.checking = { at, asked: false, giveUpAt: at + CHECK_GIVE_UP_MS };
      this.detector.reset();
      this.a.duck();
    }
  }

  private ask() {
    const checking = this.checking!;
    checking.asked = true;
    const round = this.round;
    const done = (novel: boolean) => {
      // The reading ended, or the call did, while the audio was being checked.
      if (round !== this.round) return;
      this.checking = null;
      if (novel) return this.a.stop();
      this.a.restore();
      this.a.discard();
      this.cooldownUntil = this.now + COOLDOWN_MS;
    };
    // A check that fails (the words could not be written out) must not keep the person from
    // cutting in: they are let in, as before the words were checked at all.
    this.a.check!().then(done, () => done(true));
  }

  /** Stops the reading without waiting for the check any longer; a late answer is dropped. */
  private letIn() {
    this.round++;
    this.checking = null;
    this.a.stop();
  }

  /** The reading started, ended or was stopped: whatever was being watched or checked is dropped. */
  reset() {
    this.round++;
    this.checking = null;
    this.cooldownUntil = 0;
    this.detector.reset();
  }
}
