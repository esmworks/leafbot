import { DEFAULT_LOCALE, elevenLabs, googleSpeech, type Locale, type SpeechVoice } from '@leafbot/shared';
import { HttpError } from '../util';
import {
  askService,
  authHeaders,
  serviceError,
  type AiEndpointService,
  type AiService,
} from './ai-endpoints';

/** Text read in one request; a longer reply is read in its first part. */
export const MAX_SPEECH_CHARS = 4000;
/** Google takes at most 4,000 bytes of text in one request for its Gemini voices; Turkish letters take two. */
const GOOGLE_MAX_BYTES = 4000;

/** The text cut to whole characters that fit in `max` bytes of UTF-8. */
function fitBytes(text: string, max: number): string {
  if (Buffer.byteLength(text) <= max) return text;
  let out = '';
  let size = 0;
  for (const ch of text) {
    size += Buffer.byteLength(ch);
    if (size > max) break;
    out += ch;
  }
  return out;
}

/**
 * The language Google reads in: a Chirp 3 HD voice names it (`tr-TR-Chirp3-HD-Kore`), a Gemini voice
 * (`Kore`) does not, so it comes from the person's language, with its usual region (`tr` → `tr-TR`).
 */
function googleLanguage(voice: string, locale: Locale): string {
  const named = /^([a-z]{2,3}-[A-Z]{2})-/.exec(voice);
  if (named) return named[1]!;
  const full = new Intl.Locale(locale).maximize();
  return full.region ? `${full.language}-${full.region}` : full.language;
}
const TIMEOUT_MS = 120_000;
/** A voice list is kept this long: it changes rarely, and the app asks for it on every settings visit. */
const VOICES_TTL_MS = 10 * 60_000;

/** OpenAI's own voices, which its API does not list. */
const OPENAI_VOICES: SpeechVoice[] = [
  { id: 'alloy', name: 'alloy', gender: 'neutral' },
  { id: 'ash', name: 'ash', gender: 'male' },
  { id: 'ballad', name: 'ballad', gender: 'male' },
  { id: 'coral', name: 'coral', gender: 'female' },
  { id: 'echo', name: 'echo', gender: 'male' },
  { id: 'fable', name: 'fable', gender: 'male' },
  { id: 'nova', name: 'nova', gender: 'female' },
  { id: 'onyx', name: 'onyx', gender: 'male', note: 'deep' },
  { id: 'sage', name: 'sage', gender: 'female' },
  { id: 'shimmer', name: 'shimmer', gender: 'female' },
  { id: 'verse', name: 'verse', gender: 'male' },
];

/** Google's Gemini voices, named by themselves and not listed by its voices call. */
const GEMINI_VOICES: SpeechVoice[] = [
  ['Zephyr', 'female', 'bright'],
  ['Puck', 'male', 'upbeat'],
  ['Charon', 'male', 'informative'],
  ['Kore', 'female', 'firm'],
  ['Fenrir', 'male', 'excitable'],
  ['Leda', 'female', 'youthful'],
  ['Orus', 'male', 'firm'],
  ['Aoede', 'female', 'breezy'],
  ['Callirrhoe', 'female', 'easy-going'],
  ['Autonoe', 'female', 'bright'],
  ['Enceladus', 'male', 'breathy'],
  ['Iapetus', 'male', 'clear'],
  ['Umbriel', 'male', 'easy-going'],
  ['Algieba', 'male', 'smooth'],
  ['Despina', 'female', 'smooth'],
  ['Erinome', 'female', 'clear'],
  ['Algenib', 'male', 'gravelly'],
  ['Rasalgethi', 'male', 'informative'],
  ['Laomedeia', 'female', 'upbeat'],
  ['Achernar', 'female', 'soft'],
  ['Alnilam', 'male', 'firm'],
  ['Schedar', 'male', 'even'],
  ['Gacrux', 'female', 'mature'],
  ['Pulcherrima', 'female', 'forward'],
  ['Achird', 'male', 'friendly'],
  ['Zubenelgenubi', 'male', 'casual'],
  ['Vindemiatrix', 'female', 'gentle'],
  ['Sadachbia', 'male', 'lively'],
  ['Sadaltager', 'male', 'knowledgeable'],
  ['Sulafat', 'female', 'warm'],
].map(([id, gender, note]) => ({ id, name: id, gender, note }) as SpeechVoice);

