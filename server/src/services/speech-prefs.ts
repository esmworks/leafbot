import { SpeechPrefs, type SpeechPrefsSet } from '@leafbot/shared';
import { eq } from 'drizzle-orm';
import type { Ctx } from '../context';
import { schema } from '../db';

const KEY = (userId: string) => `speech.prefs.${userId}`;

const NONE: SpeechPrefs = { voice: null, rate: null, language: null };

/**
 * How each person has replies read to them: voice, speed and language, the same on all their
 * devices. The speech service itself (and its own voice) is the server's, set by those who look
 * after it; this is only what one person prefers within it.
 */
export class SpeechPrefsService {
  constructor(private readonly ctx: Ctx) {}

  async get(userId: string): Promise<SpeechPrefs> {
    const [row] = await this.ctx.db
      .select()
      .from(schema.kv)
      .where(eq(schema.kv.key, KEY(userId)))
      .limit(1);
    const parsed = SpeechPrefs.safeParse(row?.value);
    return parsed.success ? parsed.data : NONE;
  }

  /** Applies the changes, tells the person's devices, and returns what stands now. */
  async set(userId: string, patch: SpeechPrefsSet): Promise<SpeechPrefs> {
    const value = { ...(await this.get(userId)), ...patch };
    await this.ctx.db
      .insert(schema.kv)
      .values({ key: KEY(userId), value })
      .onConflictDoUpdate({ target: schema.kv.key, set: { value } });
    this.ctx.bus.refresh({ scope: 'speech', userId });
    return value;
  }

  /**
   * The voice a reply of a bot is read in: the bot's own, else the person's, else none (the
   * service's own).
   */
  async voiceFor(userId: string, botId?: string | null): Promise<string | undefined> {
    if (botId) {
      const [bot] = await this.ctx.db
        .select({ voice: schema.bots.voice })
        .from(schema.bots)
        .where(eq(schema.bots.id, botId))
        .limit(1);
      if (bot?.voice) return bot.voice;
    }
    return (await this.get(userId)).voice ?? undefined;
  }
}
