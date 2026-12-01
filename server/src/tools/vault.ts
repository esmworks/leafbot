import type { Bot, PaymentCard } from '@leafbot/shared';
import { z } from 'zod';
import type { AppTool } from '../engine/types';
import type { T } from '../i18n';
import type { TurnRow } from '../runtime/turns';
import type { Services } from '../services';
import { managesServer } from '../services/access';
import { askPerson, type Define } from './index';

/** The contact parts a bot may change, by the names the form tool uses, and where each is kept. */
const FIELDS = {
  given_name: 'givenName',
  family_name: 'familyName',
  email: 'email',
  phone: 'phone',
  organization: 'organization',
  address1: 'address1',
  address2: 'address2',
  city: 'city',
  region: 'region',
  postal_code: 'postalCode',
  country: 'country',
} as const;
type Field = keyof typeof FIELDS;

const fieldShape = Object.fromEntries(
  Object.keys(FIELDS).map((k) => [k, z.string().trim().max(300).optional()]),
) as Record<Field, z.ZodOptional<z.ZodString>>;

/**
 * Tools to read what the vault keeps for the bot (never a secret) and to change a record. A change
 * always goes through a card the person answers, never silently; what the bot may change is small:
 * a login's username, a card's expiry date, the parts of the contact details. A password is
 * changed from the page it was typed into (`browser_save_password`); the person's own note on a
 * record, the bots it is open to and the sites it is agreed on are the person's alone.
 */
