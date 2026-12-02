import { describe, expect, it } from 'vitest';
import { applyMailCardEdits, emailPreview } from './email-preview';

describe('emailPreview', () => {
  it('reads a new mail with its recipients, subject, text and signature', () => {
    const p = emailPreview('mcp__gmail__send_message', {
      to: ['a@example.com'],
      cc: ['b@example.com'],
      subject: 'Deneme',
      body: 'Merhaba',
      includeSignature: true,
      attachments: [{ filename: 'teklif.pdf', content: 'AAAA' }],
    });
    expect(p).toMatchObject({
      kind: 'send',
      to: ['a@example.com'],
      cc: ['b@example.com'],
      bcc: [],
      subject: 'Deneme',
      text: 'Merhaba',
      html: null,
      signature: true,
      attachments: ['teklif.pdf'],
      draftId: null,
    });
  });

  it('reads a reply and a forward by the mail they answer', () => {
    expect(
      emailPreview('mcp__gmail__reply', { messageId: 'm1', body: 'Tamam', replyAll: true }),
    ).toMatchObject({
      kind: 'reply',
      to: [],
      replyAll: true,
      text: 'Tamam',
    });
    expect(
      emailPreview('mcp__gmail__forward', {
        messageId: 'm1',
        to: ['c@example.com'],
        forwardText: 'Bilginize',
      }),
    ).toMatchObject({ kind: 'forward', to: ['c@example.com'], text: 'Bilginize' });
  });

  it('reads a draft that names no recipient yet by its text, and leaves out an empty one', () => {
    const p = emailPreview('mcp__gmail__create_draft', { body: 'Merhaba', replyToMessageId: 'm1' });
    expect(p).toMatchObject({ kind: 'draft', to: [], text: 'Merhaba', inThread: true });
    expect(emailPreview('mcp__gmail__create_draft', {})).toBeNull();
  });

  it('reads a draft sent as it is', () => {
    expect(emailPreview('mcp__gmail__send_message', { draftId: 'd1' })).toMatchObject({
      kind: 'send',
      draftId: 'd1',
      to: [],
    });
  });

  it('takes recipients written as one line or as address objects', () => {
    expect(emailPreview('mcp__mail__send_mail', { to: 'a@example.com, b@example.com' })?.to).toEqual([
      'a@example.com',
      'b@example.com',
    ]);
    expect(
      emailPreview('mcp__outlook__send_mail', {
        toRecipients: [{ emailAddress: { address: 'a@example.com' } }],
      })?.to,
    ).toEqual(['a@example.com']);
  });

  it('shows every recipient and attachment, and keeps the whole input with file contents left out', () => {
    const to = Array.from({ length: 80 }, (_, i) => `k${i}@example.com`);
    const p = emailPreview('mcp__gmail__send_message', {
      to,
      attachments: Array.from({ length: 30 }, (_, i) => ({ filename: `${i}.pdf`, content: 'A'.repeat(500) })),
      replyThreadId: 't1',
    });
    expect(p?.to).toHaveLength(80);
    expect(p?.attachments).toHaveLength(30);
    expect(p?.inThread).toBe(true);
    expect(p?.raw).toContain('"replyThreadId": "t1"');
    expect(p?.raw).toContain('… (500)');
    expect(p?.raw).not.toContain('AAAA');
  });

  it('leaves out calls that are not mail', () => {
    // A chat app's send_message names a space, not people with addresses.
    expect(emailPreview('mcp__googlechat__send_message', { space: 'spaces/1', text: 'Selam' })).toBeNull();
    expect(emailPreview('mcp__gmail__search_threads', { query: 'is:unread' })).toBeNull();
    expect(emailPreview('mcp__leafbot__send_message', { to: ['a@example.com'] })).toBeNull();
    expect(emailPreview('send_message', { to: ['a@example.com'] })).toBeNull();
    expect(emailPreview('mcp__gmail__reply', { body: 'Tamam' })).toBeNull();
  });
});

describe('applyMailCardEdits', () => {
  const send = { to: ['a@example.com'], body: 'Selam', includeSignature: true };

  it('puts the signature, sender and copies the person chose into the call', () => {
    expect(
      applyMailCardEdits('mcp__gmail__send_message', send, {
        includeSignature: false,
        from: 'destek@example.com',
        separateCopies: true,
      }),
    ).toEqual({
      to: ['a@example.com'],
      body: 'Selam',
      includeSignature: false,
      from: 'destek@example.com',
      separateCopies: true,
    });
  });

  it('changes nothing when the person left the card as it was', () => {
    expect(applyMailCardEdits('mcp__gmail__send_message', send, { includeSignature: true })).toBeUndefined();
  });

  it('sends a draft as it is and ignores tools that are not this server’s mail tools', () => {
    expect(
      applyMailCardEdits('mcp__gmail__send_message', { draftId: 'd1' }, { from: 'x@example.com' }),
    ).toBeUndefined();
    expect(applyMailCardEdits('mcp__outlook__send_mail', send, { from: 'x@example.com' })).toBeUndefined();
  });

  it('takes separate copies only on a new mail, not on a reply', () => {
    expect(
      applyMailCardEdits('mcp__gmail__reply', { messageId: 'm1', body: 'x' }, { separateCopies: true }),
    ).toBeUndefined();
  });

  it('reads the sender and the copies back for the card', () => {
    expect(
      emailPreview('mcp__gmail__send_message', { ...send, from: 'destek@example.com', separateCopies: true }),
    ).toMatchObject({ from: 'destek@example.com', separateCopies: true });
  });
});
