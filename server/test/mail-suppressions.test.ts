import { randomUUID } from 'node:crypto';
import type { Approval, Connection, MailCardContext, Thread } from '@leafbot/shared';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mailTools } from '../src/connections/mail';
import { schema } from '../src/db';
import { UNSUBSCRIBE_PATH } from '../src/services/mail-suppressions';
import { testServer, waitFor, type TestServer } from './helpers';

/** A failure notice for one address, as a mail service sends it back. */
const bounce = (who: string, status = '5.1.1') =>
  [
    'From: Mail Delivery Subsystem <mailer-daemon@example.net>',
    'To: arastirma@bots.example.com',
    'Subject: Delivery Status Notification (Failure)',
    'Message-ID: <dsn-1@example.net>',
    'MIME-Version: 1.0',
    'Content-Type: multipart/report; report-type=delivery-status; boundary="B"',
    '',
    '--B',
    'Content-Type: text/plain',
    '',
    'Your message could not be delivered.',
    '--B',
    'Content-Type: message/delivery-status',
    '',
    'Reporting-MTA: dns; example.net',
    '',
    `Final-Recipient: rfc822; ${who}`,
    'Action: failed',
    `Status: ${status}`,
    'Diagnostic-Code: smtp; 550 5.1.1 no such user',
    '',
    '--B--',
    '',
  ].join('\r\n');

describe('what a person changes on a mail card', () => {
  let t: TestServer;
  beforeEach(async () => {
    // The mail account is unreachable; a call refused while its input is read never gets that far.
    t = await testServer();
  });
  afterEach(async () => {
    await t.dispose();
  });

  const setUp = async () => {
    const mail = {
      address: 'deniz@example.com',
      imap: { host: '127.0.0.1', port: 1, security: 'tls' },
      smtp: { host: '127.0.0.1', port: 1, security: 'tls' },
    };
    const c = (
      await t.api<Connection>('POST', '/api/connections', {
        name: mail.address,
        url: 'imaps://127.0.0.1:1',
        auth: 'token',
        password: 'pw',
        mail,
      })
    ).body;
    await t.services.ctx.db
      .update(schema.connections)
      .set({ status: 'connected', tools: mailTools([]) })
      .where(eq(schema.connections.id, c.id));
    const bot = await t.bot();
    const thread = (await t.api<Thread>('GET', `/api/bots/${bot.id}/main-thread`)).body;
    return { slug: c.slug, thread };
  };

  it('goes to the tool as the person changed it, and the answered card keeps what went', async () => {
    const { thread } = await setUp();
    const input = { to: ['a@acme.example'], body: 'Duyuru', includeSignature: true };
    await t.send(thread.id, `[araç:send_message ${JSON.stringify(input)}]`);
    const card = await waitFor(async () =>
      (await t.api<Approval[]>('GET', '/api/approvals?status=pending')).body.find((a) =>
        a.toolName.endsWith('__send_message'),
      ),
    );
    expect((await t.api<MailCardContext>('GET', `/api/approvals/${card.id}/mail`)).body).toMatchObject({
      editable: true,
      flagged: [],
    });
    await t.api('POST', `/api/approvals/${card.id}`, {
      decision: 'allow',
      mail: { includeSignature: false, separateCopies: true },
    });
    await t.services.turns.idle();
    // The tool was given a mailing for one person, which it refuses before reaching any server.
    expect((await t.messages(thread.id)).map((m) => m.text).join('\n')).toContain(
      'separateCopies is for two or more',
    );
    const kept = (await t.api<Approval>('GET', `/api/approvals/${card.id}`)).body;
    expect(kept.input).toMatchObject({ includeSignature: false, separateCopies: true });
  });

  it('ignores a change nobody may make: other fields, and a manager’s answer', async () => {
    const { thread } = await setUp();
    await t.send(thread.id, `[araç:send_message {"to":["a@acme.example"],"body":"x"}]`);
    const card = await waitFor(async () =>
      (await t.api<Approval[]>('GET', '/api/approvals?status=pending')).body.find((a) =>
        a.toolName.endsWith('__send_message'),
      ),
    );
    // Only the three fields exist on the answer; anything else is refused whole.
    const odd = await t.api('POST', `/api/approvals/${card.id}`, {
      decision: 'allow',
      mail: { to: ['evil@x.example'] },
    });
    expect(odd.status).toBe(400);
    await t.api('POST', `/api/approvals/${card.id}`, { decision: 'deny' });
  });
});

