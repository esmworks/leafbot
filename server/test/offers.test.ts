import type { Message, Thread } from '@leafbot/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { testServer, type TestServer } from './helpers';

describe('work offer cards', () => {
  let t: TestServer;
  beforeEach(async () => {
    t = await testServer();
  });
  afterEach(() => t.dispose());

  const TASK = 'Bu fatura için bir itiraz e-postası taslağı hazırla, gönderme.';
  const thread = async (botId: string) =>
    (await t.api<Thread>('POST', `/api/bots/${botId}/threads`, {})).body;
  const settle = async () => {
    await t.services.turns.idle();
    await t.services.nextMessage.idle();
  };
  /** A card as the offers wrote them before the suggested next message took their place. */
  const card = async (threadId: string, botId: string) =>
    (
      await t.services.threads.addMessage({
        threadId,
        role: 'system',
        author: `bot:${botId}`,
        text: 'Faturayı itiraz e-postası taslağına çevireyim mi?',
        props: { kind: 'offer', task: TASK },
      })
    ).message;

  it('a turn no longer leaves an offer card; the next step comes as the suggested message', async () => {
    await t.api('PATCH', '/api/settings', { nextMessage: true });
    const bot = await t.bot();
    const th = await thread(bot.id);
    await t.send(th.id, 'geçen ayın faturasında bir yanlışlık var');
    await settle();
    const msgs = await t.messages(th.id);
    expect(msgs.some((m) => m.props.kind === 'offer')).toBe(false);
    expect(msgs.findLast((m) => m.role === 'assistant')?.props.nextMessage).toBe('Evet, devam et');
  });

  it('taking a card from before sends the task as the person, and it is answered once', async () => {
    const bot = await t.bot();
    const th = await thread(bot.id);
    const offer = await card(th.id, bot.id);
    const taken = await t.api<Message>('POST', `/api/messages/${offer.id}/offer`, { take: true });
    expect(taken.body.props.answer).toBe('taken');
    await settle();
    const msgs = await t.messages(th.id);
    expect(msgs.some((m) => m.role === 'user' && m.text === TASK)).toBe(true);
    expect((await t.api('POST', `/api/messages/${offer.id}/offer`, { take: false })).status).toBe(409);
  });

  it('two answers at once: one gets through, and the task is sent once', async () => {
    const bot = await t.bot();
    const th = await thread(bot.id);
    const offer = await card(th.id, bot.id);
    // Both start before either has written its answer.
    const answers = await Promise.allSettled([
      t.services.offers.answer(offer.id, true, 'owner'),
      t.services.offers.answer(offer.id, true, 'owner'),
    ]);
    expect(answers.map((a) => a.status).sort()).toEqual(['fulfilled', 'rejected']);
    await settle();
    const sent = (await t.messages(th.id)).filter((m) => m.role === 'user' && m.text === TASK);
    expect(sent).toHaveLength(1);
  });

  it('turning a card down only marks it', async () => {
    const bot = await t.bot();
    const th = await thread(bot.id);
    const offer = await card(th.id, bot.id);
    const before = (await t.messages(th.id)).length;
    const declined = await t.api<Message>('POST', `/api/messages/${offer.id}/offer`, { take: false });
    expect(declined.body.props.answer).toBe('declined');
    await settle();
    expect((await t.messages(th.id)).length).toBe(before);
  });
});
