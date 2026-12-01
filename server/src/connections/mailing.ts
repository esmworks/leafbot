import type { MailingContext } from '../services/mail-suppressions';
import { escapeHtml, htmlFromText, textFromHtml } from './gmail-mime';

/**
 * One mail to many people sent as a mailing: each recipient gets a copy of their own (so no one
 * sees another's address), carrying the headers mail programs use for a one-click unsubscribe and a
 * visible link. Addresses that bounced for good or asked to stop are skipped, and the answer says so.
 */

/** A refusal before anything is sent; the tool turns it into "Nothing was done". */
export class MailingRefused extends Error {}

/** The most recipients one mailing goes to: more is surely a mistake. */
export const MAX_MAILING = 100;

/** How a mail tool's input describes the choice to the bot. */
export const separateCopiesSchema = {
  type: 'boolean',
  description:
    'For one mailing to many people (not a conversation): every address in `to` gets a copy of its own, so no one sees the others, with a link and headers to unsubscribe. Addresses that bounced for good or opted out are skipped. Give no cc, bcc or reply fields with it. Defaults to false.',
};

/** What a mailing may not be combined with, as issues for a schema's refinement. */
export function mailingIssues(m: {
  separateCopies?: boolean;
  to?: string[];
  cc?: string[];
  bcc?: string[];
  reply?: boolean;
}): string[] {
  if (!m.separateCopies) return [];
  const out: string[] = [];
  if (m.cc?.length || m.bcc?.length) out.push('separateCopies puts everyone in to; give no cc or bcc');
  if (m.reply) out.push('a mailing is not part of a conversation: give no reply fields');
  if ((m.to?.length ?? 0) < 2) out.push('separateCopies is for two or more recipients in to');
  return out;
}

/** The headers (RFC 8058) that give a mail program an unsubscribe button. */
export function unsubscribeHeaders(url: string): Record<string, string> {
  return { 'List-Unsubscribe': `<${url}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' };
}

/** The body with the line that opts the recipient out at its end, in both versions. */
export function withUnsubscribe(
  body: { text?: string; html?: string },
  url: string,
): { text: string; html: string } {
  const html = body.html ?? htmlFromText(body.text ?? '');
  const text = body.text ?? (body.html !== undefined ? textFromHtml(body.html) : '');
  return {
    text: `${text}\n\n-- \nTo stop receiving these mails: ${url}`,
    html: `${html}<br><br><div style="font-size:12px;color:#666">To stop receiving these mails, <a href="${escapeHtml(url)}">unsubscribe</a>.</div>`,
  };
}

export interface CopyResult {
  address: string;
  sent: boolean;
  id?: string | null;
  error?: string;
}

/**
 * Sends `send` once per recipient. `send` gets the recipient and their unsubscribe link, and gives
 * back the id of what it sent. A copy that fails does not stop the rest, and one that was never
 * tried because the run was stopped is named, so the answer says exactly who got the mail.
 */
export async function sendMailing(opts: {
  to: string[];
  mailing: MailingContext | undefined;
  signal?: AbortSignal;
  send(address: string, unsubscribeUrl: string): Promise<{ id?: string | null }>;
  /** What a failure of one copy says; an error that should stop everything is thrown by `send`. */
  describe(err: unknown): string;
}): Promise<Record<string, unknown>> {
  if (!opts.mailing) throw new MailingRefused('separate copies are not available for this account');
  const seen = new Set<string>();
  const to = opts.to.filter((a) => !seen.has(a.toLowerCase()) && !!seen.add(a.toLowerCase()));
  if (to.length < 2)
    throw new MailingRefused('separateCopies is for a mail to two or more different recipients');
  if (to.length > MAX_MAILING)
    throw new MailingRefused(`a mailing goes to at most ${MAX_MAILING} recipients`);
  if (!opts.mailing.unsubscribeUrl(to[0]!)) {
    throw new MailingRefused(
      'a mailing needs a way to unsubscribe, and this server has no public address to put in it (set LEAFBOT_PUBLIC_URL)',
    );
  }
  const blocked = await opts.mailing.blocked(to);
  const skipped = to
    .filter((a) => blocked.has(a.toLowerCase()))
    .map((address) => ({ address, reason: blocked.get(address.toLowerCase())! }));
  const results: CopyResult[] = [];
  for (const address of to) {
    if (blocked.has(address.toLowerCase())) continue;
    if (opts.signal?.aborted) {
      results.push({ address, sent: false, error: 'stopped before this copy was sent' });
      continue;
    }
    try {
      const sent = await opts.send(address, opts.mailing.unsubscribeUrl(address)!);
      results.push({ address, sent: true, id: sent.id ?? null });
    } catch (err) {
      results.push({ address, sent: false, error: opts.describe(err) });
    }
  }
  const sentTo = results.filter((r) => r.sent);
  if (!sentTo.length && !results.length) {
    throw new MailingRefused(
      `every recipient is on the list of addresses not to mail again (${skipped.map((s) => `${s.address}: ${s.reason}`).join(', ')})`,
    );
  }
  return {
    sent: sentTo.length > 0,
    mailing: true,
    copies: sentTo.length,
    results,
    ...(skipped.length && {
      skipped,
      note: 'Skipped on purpose: an address that bounced for good, or asked to stop receiving these mails, is not mailed again.',
    }),
  };
}