/** The most voices one listing returns: a long list is no help to pick from. */
const MAX_VOICES = 300;

/**
 * Text to speech through the service set in the settings or the server's environment: an
 * OpenAI-compatible one (OpenAI, or a speech server of the person's own such as Kokoro), ElevenLabs,
 * or Google Cloud Text-to-Speech. The browser's own voices stand in when none is set; their Turkish
 * is often poor or missing.
 */
export class SpeechService {
  private voiceLists = new Map<string, { at: number; voices: SpeechVoice[] }>();

  constructor(
    private ai: AiEndpointService,
    private fetcher: typeof fetch = fetch,
    private clock: () => number = Date.now,
  ) {}

  async available(): Promise<boolean> {
    return !!(await this.ai.get('tts'));
  }

  /**
   * The text read aloud, as MP3, in the person's language where the service needs telling. `voice`
   * is the one asked for (a bot's or the person's); where the service does not know it, as after the
   * service was changed, the settings' own voice reads instead.
   */
  async speak(
    text: string,
    locale: Locale = DEFAULT_LOCALE,
    voice?: string,
  ): Promise<{ audio: Buffer; type: string }> {
    const set = await this.ai.get('tts');
    if (!set) throw new HttpError(409, 'error.speechNone');
    if (voice && voice !== set.voice) {
      try {
        return await this.read({ ...set, voice }, text, locale);
      } catch (err) {
        if (!(err instanceof HttpError) || err.status !== 502) throw err;
      }
    }
    return this.read(set, text, locale);
  }

