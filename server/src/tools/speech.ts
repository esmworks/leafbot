import {
  clampSpeechRate,
  LOCALES,
  SPEECH_RATE_MAX,
  SPEECH_RATE_MIN,
  type Bot,
  type SpeechPrefs,
  type SpeechVoice,
} from '@leafbot/shared';
import { z } from 'zod';
import type { AppTool } from '../engine/types';
import type { T } from '../i18n';
import type { Services } from '../services';
import { HttpError } from '../util';
import type { Define } from './index';

/** The most voices a bot is shown at once: a longer list costs more to read than it helps to pick. */
const SHOWN_VOICES = 60;

const voiceLine = (v: SpeechVoice) =>
  [v.id, v.name, v.gender, v.note]
    .map((x) => x ?? '')
    .join(' · ')
    .replace(/(?: · )+$/, '');

/**
 * The person's own reading settings: which voice reads replies to them, how fast, and in which
 * language. A change is theirs alone (not the server's speech service, nor other people's), is kept
 * for all their devices, and their app follows at once. It asks no card, since it only sets how the
 * person hears their own replies and they asked for it.
 */
export function speechTools(opts: {
  def: Define;
  t: T;
  s: Pick<Services, 'speech' | 'speechPrefs'>;
  bot: Bot;
  person: string;
  /** The turn is the person's own message: only then are their settings changed. */
  byPerson: boolean;
}): AppTool[] {
  const { def, t, s, bot, person, byPerson } = opts;

  /** The voices on offer; empty when there is no service, or it does not list its voices. */
  const voices = async (language?: (typeof LOCALES)[number]) => {
    if (!(await s.speech.available())) return { service: false, list: [] as SpeechVoice[] };
    try {
      return { service: true, list: await s.speech.voices(language) };
    } catch (err) {
      // The list could not be fetched: the settings can still be told by name.
      if (err instanceof HttpError)
        return { service: true, list: [] as SpeechVoice[], failed: t(err.key, err.params) };
      throw err;
    }
  };

  const describe = (p: SpeechPrefs) => t('speech.current', describeParts(p, t));

  return [
    def(
      'speech_voices',
      { language: z.enum(LOCALES).optional() },
      async (a) => {
        const prefs = await s.speechPrefs.get(person);
        const { service, list, failed } = await voices(a.language);
        const lines = [describe(prefs)];
        if (bot.voice) lines.push(t('speech.botVoice', { voice: bot.voice }));
        if (!service) lines.push(t('speech.none'));
        else if (failed) lines.push(failed);
        else if (!list.length) lines.push(t('speech.noVoices'));
        else lines.push(t('speech.voices'), ...list.slice(0, SHOWN_VOICES).map(voiceLine));
        return lines.join('\n');
      },
      'read',
    ),
    def(
      'speech_set',
      {
        voice: z.string().trim().max(200).optional(),
        speed: z.number().min(SPEECH_RATE_MIN).max(SPEECH_RATE_MAX).optional(),
        speed_by: z.number().min(0.1).max(10).optional(),
        language: z.enum([...LOCALES, 'auto']).optional(),
        reset: z.boolean().optional(),
      },
      async (a) => {
        if (!byPerson) return t('speech.notByPerson');
        if (
          !a.reset &&
          a.voice === undefined &&
          a.speed === undefined &&
          a.speed_by === undefined &&
          !a.language
        )
          return t('speech.nothing');
        const before = await s.speechPrefs.get(person);
        const patch: Partial<SpeechPrefs> = a.reset ? { voice: null, rate: null, language: null } : {};
        if (a.voice !== undefined) {
          if (!a.voice || a.voice.toLowerCase() === 'default') patch.voice = null;
          else {
            // A name the service lists is taken as its id; one it does not list is refused, with the
            // list to choose from. Where the list is not to be had, the name is taken as written.
            const { list } = await voices();
            const key = a.voice.toLowerCase();
            const hit = list.find((v) => v.id.toLowerCase() === key || v.name.toLowerCase() === key);
            if (list.length && !hit)
              return t('speech.voiceUnknown', {
                voice: a.voice,
                voices: list
                  .slice(0, SHOWN_VOICES)
                  .map((v) => v.id)
                  .join(', '),
              });
            patch.voice = hit?.id ?? a.voice;
          }
        }
        if (a.speed !== undefined) patch.rate = clampSpeechRate(a.speed);
        else if (a.speed_by !== undefined) patch.rate = clampSpeechRate((before.rate ?? 1) * a.speed_by);
        if (a.language) patch.language = a.language === 'auto' ? null : a.language;
        const now = await s.speechPrefs.set(person, patch);
        const lines = [t('speech.changed', describeParts(now, t))];
        if (bot.voice && patch.voice !== undefined) lines.push(t('speech.botVoice', { voice: bot.voice }));
        if (!(await s.speech.available())) lines.push(t('speech.none'));
        return lines.join('\n');
      },
      'internal',
    ),
  ];
}

function describeParts(p: SpeechPrefs, t: T) {
  return {
    voice: p.voice ?? t('speech.valueDefault'),
    rate: String(p.rate ?? 1),
    language: p.language ?? t('speech.valueAuto'),
  };
}
