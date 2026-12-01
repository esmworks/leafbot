import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { schema } from '../src/db';
import { UNSUBSCRIBE_PATH } from '../src/services/mail-suppressions';
import { testServer, type TestServer } from './helpers';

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
    const get = await t.app.inject({ method: 'GET', url: url.pathname, headers: { host: 'localhost' } });
    expect(get.statusCode).toBe(200);
    expect(get.headers['content-type']).toContain('text/html');
    expect(await row()).toMatchObject([
      { address: 'ali@acme.example', reason: 'unsubscribe', scope: 'conn-1' },
    ]);
    const blocked = (scope: string) =>
      t.services.mailSuppressions.blocked(scope, ['ALI@acme.example', 'veli@acme.example']);
    expect([...(await blocked('conn-1'))]).toEqual([['ali@acme.example', 'unsubscribe']]);
    expect((await blocked('conn-2')).size).toBe(0);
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
    await t.app.inject({ method: 'GET', url: url.pathname, headers: { host: 'localhost' } });
    expect(await row()).toHaveLength(1);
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

  it('a bounce notice that reaches a bot’s own address ends that address for every sender', async () => {
    await t.api('PATCH', '/api/settings', { emailDomain: 'bots.example.com' });
    const secret = (await t.api<{ secret: string }>('POST', '/api/email/secret')).body.secret;
    const bot = await t.bot({ name: 'Posta' });
    await t.api('POST', `/api/bots/${bot.id}/email`, { name: 'arastirma' });
    const deliver = (raw: string) =>
      t.app.inject({
        method: 'POST',
        url: `/api/email/inbound?to=${encodeURIComponent('arastirma@bots.example.com')}`,
        headers: { host: 'localhost', 'content-type': 'message/rfc822', authorization: `Bearer ${secret}` },
        payload: raw,
      });
    expect((await deliver(bounce('Yok@Acme.example'))).statusCode).toBe(200);
    expect(await row()).toMatchObject([{ address: 'yok@acme.example', reason: 'bounce', scope: '' }]);
    expect([...(await t.services.mailSuppressions.blocked('any-connection', ['yok@acme.example']))]).toEqual([
      ['yok@acme.example', 'bounce'],
    ]);
    // A full mailbox is not the end of an address.
    await deliver(bounce('dolu@acme.example', '5.2.2').replace('<dsn-1@', '<dsn-2@'));
    expect(await row()).toHaveLength(1);
  });
});
