import { describe, expect, it } from 'vitest';
import {
  answerElicitation,
  elicitContent,
  elicitQuestions,
  type CardAnswer,
} from '../src/connections/elicit';
import { translator } from '../src/i18n';

const form = {
  message: 'Proje bilgisi gerekiyor',
  requestedSchema: {
    properties: {
      name: { type: 'string', title: 'Proje adı' },
      size: { type: 'integer', title: 'Kişi sayısı', description: 'Ekipteki kişi' },
      public: { type: 'boolean', title: 'Herkese açık mı' },
      region: {
        type: 'string',
        oneOf: [
          { const: 'eu', title: 'Avrupa' },
          { const: 'us', title: 'Amerika' },
        ],
      },
      tags: { type: 'array', items: { enum: ['a', 'b', 'c'] } },
    },
    required: ['name', 'public'],
  },
};

describe('MCP sunucusunun sorusu', () => {
  it('alanları karttaki sorulara çevirir', () => {
    const qs = elicitQuestions(form, ['Evet', 'Hayır']);
    expect(qs.map((q) => [q.key, q.question, q.options, q.required])).toEqual([
      ['name', 'Proje adı', [], true],
      ['size', 'Kişi sayısı — Ekipteki kişi', [], false],
      ['public', 'Herkese açık mı', ['Evet', 'Hayır'], true],
      ['region', 'region', ['Avrupa', 'Amerika'], false],
      ['tags', 'tags', ['a', 'b', 'c'], false],
    ]);
  });

  it('cevapları istenen türde geri verir; zorunlusu boşsa ya da türü tutmazsa reddeder', () => {
    const qs = elicitQuestions(form, ['Evet', 'Hayır']);
    expect(elicitContent(qs, ['LeafBot', '4', 'Hayır', 'Avrupa', 'a, c'])).toEqual({
      name: 'LeafBot',
      size: 4,
      public: false,
      region: 'eu',
      tags: ['a', 'c'],
    });
    expect(elicitContent(qs, ['LeafBot', '', 'Evet', '', ''])).toEqual({ name: 'LeafBot', public: true });
    expect(elicitContent(qs, ['', '', 'Evet'])).toBeNull();
    expect(elicitContent(qs, ['LeafBot', 'dört', 'Evet'])).toBeNull();
    expect(elicitContent(qs, ['LeafBot', '4.5', 'Evet'])).toBeNull();
  });
});

describe('alanı olmayan bir form (sunucunun onay sorusu)', () => {
  const t = translator('tr');
  const approval = { message: 'Taslağı gönder?', requestedSchema: { properties: {} } };
  const asking = (answer: CardAnswer) => {
    const cards: { title: string; items: { question: string; options: string[] }[] }[] = [];
    const ask = async (title: string, items: { question: string; options: string[] }[]) => {
      cards.push({ title, items });
      return answer;
    };
    return { cards, ask };
  };

  it('onaylamadan kabul etmez: karta koyar, yalnızca Onayla ile kabul eder', async () => {
    const yes = asking({ status: 'allowed', answers: [t('tool.approve')] });
    expect(await answerElicitation(approval, 'Gmail', { t, rehearsal: false, ask: yes.ask })).toEqual({
      action: 'accept',
      content: {},
    });
    expect(yes.cards).toEqual([
      {
        title: 'Gmail: Taslağı gönder?',
        items: [{ question: 'Taslağı gönder?', options: ['Onayla', 'Reddet'] }],
      },
    ]);
    const no = asking({ status: 'allowed', answers: [t('tool.reject')] });
    expect(await answerElicitation(approval, 'Gmail', { t, rehearsal: false, ask: no.ask })).toEqual({
      action: 'decline',
    });
    const typed = asking({ status: 'allowed', answers: ['belki'] });
    expect(await answerElicitation(approval, 'Gmail', { t, rehearsal: false, ask: typed.ask })).toEqual({
      action: 'decline',
    });
  });

  it('kart reddedilirse geri çevirir, cevapsız kalırsa ya da prova ise iptal eder', async () => {
    const denied = asking({ status: 'denied', answers: [] });
    expect(await answerElicitation(approval, 'Gmail', { t, rehearsal: false, ask: denied.ask })).toEqual({
      action: 'decline',
    });
    const timedOut = asking({ status: 'expired', answers: [] });
    expect(await answerElicitation(approval, 'Gmail', { t, rehearsal: false, ask: timedOut.ask })).toEqual({
      action: 'cancel',
    });
    const rehearsal = asking({ status: 'allowed', answers: [t('tool.approve')] });
    expect(await answerElicitation(approval, 'Gmail', { t, rehearsal: true, ask: rehearsal.ask })).toEqual({
      action: 'cancel',
    });
    expect(rehearsal.cards).toEqual([]);
  });

  it('mesajı yoksa bağlantının adıyla onay sorar', async () => {
    const a = asking({ status: 'allowed', answers: [t('tool.approve')] });
    await answerElicitation({ message: ' ', requestedSchema: { properties: {} } }, 'Gmail', {
      t,
      rehearsal: false,
      ask: a.ask,
    });
    expect(a.cards[0]!.items[0]!.question).toBe(t('elicit.approval', { name: 'Gmail' }));
  });
});
