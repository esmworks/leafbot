import type { Message } from '@leafbot/shared';
import { and, eq, sql } from 'drizzle-orm';
import type { Ctx } from '../context';
import { schema } from '../db';
import { HttpError } from '../util';
import type { Services } from './index';

/**
 * Work offer cards: a piece of follow-up work a bot proposed after answering, which the person
 * accepts (its task goes as their own message) or turns down. New offers come as the suggested
 * next message in the message box (see next-message.ts), from the same call; the cards already in
 * conversations can still be answered.
 */
export class OfferService {
  constructor(
    private ctx: Ctx,
    private services: Services,
  ) {}

  /**
   * The person's answer on an offer card: taken sends its task as their message in the same
   * conversation; turned down only marks the card. An offer is answered once.
   */
  async answer(messageId: string, take: boolean, userId: string): Promise<Message> {
    const m = await this.services.threads.message(messageId);
    if (m.props.kind !== 'offer' || typeof m.props.task !== 'string')
      throw new HttpError(400, 'error.notOffer');
    if (m.props.answer) throw new HttpError(409, 'error.offerAnswered');
    const answer = take ? 'taken' : 'declined';
    // Taken in one step with the check, so two answers at once (a double press, two devices) do
    // not both get through and send the task twice.
    const claimed = await this.ctx.db
      .update(schema.messages)
      .set({ props: sql`${schema.messages.props} || ${JSON.stringify({ answer })}::jsonb` })
      .where(and(eq(schema.messages.id, m.id), sql`${schema.messages.props}->>'answer' is null`))
      .returning({ id: schema.messages.id });
    if (!claimed.length) throw new HttpError(409, 'error.offerAnswered');
    // Through the usual path too, so the app hears of the answer.
    await this.services.threads.mergeProps(m.id, { answer });
    if (take) await this.services.inbox.send(m.threadId, { text: m.props.task, userId });
    return this.services.threads.message(m.id);
  }
}