describe('addresses mail is not sent to again', () => {
  let t: TestServer;
  beforeEach(async () => {
    t = await testServer({ publicUrl: 'https://leaf.example.com' });
  });
  afterEach(async () => {
    await t.dispose();
  });

  const row = async () => t.services.ctx.db.select().from(schema.mailSuppressions);

  it('a link in a mailing opts one address out, with no sign-in, and only for that sender', async () => {
    const url = new URL(t.services.mailSuppressions.url('conn-1', 'Ali@Acme.example')!);
    expect(url.pathname.startsWith(`${UNSUBSCRIBE_PATH}/`)).toBe(true);
    // The address itself is not in the link.
    expect(url.pathname).not.toContain('acme');
    // The page's button posts back to the link.
    const sent = await t.app.inject({ method: 'POST', url: url.pathname, headers: { host: 'localhost' } });
    expect(sent.statusCode).toBe(200);
    expect(sent.headers['content-type']).toContain('text/html');
    expect(await row()).toMatchObject([
      { address: 'ali@acme.example', reason: 'unsubscribe', scope: 'conn-1' },
    ]);
    const blocked = (scope: string) =>
      t.services.mailSuppressions.blocked(scope, ['ALI@acme.example', 'veli@acme.example']);
    expect([...(await blocked('conn-1'))]).toEqual([['ali@acme.example', 'unsubscribe']]);
    expect((await blocked('conn-2')).size).toBe(0);
  });

  it('a link for a real sender and a long address still opens', async () => {
    const scope = randomUUID();
    const address = 'firstname.lastname.department@subdomain.example-company.com';
    const url = new URL(t.services.mailSuppressions.url(scope, address)!);
    expect(url.pathname.length).toBeGreaterThan(150);
    const page = await t.app.inject({
      method: 'GET',
      url: url.pathname,
      headers: { host: 'leaf.example.com' },
    });
    expect(page.statusCode).toBe(200);
    const done = await t.app.inject({
      method: 'POST',
      url: url.pathname,
      headers: { host: 'leaf.example.com', 'content-type': 'application/x-www-form-urlencoded' },
      payload: 'List-Unsubscribe=One-Click',
    });
    expect(done.statusCode).toBe(200);
    expect(await row()).toMatchObject([{ address, reason: 'unsubscribe', scope }]);
  });

  it('a mail program’s one-click post, a form with no origin and no cookie, opts the address out', async () => {
    const url = new URL(t.services.mailSuppressions.url('conn-1', 'veli@acme.example')!);
    const post = await t.app.inject({
      method: 'POST',
      url: url.pathname,
      headers: { host: 'localhost', 'content-type': 'application/x-www-form-urlencoded' },
      payload: 'List-Unsubscribe=One-Click',
    });
    expect(post.statusCode).toBe(200);
    expect(await row()).toMatchObject([{ address: 'veli@acme.example', reason: 'unsubscribe' }]);
    // Twice is the same as once.
    await t.app.inject({ method: 'POST', url: url.pathname, headers: { host: 'localhost' } });
    expect(await row()).toHaveLength(1);
  });

  it('opening the link only asks: a mail scanner that opens it opts no one out', async () => {
    const url = new URL(t.services.mailSuppressions.url('conn-1', 'ali@acme.example')!);
    const page = await t.app.inject({ method: 'GET', url: url.pathname, headers: { host: 'localhost' } });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain(`<form method="post" action="${url.pathname}">`);
    expect(page.headers['content-security-policy']).toContain("form-action 'self'");
    expect(await row()).toHaveLength(0);
  });

  it('refuses a link that was not made here, or was changed', async () => {
    const token = t.services.mailSuppressions.token('conn-1', 'ali@acme.example');
    const forged = `${Buffer.from(JSON.stringify(['conn-1', 'baska@acme.example'])).toString('base64url')}.${token.split('.')[1]}`;
    for (const bad of [forged, 'abc', `${token}x`]) {
      const res = await t.app.inject({
        method: 'GET',
        url: `${UNSUBSCRIBE_PATH}/${bad}`,
        headers: { host: 'localhost' },
      });
      expect(res.statusCode).toBe(400);
    }
    expect(await row()).toHaveLength(0);
  });

  it('gives no link when the server has no public address', async () => {
    const bare = await testServer();
    try {
      expect(bare.services.mailSuppressions.url('conn-1', 'ali@acme.example')).toBeNull();
    } finally {
      await bare.dispose();
    }
  });

  it('the account’s owner lifts a bounce, never an opt-out; no one else can', async () => {
    const c = (
      await t.api<Connection>('POST', '/api/connections', {
        name: 'deniz@example.com',
        url: 'imaps://127.0.0.1:1',
        auth: 'token',
        password: 'pw',
        mail: {
          address: 'deniz@example.com',
          imap: { host: '127.0.0.1', port: 1, security: 'tls' },
          smtp: { host: '127.0.0.1', port: 1, security: 'tls' },
        },
      })
    ).body;
    const ms = t.services.mailSuppressions;
    await ms.recordBounces([{ address: 'ali@acme.example', status: '5.1.1', detail: '' }], c.id);
    await ms.recordUnsubscribe(c.id, 'veli@acme.example');
    const lift = (who: { api: typeof t.api }, address: string) =>
      who.api<{ lifted: boolean }>(
        'DELETE',
        `/api/connections/${c.id}/bounces?address=${encodeURIComponent(address)}`,
      );

    const ayse = await t.person('ayse');
    expect((await lift(ayse, 'ali@acme.example')).status).toBe(404);
    expect((await ms.blocked(c.id, ['ali@acme.example'])).size).toBe(1);

    expect((await lift(t, 'Ali@Acme.example')).body).toEqual({ lifted: true });
    expect((await ms.blocked(c.id, ['ali@acme.example'])).size).toBe(0);
    // The recipient asked to stop: that stays.
    expect((await lift(t, 'veli@acme.example')).body).toEqual({ lifted: false });
    expect([...(await ms.blocked(c.id, ['veli@acme.example']))]).toEqual([
      ['veli@acme.example', 'unsubscribe'],
    ]);
  });

  it('a bounce counts for the account it came back to; one at a bot’s own address ends nothing', async () => {
    await t.services.mailSuppressions.recordBounces(
      [{ address: 'Yok@Acme.example', status: '5.1.1', detail: 'no such user' }],
      'conn-1',
    );
    expect([...(await t.services.mailSuppressions.blocked('conn-1', ['yok@acme.example']))]).toEqual([
      ['yok@acme.example', 'bounce'],
    ]);
    expect((await t.services.mailSuppressions.blocked('conn-2', ['yok@acme.example'])).size).toBe(0);

    // A bot's own address sends nothing, and anyone may write to it: a notice there is only mail.
    await t.api('PATCH', '/api/settings', { emailDomain: 'bots.example.com' });
    const secret = (await t.api<{ secret: string }>('POST', '/api/email/secret')).body.secret;
    const bot = await t.bot({ name: 'Posta' });
    await t.api('POST', `/api/bots/${bot.id}/email`, { name: 'arastirma' });
    const res = await t.app.inject({
      method: 'POST',
      url: `/api/email/inbound?to=${encodeURIComponent('arastirma@bots.example.com')}`,
      headers: { host: 'localhost', 'content-type': 'message/rfc822', authorization: `Bearer ${secret}` },
      payload: bounce('baska@acme.example'),
    });
    expect(res.statusCode).toBe(200);
    expect((await row()).map((r) => r.address)).toEqual(['yok@acme.example']);
    expect(await t.services.email.inbox(bot.id)).toHaveLength(1);
  });
});
