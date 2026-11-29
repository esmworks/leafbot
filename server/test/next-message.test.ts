import type { Thread } from '@leafbot/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { schema } from '../src/db';
import { cleanSuggestion, saysWhatsNext } from '../src/services/next-message';
import { testServer, type TestServer } from './helpers';

describe('önerilen sonraki mesaj', () => {
  let t: TestServer;
  beforeEach(async () => {
    t = await testServer();
    await t.api('PATCH', '/api/settings', { nextMessage: true });
  });
  afterEach(() => t.dispose());

  const main = async (botId: string) => (await t.api<Thread>('GET', `/api/bots/${botId}/main-thread`)).body;
  /** The suggestion's own prompt, in the server's language (Turkish in tests). */
  const isSuggestion = (system: string) => system.includes('büyük olasılıkla göndereceği');
  const asked = () => t.engine.completions.filter((r) => isSuggestion(r.system));
  const settle = async () => {
    await t.services.turns.idle();
    await t.services.nextMessage.idle();
  };

  it('cevaptan sonra kişinin gönderebileceği kısa mesajı cevabın üstüne yazar', async () => {
    t.engine.completer = (req) => (isSuggestion(req.system) ? '"Evet, devam et."' : '{"operations":[]}');
    const bot = await t.bot();
    const thread = await main(bot.id);
    await t.send(thread.id, 'raporun ilk bölümünü yaz');
    await settle();
    const reply = (await t.messages(thread.id)).findLast((m) => m.role === 'assistant');
    expect(reply?.props.nextMessage).toBe('Evet, devam et.');
    expect(asked()).toHaveLength(1);
    expect(asked()[0]!.user).toContain('raporun ilk bölümünü yaz');
    // What it cost is kept, for the usage page and the spending limits.
    const calls = await t.db.db.select().from(schema.backgroundCalls);
    expect(calls.filter((c) => c.kind === 'nextMessage')).toMatchObject([{ botId: bot.id, costUsd: 0.001 }]);
  });

  it('model öneri bulamayınca bir şey yazmaz; ayar kapalıyken modele sorulmaz', async () => {
    t.engine.completer = (req) => (isSuggestion(req.system) ? '-' : '{"operations":[]}');
    const bot = await t.bot();
    const thread = await main(bot.id);
    await t.send(thread.id, 'merhaba');
    await settle();
    expect((await t.messages(thread.id)).some((m) => 'nextMessage' in m.props)).toBe(false);
    expect(asked()).toHaveLength(1);

    await t.api('PATCH', '/api/settings', { nextMessage: false });
    await t.send(thread.id, 'bir daha');
    await settle();
    expect(asked()).toHaveLength(1);
  });

  it('botun kendi hızlı cevapları varken öneri istenmez', async () => {
    const bot = await t.bot();
    const thread = await main(bot.id);
    await t.send(thread.id, '[araç:quick_replies {"options":["Evet","Hayır"]}]');
    await settle();
    expect(asked()).toHaveLength(0);
  });

  it('hızlı cevaplar ya da cevaplanmamış iş teklifi varken sonraki adım zaten söylenmiştir', () => {
    expect(saysWhatsNext({ quickReplies: ['Evet'] })).toBe(true);
    expect(saysWhatsNext({ kind: 'offer', task: 'Fiyatları karşılaştır' })).toBe(true);
    expect(saysWhatsNext({ kind: 'offer', task: 'Fiyatları karşılaştır', answer: 'declined' })).toBe(false);
    expect(saysWhatsNext({})).toBe(false);
  });

  it('modelin cevabından gönderilecek tek satırı çıkarır', () => {
    expect(cleanSuggestion('"Tabloyu da ekle."\nAçıklama')).toBe('Tabloyu da ekle.');
    expect(cleanSuggestion('Mesaj: Devam et')).toBe('Devam et');
    expect(cleanSuggestion('-')).toBeNull();
    expect(cleanSuggestion('   ')).toBeNull();
    expect(cleanSuggestion('x'.repeat(300))).toBeNull();
    expect(cleanSuggestion('{"operations":[]}')).toBeNull();
  });
});
