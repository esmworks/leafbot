import { z } from 'zod';
import { LOCALES } from './i18n';

/** The reading speeds the app's bar spans; 1 is the voice's own. */
export const SPEECH_RATE_MIN = 0.5;
export const SPEECH_RATE_MAX = 2;

/** A speed the voices can take: within the bar, to the hundredth. */
export function clampSpeechRate(rate: number): number {
  if (!Number.isFinite(rate)) return 1;
  return Math.round(Math.min(SPEECH_RATE_MAX, Math.max(SPEECH_RATE_MIN, rate)) * 100) / 100;
}

/**
 * How one person has replies read to them, the same on all their devices. A null is "not chosen":
 * the voice then is the bot's own or the server's, the speed the device's own, and the language
 * the one the reply is written in.
 */
export const SpeechPrefs = z.object({
  /** A voice of the server's speech service, by its id. */
  voice: z.string().max(200).nullable(),
  rate: z.number().min(SPEECH_RATE_MIN).max(SPEECH_RATE_MAX).nullable(),
  language: z.enum(LOCALES).nullable(),
});
export type SpeechPrefs = z.infer<typeof SpeechPrefs>;

/** Changes to the preferences: what is left out stays, null clears it. */
export const SpeechPrefsSet = SpeechPrefs.partial();
export type SpeechPrefsSet = z.infer<typeof SpeechPrefsSet>;

/** A voice the speech service offers. */
export interface SpeechVoice {
  /** What is saved and sent to the service. */
  id: string;
  name: string;
  /** The language it speaks, as the service names it (`tr-TR`), when it says. */
  language?: string;
  gender?: 'female' | 'male' | 'neutral';
  /** A few words from the service on how it sounds (`deep`, `warm`), when it says. */
  note?: string;
}