export function vaultTools(opts: {
  def: Define;
  services: Services;
  bot: Bot;
  thread: { id: string };
  turn: Pick<TurnRow, 'id'>;
  /** Whom the turn works for; the tools are only given in a person's own conversation. */
  own: string;
  /** The person started this turn and is here to answer. */
  attended: boolean;
  signal: AbortSignal;
  unattended?: number;
  t: T;
}): AppTool[] {
  const { def, services: s, bot, thread, turn, own, attended, signal, unattended, t } = opts;
  const mayUse = (botIds: string[] | null) => !botIds || botIds.includes(bot.id);
  const cardName = (c: Pick<PaymentCard, 'label' | 'brand' | 'last4'>) =>
    `${c.label ? `${c.label} · ` : ''}${t(`browser.cardBrand.${c.brand}`)} •••• ${c.last4}`;
  const noted = (line: string, note?: string) =>
    note ? `${line} (${t('browser.recordNote', { note })})` : line;

  /** Shows the person what would change; null when they pressed the approve button, else why not. */
  const confirm = async (question: string, context: string) => {
    const approve = t('tool.approve');
    const r = await askPerson(s, {
      bot,
      thread,
      turn,
      signal,
      timeoutMs: unattended,
      toolName: 'vault_update',
      title: t('tool.vaultTitle', { bot: bot.name }),
      items: [{ question, context, options: [approve, t('tool.reject')] }],
    });
    if (r.timedOut) return t('tool.questionTimedOut');
    if (r.status === 'expired') return t('tool.questionExpired');
    if (r.status !== 'allowed' || r.answers[0] !== approve) return t('tool.vaultRefused');
    return null;
  };

  return [
    def(
      'vault_list',
      {},
      async () => {
        const logins = (await s.vault.list(own)).filter((l) => mayUse(l.botIds));
        const cards = (await s.cards.list(own)).filter((c) => mayUse(c.botIds));
        const contacts = (await s.contacts.list(own)).filter((c) => mayUse(c.botIds));
        if (!logins.length && !cards.length && !contacts.length) return t('tool.vaultNone');
        return [
          ...logins.map((l) =>
            noted(`- login ${l.id}: ${l.site}${l.username ? ` · ${l.username}` : ''}`, l.note),
          ),
          ...cards.map((c) => {
            const expiry = `${String(c.expMonth).padStart(2, '0')}/${c.expYear}`;
            const problem = c.problem
              ? ` [${t('browser.cardProblem', {
                  reason: t(`browser.cardProblemReason.${c.problem.reason}`),
                  site: c.problem.site,
                })}]`
              : '';
            return noted(`- card ${c.id}: ${cardName(c)} · ${expiry}${problem}`, c.note);
          }),
          // Only which parts are filled: the values are typed into forms by the server.
          ...contacts.map((c) => {
            const parts = (Object.keys(FIELDS) as Field[]).filter((k) => c[FIELDS[k]]);
            return noted(
              `- contact ${c.id}: ${c.label || t('browser.contactUnnamed')} · ${parts.join(', ')}`,
              c.note,
            );
          }),
        ].join('\n');
      },
      'read',
    ),
    def(
      'vault_update',
      {
        kind: z.enum(['login', 'card', 'contact']),
        id: z.string().max(100).describe('the id vault_list gave for the record'),
        username: z.string().trim().max(500).optional().describe('login: the new username'),
        exp_month: z.number().int().min(1).max(12).optional().describe('card: the new expiry month'),
        exp_year: z.number().int().min(2000).max(2100).optional().describe('card: the new expiry year'),
        fields: z
          .object(fieldShape)
          .optional()
          .describe('contact: the parts to change; email and phone replace the main one'),
      },
      async (a) => {
        if (!attended) return t('tool.vaultUnattended');
        // A team's record is changed only by those who look after the server, as in the vault's screen.
        const mayTeam = managesServer((await s.access.viewerOf(own)).role);
        if (a.kind === 'login') {
          if (a.username === undefined) return t('tool.vaultNoChange');
          const l = (await s.vault.list(own)).find((x) => x.id === a.id && mayUse(x.botIds));
          if (!l || (!l.userId && !mayTeam)) return t('tool.vaultNotFound');
          if (a.username === l.username) return t('tool.vaultNoChange');
          const no = await confirm(
            t('tool.vaultLogin', { bot: bot.name, site: l.site, username: l.username || '-' }),
            t('tool.vaultChange', { part: t('tool.vaultPart.username'), value: a.username || '-' }),
          );
          if (no) return no;
          await s.vault.update(l.id, { username: a.username });
          return t('tool.vaultUpdated', { name: `${l.site} · ${a.username || '-'}` });
        }
        if (a.kind === 'card') {
          if (a.exp_month === undefined && a.exp_year === undefined) return t('tool.vaultNoChange');
          const c = (await s.cards.list(own)).find((x) => x.id === a.id && mayUse(x.botIds));
          if (!c || (!c.userId && !mayTeam)) return t('tool.vaultNotFound');
          const month = a.exp_month ?? c.expMonth;
          const year = a.exp_year ?? c.expYear;
          if (month === c.expMonth && year === c.expYear) return t('tool.vaultNoChange');
          const no = await confirm(
            t('tool.vaultCard', { bot: bot.name, card: cardName(c) }),
            t('tool.vaultChange', {
              part: t('tool.vaultPart.expiry'),
              value: `${String(month).padStart(2, '0')}/${year}`,
            }),
          );
          if (no) return no;
          await s.cards.update(c.id, { expMonth: month, expYear: year });
          return t('tool.vaultUpdated', { name: cardName(c) });
        }
        const given = (Object.entries(a.fields ?? {}) as [Field, string | undefined][]).filter(
          (e): e is [Field, string] => e[1] !== undefined,
        );
        if (!given.length) return t('tool.vaultNoChange');
        const c = (await s.contacts.list(own)).find((x) => x.id === a.id && mayUse(x.botIds));
        if (!c || (!c.userId && !mayTeam)) return t('tool.vaultNotFound');
        const name = c.label || t('browser.contactUnnamed');
        // The new values are the ones the bot gave, so showing them tells it nothing; the values
        // being replaced are not shown, since the card's text becomes part of the conversation.
        const no = await confirm(
          t('tool.vaultContact', { bot: bot.name, contact: name }),
          given
            .map(([k, v]) => t('tool.vaultChange', { part: t(`browser.contactPart.${k}`), value: v || '-' }))
            .join('\n'),
        );
        if (no) return no;
        await s.contacts.update(c.id, Object.fromEntries(given.map(([k, v]) => [FIELDS[k], v])));
        return t('tool.vaultUpdated', { name });
      },
      'internal',
    ),
  ];
}
