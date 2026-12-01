import { describe, expect, it } from 'vitest';
import { hardBounces } from './bounces';

const notice = (statusBlock: string, headExtra = 'report-type=delivery-status;') =>
  [
    'From: Mail Delivery Subsystem <mailer-daemon@googlemail.com>',
    'To: ben@example.com',
    'Subject: Delivery Status Notification (Failure)',
    'MIME-Version: 1.0',
    `Content-Type: multipart/report; ${headExtra}`,
    ' boundary="b1"',
    '',
    '--b1',
    'Content-Type: text/plain; charset="UTF-8"',
    '',
    "Your message wasn't delivered.",
    '',
    '--b1',
    'Content-Type: message/delivery-status',
    '',
    'Reporting-MTA: dns; googlemail.com',
    '',
    statusBlock,
    '',
    '--b1',
    'Content-Type: message/rfc822',
    '',
    'Subject: Teklif',
    '',
    '--b1--',
    '',
  ].join('\r\n');

const failed = (status: string, who = 'yok@acme.example') =>
  [
    `Final-Recipient: rfc822; ${who}`,
    'Action: failed',
    `Status: ${status}`,
    'Diagnostic-Code: smtp; 550 5.1.1 The email account that you tried to reach',
    ' does not exist.',
  ].join('\r\n');

describe('hardBounces', () => {
  it('reads the address, status and the server’s words from a failure notice', () => {
    expect(hardBounces(notice(failed('5.1.1')))).toEqual([
      {
        address: 'yok@acme.example',
        status: '5.1.1',
        detail: '550 5.1.1 The email account that you tried to reach does not exist.',
      },
    ]);
  });

  it('reads every failed recipient of one notice, in any case', () => {
    const two = `${failed('5.1.1', 'A@Acme.example')}\r\n\r\n${failed('5.2.1', 'b@acme.example')}`;
    expect(hardBounces(notice(two)).map((b) => b.address)).toEqual(['a@acme.example', 'b@acme.example']);
  });

  it('reads a status part that is base64 encoded', () => {
    const raw = notice(failed('5.1.1')).replace(
      /Content-Type: message\/delivery-status\r\n\r\n([\s\S]*?)\r\n--b1\r\nContent-Type: message\/rfc822/,
      (_all, body: string) =>
        `Content-Type: message/delivery-status\r\nContent-Transfer-Encoding: base64\r\n\r\n${Buffer.from(body).toString('base64')}\r\n--b1\r\nContent-Type: message/rfc822`,
    );
    expect(hardBounces(raw).map((b) => b.address)).toEqual(['yok@acme.example']);
  });

  it('does not count a failure that is not about the address, or one that may still go through', () => {
    for (const status of ['5.2.2', '5.3.4', '5.4.1', '5.7.1', '4.2.2']) {
      expect(hardBounces(notice(failed(status)))).toEqual([]);
    }
    const delayed = failed('4.4.1').replace('Action: failed', 'Action: delayed');
    expect(hardBounces(notice(delayed))).toEqual([]);
    const relayed = failed('2.0.0').replace('Action: failed', 'Action: delivered');
    expect(hardBounces(notice(relayed))).toEqual([]);
  });

  it('ignores an ordinary mail that only talks about a failure', () => {
    const plain = [
      'From: ali@acme.example',
      'Subject: Re: delivery',
      'Content-Type: text/plain',
      '',
      'Final-Recipient: rfc822; yok@acme.example',
      'Action: failed',
      'Status: 5.1.1',
    ].join('\r\n');
    expect(hardBounces(plain)).toEqual([]);
    expect(hardBounces(notice(failed('5.1.1'), 'report-type=disposition-notification;'))).toEqual([]);
  });
});
