import type { MailDraftCardData, MailDraftEdit, MailDraftRef, MailDraftSend, Message } from '@leafbot/shared';
import { and, eq, sql } from 'drizzle-orm';
import type { Ctx } from '../context';
import { schema } from '../db';
import type { T } from '../i18n';
import { HttpError } from '../util';
import { askRuleFor, blockRuleFor } from './approvals';
import type { Services } from './index';

/** The draft a message's card shows, as the server wrote it there; null when it is no draft's card. */
export function draftRefOf(props: Record<string, unknown>): MailDraftRef | null {
  const d = props.mailDraft as Partial<MailDraftRef> | undefined;
  if (!d || typeof d !== 'object' || typeof d.connectionId !== 'string' || typeof d.draftId !== 'string') {
    return null;
  }
  return d as MailDraftRef;
}

/** The address list as one line, or the given word when there is none. */
const toLine = (to: string[], none: string) => (to.length ? to.join(', ') : none);

/**
 * Mail drafts a bot saved, shown in the conversation as the mail itself, where the person changes
 * and sends it. The card shows whatever the bot's level: a draft goes nowhere until someone sends
 * it, and sending from the card is the person's own step. That step meets what would stop the
 * bot's own send (a block rule, a rule that wants a second person) and is kept in the audit log.
 */
export class MailDraftService {
  /** Cards being sent right now: a second press waits for nothing and is refused. */
  private sending = new Set<string>();

  constructor(
    private ctx: Ctx,
    private services: Services,
  ) {}

  /** The draft cards of a conversation for one draft, as they are stored. */
  private async cardsOf(threadId: string, draftId: string) {
    return this.ctx.db
      .select({ id: schema.messages.id, props: schema.messages.props })
      .from(schema.messages)
      .where(
        and(
          eq(schema.messages.threadId, threadId),
          sql`${schema.messages.props}->'mailDraft'->>'draftId' = ${draftId}`,
        ),
      );
  }

  /**
   * Puts a saved draft's card in the conversation. An earlier card of the same draft folds, so the
   * conversation shows the draft once, as it now is. A draft the bot sent turns its cards to sent.
   */
  async show(opts: {
    threadId: string;
    botId: string;
    turnId: string;
    connectionId: string;
    connection: string;
    draftId: string;
    sent?: boolean;
    t: T;
  }): Promise<void> {
    const { threads } = this.services;
    const earlier = await this.cardsOf(opts.threadId, opts.draftId);
    for (const m of earlier) {
      const ref = draftRefOf(m.props);
      if (!ref || ref.sentAt) continue;
      const next: MailDraftRef = opts.sent
        ? { ...ref, sentAt: new Date().toISOString(), sentBy: null }
        : { ...ref, replaced: true };
      await threads.updateMessage(m.id, { props: { ...m.props, mailDraft: next } });
    }
    // The bot sent it: nothing new to show, and the bot knows what it did.
    if (opts.sent) return;
    const ref: MailDraftRef = { connectionId: opts.connectionId, draftId: opts.draftId };
    await threads.addMessage({
      threadId: opts.threadId,
      role: 'system',
      author: `bot:${opts.botId}`,
      // What a chat app, the phone and the bot's own history read where the card does not show.
      text: opts.t('mailDraft.saved', { name: opts.connection }),
      props: { mailDraft: ref },
      turnId: opts.turnId,
    });
  }

  /** The card's message, and the conversation and draft behind it. */
  private async load(messageId: string) {
    const message = await this.services.threads.message(messageId);
    const ref = draftRefOf(message.props);
    if (!ref) throw new HttpError(404, 'error.notFound');
    const thread = await this.services.threads.row(message.threadId);
    return { message, ref, thread };
  }

  /**
   * Refuses the person a draft they may not act on: in a team conversation it is the one who
   * asked for it, and a connection of one person's is only theirs.
   */
  private async mayAct(
    found: Awaited<ReturnType<MailDraftService['load']>>,
    userId: string | null,
  ): Promise<void> {
    const { message, ref, thread } = found;
    const ok = await this.services.approvals.mayActFor(
      { kind: thread.kind, threadId: thread.id, turnId: message.turnId ?? null, botId: thread.botId },
      userId,
    );
    if (!ok) throw new HttpError(403, 'error.cardNotYours');
    const connection = await this.services.connections.get(ref.connectionId);
    if (connection.userId && userId && connection.userId !== userId) {
      throw new HttpError(403, 'error.cardNotYours');
    }
    const bot = await this.services.bots.get(thread.botId);
    if (bot.archivedAt) throw new HttpError(409, 'error.botArchived');
  }

