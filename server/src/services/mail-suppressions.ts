import { createHmac, timingSafeEqual } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import type { Ctx } from '../context';
import { schema } from '../db';
import { newId } from '../util';
import type { HardBounce } from './bounces';
import type { VaultService } from './vault';

/** Where a recipient's mail program, or a click, posts the opt-out; the token says whose it is. */
export const UNSUBSCRIBE_PATH = '/api/mail/unsubscribe';

export type SuppressionReason = 'bounce' | 'unsubscribe';

/** What a mailing needs to know about its recipients, and the link each gets. */
export interface MailingContext {
  /** The addresses among `addresses` that mail is not to be sent to, and why. */
  blocked(addresses: string[]): Promise<Map<string, SuppressionReason>>;
  /** The address that records the recipient's opt-out; null where this server has no public address. */
  unsubscribeUrl(address: string): string | null;
}

const lower = (a: string) => a.trim().toLowerCase();

/**
 * The list of addresses mail is not sent to again: ones that bounced for good, and ones that asked
 * to stop receiving a sender's mailings. A mailing skips them; a single mail only warns on its card.
 */
export class MailSuppressions {
  constructor(
    private ctx: Ctx,
    private vault: VaultService,
  ) {}

  private mac(data: string): string {
    return createHmac('sha256', this.vault.contentKey())
      .update(`unsubscribe:${data}`)
      .digest('base64url')
      .slice(0, 22);
  }

  /** The token of one recipient of one sender's mailings: signed, so no one can opt another address out. */
  token(scope: string, address: string): string {
    const body = Buffer.from(JSON.stringify([scope, lower(address)])).toString('base64url');
    return `${body}.${this.mac(body)}`;
  }

  /** Who a token is for, or null when it is not one this server made. */
  open(token: string): { scope: string; address: string } | null {
    const [body = '', sig = ''] = token.split('.');
    const want = Buffer.from(this.mac(body));
    const got = Buffer.from(sig);
    if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
    try {
      const [scope, address] = JSON.parse(Buffer.from(body, 'base64url').toString()) as unknown[];
      return typeof scope === 'string' && typeof address === 'string' ? { scope, address } : null;
    } catch {
      return null;
    }
  }

  url(scope: string, address: string): string | null {
    const base = this.ctx.config.publicUrl;
    return base ? `${base.replace(/\/+$/, '')}${UNSUBSCRIBE_PATH}/${this.token(scope, address)}` : null;
  }

  /**
   * The suppressions that apply to a sender's mail to these addresses. A bounce counts only for the
   * sender whose mail it came back to: a notice anyone could send to another inbox ends nothing here.
   */
  async blocked(scope: string, addresses: string[]): Promise<Map<string, SuppressionReason>> {
    const list = [...new Set(addresses.map(lower))];
    const out = new Map<string, SuppressionReason>();
    if (!list.length) return out;
    const rows = await this.ctx.db
      .select()
      .from(schema.mailSuppressions)
      .where(and(inArray(schema.mailSuppressions.address, list), eq(schema.mailSuppressions.scope, scope)));
    // A bounce is the stronger reason: it says the mail would not arrive at all.
    for (const r of rows) if (r.reason === 'bounce' || !out.has(r.address)) out.set(r.address, r.reason);
    return out;
  }

  /** For one sender's mailings: what they check before sending and the link they carry. */
  mailing(scope: string): MailingContext {
    return {
      blocked: (addresses) => this.blocked(scope, addresses),
      unsubscribeUrl: (address) => this.url(scope, address),
    };
  }

  /** Bounces read from one sender's inbox: `scope` is that sender, as `blocked` is asked with. */
  async recordBounces(found: HardBounce[], scope: string): Promise<number> {
    if (!found.length) return 0;
    const rows = await this.ctx.db
      .insert(schema.mailSuppressions)
      .values(
        found.map((b) => ({
          id: newId(),
          address: lower(b.address),
          reason: 'bounce' as const,
          scope,
          detail: `${b.status} ${b.detail}`.trim().slice(0, 400),
        })),
      )
      .onConflictDoNothing()
      .returning({ id: schema.mailSuppressions.id });
    return rows.length;
  }

  /**
   * Lets a sender mail an address its bounce had ended, when the person knows it arrives: a notice
   * can be wrong or made up. An opt-out stays; it is the recipient's own word.
   */
  async liftBounce(scope: string, address: string): Promise<boolean> {
    const rows = await this.ctx.db
      .delete(schema.mailSuppressions)
      .where(
        and(
          eq(schema.mailSuppressions.scope, scope),
          eq(schema.mailSuppressions.address, lower(address)),
          eq(schema.mailSuppressions.reason, 'bounce'),
        ),
      )
      .returning({ id: schema.mailSuppressions.id });
    return rows.length > 0;
  }

  async recordUnsubscribe(scope: string, address: string): Promise<void> {
    await this.ctx.db
      .insert(schema.mailSuppressions)
      .values({ id: newId(), address: lower(address), reason: 'unsubscribe', scope })
      .onConflictDoNothing();
  }
}
