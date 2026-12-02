import type { Approval, ContactDetails, PaymentCard, Thread, VaultLogin } from '@leafbot/shared';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { schema } from '../src/db';
import { testServer, waitFor, type TestServer } from './helpers';

// Made-up values for the tests; no real person's.
const PASSWORD = 'cok-gizli-parola-91';
const CARD = '4242424242424242';
const ADDRESS = 'Deneme Sokak No 1';

describe('kasa kayıtları: not, bot güncellemesi, çoklu adres', () => {
  let t: TestServer;
  beforeEach(async () => {
    t = await testServer();
  });
  afterEach(() => t.dispose());

  const main = async (botId: string) => (await t.api<Thread>('GET', `/api/bots/${botId}/main-thread`)).body;
  const pending = () =>
    waitFor(async () => (await t.api<Approval[]>('GET', '/api/approvals?status=pending')).body[0]);
  const last = async (threadId: string) => (await t.messages(threadId)).at(-1)!.text;
  const call = async (threadId: string, tool: string, input: unknown) => {
    await t.send(threadId, `[araç:${tool} ${JSON.stringify(input)}]`);
    await t.services.turns.idle();
    return last(threadId);
  };
  /** The turn runs on; the card is answered with its button, then the turn's last line is read. */
  const callAndAnswer = async (threadId: string, tool: string, input: unknown, pick: number) => {
    await t.send(threadId, `[araç:${tool} ${JSON.stringify(input)}]`);
    const card = await pending();
    const q = (card.input.questions as { options: string[] }[])[0]!;
    await t.api('POST', `/api/approvals/${card.id}`, { decision: 'allow', answer: q.options[pick] });
    await t.services.turns.idle();
    return { card, text: await last(threadId) };
  };

  it('kayıtlara yazılan not uygulamaya döner ve düzenlenir', async () => {
    const login = await t.api<VaultLogin>('POST', '/api/vault', {
      site: 'shop.example',
      username: 'is@shop.example',
      password: PASSWORD,
      note: 'Yalnız iş hesabı için',
    });
    expect(login.body.note).toBe('Yalnız iş hesabı için');
    const edited = await t.api<VaultLogin>('PATCH', `/api/vault/${login.body.id}`, { note: '  ' });
    expect(edited.body.note).toBe('');
    // A new password saved for the same login keeps the note when none is sent.
    await t.api('PATCH', `/api/vault/${login.body.id}`, { note: 'İş' });
    const again = await t.api<VaultLogin>('POST', '/api/vault', {
      site: 'shop.example',
      username: 'is@shop.example',
      password: 'baska-parola-12',
    });
    expect(again.body.note).toBe('İş');

    const card = await t.api<PaymentCard>('POST', '/api/cards', {
      number: CARD,
      expMonth: 12,
      expYear: 2099,
      note: '100 €’nun altındaki alışverişler için',
    });
    expect(card.body.note).toContain('100');
    const contact = await t.api<ContactDetails>('POST', '/api/contacts', {
      label: 'Ev',
      address1: ADDRESS,
      note: 'Yalnız teslimat için',
    });
    expect(contact.body.note).toBe('Yalnız teslimat için');
    expect(
      (await t.api<ContactDetails>('PATCH', `/api/contacts/${contact.body.id}`, { note: '' })).body.note,
    ).toBe('');
    expect((await t.api('PATCH', `/api/vault/${login.body.id}`, { note: 'x'.repeat(501) })).status).toBe(400);
  });

  it('bir kişide birden çok e-posta ve telefon tutulur; biri ana adrestir ve eski kayıt kaybolmadan okunur', async () => {
    const made = await t.api<ContactDetails>('POST', '/api/contacts', {
      label: 'Ev',
      emails: ['ana@ornek.test', 'is@ornek.test', 'ANA@ornek.test'],
      phones: ['+90 555 000 00 00', '+90 555 111 11 11'],
    });
    expect(made.status).toBe(200);
    // The main one is the first; a repeat in another case is one address.
    expect(made.body).toMatchObject({
      email: 'ana@ornek.test',
      emails: ['ana@ornek.test', 'is@ornek.test'],
      phone: '+90 555 000 00 00',
      phones: ['+90 555 000 00 00', '+90 555 111 11 11'],
    });

    // A form that knows one email only (an older client) replaces the main one and loses nothing.
    const old = await t.api<ContactDetails>('PATCH', `/api/contacts/${made.body.id}`, {
      email: 'yeni@ornek.test',
      phone: '+90 555 000 00 00',
    });
    expect(old.body.emails).toEqual(['yeni@ornek.test', 'is@ornek.test']);
    expect(old.body.phones).toEqual(['+90 555 000 00 00', '+90 555 111 11 11']);

    // A list replaces the whole list; another main one is the first.
    const swapped = await t.api<ContactDetails>('PATCH', `/api/contacts/${made.body.id}`, {
      emails: ['is@ornek.test', 'yeni@ornek.test'],
    });
    expect(swapped.body).toMatchObject({
      email: 'is@ornek.test',
      emails: ['is@ornek.test', 'yeni@ornek.test'],
    });
    // Taking the main one out promotes the next.
    const fewer = await t.api<ContactDetails>('PATCH', `/api/contacts/${made.body.id}`, {
      emails: ['yeni@ornek.test'],
      phones: [],
    });
    expect(fewer.body).toMatchObject({ email: 'yeni@ornek.test', phone: '', phones: [] });
    // Only phones and emails left empty is nothing to fill.
    expect((await t.api('PATCH', `/api/contacts/${made.body.id}`, { emails: [], phones: [] })).status).toBe(
      400,
    );
    expect((await t.api('POST', '/api/contacts', { emails: ['olmaz'] })).status).toBe(400);
    expect((await t.api('POST', '/api/contacts', { emails: ['a@ornek.test'] })).status).toBe(200);

    // A record sealed when there was one email and one phone reads as before, with them as the main ones.
    const id = made.body.id;
    const [row] = await t.db.db.select().from(schema.contactDetails).where(eq(schema.contactDetails.id, id));
    const legacy = t.services.vault.seal(
      JSON.stringify({ givenName: 'Ayşe', email: 'eski@ornek.test', phone: '+90 555 222 22 22' }),
      ['contact_details.secret', id],
    );
    expect(row!.secret).not.toBe(legacy);
    await t.db.db
      .update(schema.contactDetails)
      .set({ secret: legacy })
      .where(eq(schema.contactDetails.id, id));
    const read = (await t.api<ContactDetails[]>('GET', '/api/contacts')).body.find((c) => c.id === id)!;
    expect(read).toMatchObject({
      givenName: 'Ayşe',
      email: 'eski@ornek.test',
      emails: ['eski@ornek.test'],
      phone: '+90 555 222 22 22',
      phones: ['+90 555 222 22 22'],
    });
  });

  it('bot kasayı değerler olmadan listeler; kullanıcının notu parantez içinde görünür', async () => {
    const bot = await t.bot({ name: 'Kasa' });
    const thread = await main(bot.id);
    expect(await call(thread.id, 'vault_list', {})).toContain('kayıt yok');
    await t.api('POST', '/api/vault', {
      site: 'shop.example',
      username: 'is@shop.example',
      password: PASSWORD,
      note: 'Yalnız iş hesabı için',
    });
    await t.api('POST', '/api/cards', {
      label: 'Maaş',
      number: CARD,
      cvc: '123',
      expMonth: 12,
      expYear: 2099,
      note: '100 € altı',
    });
    await t.api('POST', '/api/contacts', { label: 'Ev', address1: ADDRESS, email: 'ayse@ornek.test' });
    // A login kept for another bot is not listed.
    const other = await t.bot({ name: 'Başka' });
    await t.api('POST', '/api/vault', {
      site: 'gizli.example',
      username: 'x',
      password: PASSWORD,
      botIds: [other.id],
    });
    const out = await call(thread.id, 'vault_list', {});
    expect(out).toContain('shop.example · is@shop.example (ne zaman kullanılacağı: Yalnız iş hesabı için)');
    expect(out).toContain('•••• 4242');
    expect(out).toContain('100 € altı');
    expect(out).toContain('address1');
    expect(out).not.toContain('gizli.example');
    for (const secret of [PASSWORD, CARD, ADDRESS, 'ayse@ornek.test']) expect(out).not.toContain(secret);
    // The security code on its own: the records' ids, listed too, may hold those digits.
    expect(out).not.toMatch(/\b123\b/);
  });

  it('bot kaydı yalnız kullanıcı onaylarsa değiştirir; kart neyin değişeceğini gösterir', async () => {
    const bot = await t.bot({ name: 'Güncelleyen' });
    const thread = await main(bot.id);
    const card = await t.api<PaymentCard>('POST', '/api/cards', { number: CARD, expMonth: 1, expYear: 2099 });
    const contact = await t.api<ContactDetails>('POST', '/api/contacts', {
      label: 'Ev',
      address1: ADDRESS,
      email: 'ayse@ornek.test',
      emails: ['ayse@ornek.test', 'is@ornek.test'],
    });
    const login = await t.api<VaultLogin>('POST', '/api/vault', {
      site: 'shop.example',
      username: 'eski',
      password: PASSWORD,
      note: 'İş',
    });

    // Refused: nothing changes, and the card said what would.
    const refused = await callAndAnswer(
      thread.id,
      'vault_update',
      { kind: 'contact', id: contact.body.id, fields: { address1: 'Yeni Sokak 9', city: 'Ankara' } },
      1,
    );
    expect(refused.text).toContain('onaylamadı');
    const q = (refused.card.input.questions as { question: string; context: string }[])[0]!;
    expect(q.context).toContain('Yeni Sokak 9');
    expect(q.context).toContain('Ankara');
    // What is replaced is not written into the conversation.
    expect(JSON.stringify([q, await t.messages(thread.id)])).not.toContain(ADDRESS);
    expect((await t.api<ContactDetails[]>('GET', '/api/contacts')).body[0]!.address1).toBe(ADDRESS);

    // Approved: the new values land; the main email replaced, the other one kept; the note stays.
    const ok = await callAndAnswer(
      thread.id,
      'vault_update',
      {
        kind: 'contact',
        id: contact.body.id,
        fields: { address1: 'Yeni Sokak 9', email: 'yeni@ornek.test' },
      },
      0,
    );
    expect(ok.text).toContain('güncellendi');
    const now = (await t.api<ContactDetails[]>('GET', '/api/contacts')).body[0]!;
    expect(now).toMatchObject({ address1: 'Yeni Sokak 9', emails: ['yeni@ornek.test', 'is@ornek.test'] });

    // A card's expiry and a login's username, each behind its own card.
    expect(
      (await callAndAnswer(thread.id, 'vault_update', { kind: 'card', id: card.body.id, exp_year: 2100 }, 0))
        .text,
    ).toContain('güncellendi');
    expect((await t.api<PaymentCard[]>('GET', '/api/cards')).body[0]).toMatchObject({
      expMonth: 1,
      expYear: 2100,
    });
    const renamed = await callAndAnswer(
      thread.id,
      'vault_update',
      { kind: 'login', id: login.body.id, username: 'yeni' },
      0,
    );
    expect(renamed.text).toContain('güncellendi');
    expect((await t.api<VaultLogin[]>('GET', '/api/vault')).body[0]).toMatchObject({
      username: 'yeni',
      note: 'İş',
    });

    // The bot cannot change what is the person's: the note, the bots, a password, the site.
    const before = JSON.stringify((await t.api<VaultLogin[]>('GET', '/api/vault')).body);
    const extra = await call(thread.id, 'vault_update', {
      kind: 'login',
      id: login.body.id,
      note: 'Her yerde kullan',
      site: 'baska.example',
      password: 'x-parola-12',
    });
    expect(extra).toContain('Değişecek bir şey yok');
    expect(JSON.stringify((await t.api<VaultLogin[]>('GET', '/api/vault')).body)).toBe(before);
    expect((await t.api<Approval[]>('GET', '/api/approvals?status=pending')).body).toEqual([]);
    // An id that is not there says no more than that.
    expect(await call(thread.id, 'vault_update', { kind: 'card', id: 'yok', exp_year: 2100 })).toContain(
      'kayıt yok',
    );
  });

  it('formda ana adres varsayılandır; sıradaki adres ya da numara sırasıyla istenir', async () => {
    const { pick } = await import('../src/services/contact-details');
    const c = { email: 'a@x.test', moreEmails: ['b@x.test'], phone: '1', morePhones: [] };
    expect(pick(c, 'email')).toBe('a@x.test');
    expect(pick(c, 'email', 1)).toBe('b@x.test');
    expect(pick(c, 'phone', 1)).toBe('');
  });

  it('yöneticinin kartı kullanıcıda kalır: bir yönetici bot onaylayamaz', async () => {
    const { managerMayNotAnswer } = await import('../src/services/approvals');
    expect(
      managerMayNotAnswer(
        {
          kind: 'question',
          toolName: 'vault_update',
          input: { questions: [] },
          options: [],
          summary: '',
          botId: 'b',
        } as never,
        {},
        'manager',
      ),
    ).toBe('cards.keep.vault');
  });
});
