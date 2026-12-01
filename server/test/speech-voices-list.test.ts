import { describe, expect, it } from 'vitest';
import type { AiEndpointService, AiService } from '../src/services/ai-endpoints';
import { SpeechService } from '../src/services/speech';

const settings = (s: AiService) => ({ get: async () => s }) as unknown as AiEndpointService;

function recorder(reply: (url: string) => Response) {
  const sent: { url: string; headers: Headers }[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    sent.push({ url, headers: new Headers(init.headers) });
    return reply(url);
  }) as typeof fetch;
  return { sent, fetcher };
}

describe('the voices each speech service offers', () => {
  it('Google: asks for the language, keeps only Chirp 3 HD voices when that is the model', async () => {
    const { sent, fetcher } = recorder(
      () =>
        new Response(
          JSON.stringify({
            voices: [
              { name: 'tr-TR-Chirp3-HD-Kore', languageCodes: ['tr-TR'], ssmlGender: 'FEMALE' },
              { name: 'tr-TR-Standard-A', languageCodes: ['tr-TR'], ssmlGender: 'FEMALE' },
              { name: 'tr-TR-Chirp3-HD-Charon', languageCodes: ['tr-TR'], ssmlGender: 'MALE' },
            ],
          }),
          { status: 200 },
        ),
    );
    const speech = new SpeechService(
      settings({
        baseUrl: 'https://texttospeech.googleapis.com/v1',
        model: 'chirp3-hd',
        apiKey: 'k',
        voice: 'tr-TR-Chirp3-HD-Kore',
      }),
      fetcher,
    );
    const voices = await speech.voices('tr');
    expect(sent[0]!.url).toBe('https://texttospeech.googleapis.com/v1/voices?languageCode=tr');
    expect(sent[0]!.headers.get('x-goog-api-key')).toBe('k');
    expect(voices).toEqual([
      { id: 'tr-TR-Chirp3-HD-Kore', name: 'tr-TR-Chirp3-HD-Kore', language: 'tr-TR', gender: 'female' },
      { id: 'tr-TR-Chirp3-HD-Charon', name: 'tr-TR-Chirp3-HD-Charon', language: 'tr-TR', gender: 'male' },
    ]);
    // Asked again soon, it is not fetched again.
    await speech.voices('tr');
    expect(sent).toHaveLength(1);
  });

  it('Google Gemini voices are the known set, with no call', async () => {
    const { sent, fetcher } = recorder(() => new Response('{}'));
    const speech = new SpeechService(
      settings({
        baseUrl: 'https://texttospeech.googleapis.com/v1',
        model: 'gemini-2.5-flash-tts',
        apiKey: 'k',
        voice: 'Kore',
      }),
      fetcher,
    );
    const voices = await speech.voices();
    expect(voices.map((v) => v.id)).toContain('Kore');
    expect(sent).toHaveLength(0);
  });

  it('ElevenLabs: voice ids with their names, gender and how they sound', async () => {
    const { sent, fetcher } = recorder(
      () =>
        new Response(
          JSON.stringify({
            voices: [
              {
                voice_id: 'abc123',
                name: 'Brian',
                labels: { gender: 'male', age: 'middle-aged', description: 'deep', accent: 'american' },
              },
              { voice_id: 'def456', name: 'Sarah', labels: null },
            ],
          }),
          { status: 200 },
        ),
    );
    const speech = new SpeechService(
      settings({
        baseUrl: 'https://api.elevenlabs.io/v1',
        model: 'eleven_multilingual_v2',
        apiKey: 'xi',
        voice: 'abc123',
      }),
      fetcher,
    );
    expect(await speech.voices()).toEqual([
      { id: 'abc123', name: 'Brian', gender: 'male', note: 'deep, middle-aged, american' },
      { id: 'def456', name: 'Sarah' },
    ]);
    expect(sent[0]!.url).toBe('https://api.elevenlabs.io/v1/voices');
    expect(sent[0]!.headers.get('xi-api-key')).toBe('xi');
  });

  it('OpenAI has a fixed set; another server that lists none gives an empty list', async () => {
    const notFound = recorder(() => new Response('{}', { status: 404 }));
    const openai = new SpeechService(
      settings({ baseUrl: 'https://api.openai.com/v1', model: 'tts-1', apiKey: 'sk', voice: 'alloy' }),
      notFound.fetcher,
    );
    expect((await openai.voices()).map((v) => v.id)).toContain('onyx');
    const own = new SpeechService(
      settings({ baseUrl: 'http://speech.local/v1', model: 'm', apiKey: '', voice: '' }),
      notFound.fetcher,
    );
    expect(await own.voices()).toEqual([]);
  });
});