  private async read(s: AiService, text: string, locale: Locale): Promise<{ audio: Buffer; type: string }> {
    const input = text.trim().slice(0, MAX_SPEECH_CHARS);
    if (!input) throw new HttpError(400, 'error.speechEmpty');
    if (googleSpeech(s.baseUrl)) return this.google(s, input, locale);
    // ElevenLabs names the voice in the address and has no default one; OpenAI's shape falls back to
    // its first voice.
    const eleven = elevenLabs(s.baseUrl);
    if (eleven && !s.voice) throw new HttpError(400, 'error.speechVoiceId');
    const [url, body] = eleven
      ? [
          `${s.baseUrl}/text-to-speech/${encodeURIComponent(s.voice)}?output_format=mp3_44100_128`,
          { text: input, model_id: s.model },
        ]
      : [
          `${s.baseUrl}/audio/speech`,
          { model: s.model, input, voice: s.voice || 'alloy', response_format: 'mp3' },
        ];
    const res = await askService(
      this.fetcher,
      url,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...authHeaders(s) },
        body: JSON.stringify(body),
      },
      { unreachable: 'error.speechUnreachable', timeout: 'error.speechTimeout' },
      TIMEOUT_MS,
    );
    if (!res.ok) {
      const failed = (await res.json().catch(() => null)) as unknown;
      throw new HttpError(502, 'error.speechFailed', { message: serviceError(failed, res.status) });
    }
    return {
      audio: Buffer.from(await res.arrayBuffer()),
      type: res.headers.get('content-type')?.split(';')[0] || 'audio/mpeg',
    };
  }

  /**
   * Google's synthesize call: the voice by name (a Chirp 3 HD voice, or a Gemini voice with the Gemini
   * model in `modelName`), MP3 back as base64. Google has no default voice either.
   */
  private async google(s: AiService, text: string, locale: Locale): Promise<{ audio: Buffer; type: string }> {
    if (!s.voice) throw new HttpError(400, 'error.speechVoiceName');
    const voice: Record<string, string> = { languageCode: googleLanguage(s.voice, locale), name: s.voice };
    if (s.model.startsWith('gemini')) voice.modelName = s.model;
    const res = await askService(
      this.fetcher,
      `${s.baseUrl}/text:synthesize`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...authHeaders(s) },
        body: JSON.stringify({
          input: { text: fitBytes(text, GOOGLE_MAX_BYTES) },
          voice,
          audioConfig: { audioEncoding: 'MP3' },
        }),
      },
      { unreachable: 'error.speechUnreachable', timeout: 'error.speechTimeout' },
      TIMEOUT_MS,
    );
    const body = (await res.json().catch(() => null)) as { audioContent?: unknown } | null;
    if (!res.ok || typeof body?.audioContent !== 'string') {
      throw new HttpError(502, 'error.speechFailed', { message: serviceError(body, res.status) });
    }
    return { audio: Buffer.from(body.audioContent, 'base64'), type: 'audio/mpeg' };
  }

  /**
   * The voices the service offers, for a person or a bot to pick from. `locale` narrows a list the
   * service can narrow (Google's). A service that does not list its voices gives the ones known for
   * it, or none.
   */
  async voices(locale?: Locale): Promise<SpeechVoice[]> {
    const s = await this.ai.get('tts');
    if (!s) throw new HttpError(409, 'error.speechNone');
    const key = `${s.baseUrl}|${s.model}|${locale ?? ''}`;
    const kept = this.voiceLists.get(key);
    if (kept && this.clock() - kept.at < VOICES_TTL_MS) return kept.voices;
    const voices = (await this.list(s, locale)).slice(0, MAX_VOICES);
    this.voiceLists.set(key, { at: this.clock(), voices });
    return voices;
  }

  private async getJson(s: AiService, url: string): Promise<unknown> {
    const res = await askService(
      this.fetcher,
      url,
      { method: 'GET', headers: authHeaders(s) },
      { unreachable: 'error.speechUnreachable', timeout: 'error.speechTimeout' },
      TIMEOUT_MS,
    );
    const body = (await res.json().catch(() => null)) as unknown;
    if (!res.ok) throw new HttpError(502, 'error.speechFailed', { message: serviceError(body, res.status) });
    return body;
  }

  private async list(s: AiService, locale?: Locale): Promise<SpeechVoice[]> {
    if (googleSpeech(s.baseUrl)) {
      if (s.model.startsWith('gemini')) return GEMINI_VOICES;
      const query = locale ? `?languageCode=${encodeURIComponent(locale)}` : '';
      const body = (await this.getJson(s, `${s.baseUrl}/voices${query}`)) as {
        voices?: { name?: unknown; languageCodes?: unknown; ssmlGender?: unknown }[];
      } | null;
      // The model names the family: a Chirp 3 HD setting reads only its own voices.
      const chirp = s.model.toLowerCase().includes('chirp3');
      return (body?.voices ?? [])
        .filter((v) => typeof v.name === 'string' && (!chirp || v.name.includes('Chirp3-HD')))
        .map((v) => {
          const gender = String(v.ssmlGender ?? '').toLowerCase();
          return {
            id: v.name as string,
            name: v.name as string,
            ...(Array.isArray(v.languageCodes) &&
              typeof v.languageCodes[0] === 'string' && {
                language: v.languageCodes[0],
              }),
            ...(['female', 'male', 'neutral'].includes(gender) && {
              gender: gender as SpeechVoice['gender'],
            }),
          };
        });
    }
    if (elevenLabs(s.baseUrl)) {
      const body = (await this.getJson(s, `${s.baseUrl}/voices`)) as {
        voices?: { voice_id?: unknown; name?: unknown; labels?: Record<string, unknown> | null }[];
      } | null;
      return (body?.voices ?? [])
        .filter((v) => typeof v.voice_id === 'string')
        .map((v) => {
          const labels = v.labels ?? {};
          const gender = String(labels.gender ?? '').toLowerCase();
          const note = [labels.description, labels.age, labels.accent]
            .filter((x): x is string => typeof x === 'string' && !!x)
            .join(', ');
          return {
            id: v.voice_id as string,
            name: typeof v.name === 'string' ? v.name : (v.voice_id as string),
            ...(['female', 'male', 'neutral'].includes(gender) && {
              gender: gender as SpeechVoice['gender'],
            }),
            ...(note && { note }),
          };
        });
    }
    // OpenAI-compatible: a speech server of the person's own (Kokoro) lists its voices at
    // `/audio/voices`; OpenAI itself does not, and has a fixed set.
    try {
      const body = (await this.getJson(s, `${s.baseUrl}/audio/voices`)) as { voices?: unknown } | null;
      const names = (Array.isArray(body?.voices) ? body.voices : []).filter(
        (v): v is string => typeof v === 'string',
      );
      if (names.length) return names.map((id) => ({ id, name: id }));
    } catch {
      // Not offered: the known set, if this is OpenAI's.
    }
    return new URL(s.baseUrl).hostname.endsWith('openai.com') ? OPENAI_VOICES : [];
  }

  async test(): Promise<{ bytes: number }> {
    const { audio } = await this.speak('Leaf Bot');
    return { bytes: audio.length };
  }
}