  /** What the card shows now. */
  async card(messageId: string, userId: string | null): Promise<MailDraftCardData> {
    const found = await this.load(messageId);
    await this.mayAct(found, userId);
    const { ref } = found;
    // Sent or folded: the card shows only that, with no call to the account.
    if (ref.sentAt || ref.replaced) {
      const c = await this.services.connections.get(ref.connectionId);
      return { draft: null, connection: c.name, flagged: [] };
    }
    return this.services.connections.draftCard(ref.connectionId, ref.draftId);
  }

  /** Saves the person's change into the draft. */
  async save(messageId: string, edit: MailDraftEdit, userId: string | null): Promise<MailDraftCardData> {
    const found = await this.load(messageId);
    await this.mayAct(found, userId);
    if (found.ref.sentAt) throw new HttpError(409, 'error.mailDraftSent');
    if (found.ref.replaced) throw new HttpError(409, 'error.mailDraftReplaced');
    return this.services.connections.saveDraft(found.ref.connectionId, found.ref.draftId, edit);
  }

  /** Sends the draft from its card, as the person's own step. */
  async send(messageId: string, how: MailDraftSend, userId: string | null): Promise<Message> {
    const found = await this.load(messageId);
    await this.mayAct(found, userId);
    const { message, ref, thread } = found;
    if (ref.sentAt) throw new HttpError(409, 'error.mailDraftSent');
    if (ref.replaced) throw new HttpError(409, 'error.mailDraftReplaced');
    if (this.sending.has(message.id)) throw new HttpError(409, 'error.mailDraftSending');
    this.sending.add(message.id);
    try {
      const { connections, approvals, threads, audit } = this.services;
      const card = await connections.draftCard(ref.connectionId, ref.draftId);
      if (!card.draft) throw new HttpError(409, 'error.mailDraftGone');
      // The rules that would stop the bot's own send stop this one too.
      const tool = await connections.sendToolName(ref.connectionId);
      if (tool) {
        const rules = await approvals.rules(thread.botId);
        const input = {
          draftId: ref.draftId,
          to: card.draft.to,
          cc: card.draft.cc,
          bcc: card.draft.bcc,
          subject: card.draft.subject,
        };
        const blocked = blockRuleFor(rules, tool, input);
        if (blocked) throw new HttpError(403, 'error.mailDraftBlocked', { rule: blocked.pattern });
        // A step that wants two people's yes goes by the bot's card, where the second one gives it.
        const asked = askRuleFor(rules, tool, input);
        if (asked?.secondPerson) throw new HttpError(403, 'error.mailDraftSecond', { rule: asked.pattern });
      }
      const sent = await connections.sendDraft(ref.connectionId, ref.draftId, how);
      const sentAt = new Date().toISOString();
      await threads.updateMessage(message.id, {
        props: { ...message.props, mailDraft: { ...ref, sentAt, sentBy: userId } satisfies MailDraftRef },
      });
      await audit.record(userId ? `user:${userId}` : null, 'connection.mailSent', ref.connectionId, {
        name: card.connection,
      });
      // The bot reads at its next turn that the draft went, so it does not send it again.
      const t = await this.services.settings.translator();
      await threads.addMessage({
        threadId: thread.id,
        role: 'assistant',
        author: `bot:${thread.botId}`,
        text: [
          t('mailDraft.sentFromCard', {
            subject: card.draft.subject || t('mailDraft.noSubject'),
            to: toLine([...card.draft.to, ...card.draft.cc, ...card.draft.bcc], t('mailDraft.noRecipient')),
          }),
          // Recipients the server turned away did not get it: the person and the bot are told.
          ...(sent.rejected?.length ? [t('mailDraft.rejected', { list: sent.rejected.join(', ') })] : []),
        ].join(' '),
        props: { mailDraftNote: message.id },
      });
      return threads.message(message.id);
    } finally {
      this.sending.delete(message.id);
    }
  }
}
