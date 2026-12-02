import {
  emailPreview,
  type Approval,
  type MailCardContext,
  type MailDraft,
  type MailDraftRef,
  type Message,
} from '@leafbot/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '@/lib/api';
import { EmailApprovalCard, MailDraftCard } from './EmailApproval';

vi.mock('@/lib/api', () => ({
  api: {
    approvalMail: vi.fn(),
    connectionSender: vi.fn(),
    liftBounce: vi.fn(),
    mailDraft: vi.fn(),
    saveMailDraft: vi.fn(),
    sendMailDraft: vi.fn(),
  },
}));
const approvalMail = vi.mocked(api.approvalMail);
const liftBounce = vi.mocked(api.liftBounce);
const connectionSender = vi.mocked(api.connectionSender);

const approval = (toolName: string, input: Record<string, unknown>): Approval => ({
  id: 'a1',
  threadId: 't1',
  botId: 'b1',
  kind: 'tool',
  toolName,
  summary: 'Send a mail',
  input,
  options: [],
  status: 'pending',
  answer: null,
  remembered: false,
  createdAt: new Date().toISOString(),
  decidedAt: null,
});

const draw = (a: Approval, onDecide = vi.fn()) => {
  const mail = emailPreview(a.toolName, a.input)!;
  render(
    <QueryClientProvider client={new QueryClient()}>
      <EmailApprovalCard
        a={a}
        mail={mail}
        service="Gmail"
        connectionId="c1"
        offerAlways
        busy={false}
        onDecide={onDecide}
      />
    </QueryClientProvider>,
  );
  return onDecide;
};

const context = (c: Partial<MailCardContext>): MailCardContext => ({
  editable: true,
  original: null,
  flagged: [],
  ...c,
});

describe('a mail card', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    connectionSender.mockResolvedValue({
      address: 'ben@example.com',
      signature: '<b>Ben</b>',
      aliases: [{ address: 'ben@example.com', signature: '<b>Ben</b>' }],
    });
  });
  afterEach(cleanup);

  it('sends without the signature when the person turns it off', async () => {
    approvalMail.mockResolvedValue(context({}));
    const onDecide = draw(
      approval('mcp__gmail__send_message', { to: ['a@acme.example'], body: 'Selam', includeSignature: true }),
    );
    const toggle = await screen.findByRole('switch', { name: /signature/i });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(onDecide).toHaveBeenCalledWith({ decision: 'allow', mail: { includeSignature: false } });
  });

  it('sends the answer as it is when nothing was changed', async () => {
    approvalMail.mockResolvedValue(context({}));
    const onDecide = draw(approval('mcp__gmail__send_message', { to: ['a@acme.example'], body: 'Selam' }));
    await screen.findByRole('switch', { name: /signature/i });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(onDecide).toHaveBeenCalledWith({ decision: 'allow' });
  });

  it('shows the mail a reply answers, with a link to its conversation, as plain text', async () => {
    approvalMail.mockResolvedValue(
      context({
        original: {
          from: 'Ayşe <ayse@acme.example>',
          subject: 'Toplantı',
          excerpt: '<img src=x onerror=alert(1)> yarın görüşelim',
          link: 'https://mail.google.com/mail/?authuser=ben%40example.com#all/abc',
        },
      }),
    );
    const container = document.body;
    draw(approval('mcp__gmail__reply', { messageId: 'm1', body: 'Tamam' }));
    expect(await screen.findByText('Ayşe <ayse@acme.example>')).toBeTruthy();
    expect(screen.getByText('Toplantı')).toBeTruthy();
    expect(screen.getByText(/yarın görüşelim/)).toBeTruthy();
    expect(container.querySelector('img[onerror]')).toBeNull();
    const link = screen.getByRole('link', { name: /conversation/i });
    expect(link.getAttribute('href')).toContain('#all/abc');
    expect(link.getAttribute('rel')).toContain('noopener');
  });

  it('makes the separate copies visible and carries the choice to the answer', async () => {
    approvalMail.mockResolvedValue(context({}));
    const onDecide = draw(
      approval('mcp__gmail__send_message', { to: ['a@acme.example', 'b@acme.example'], body: 'Duyuru' }),
    );
    const toggle = await screen.findByRole('switch', { name: /separate copy/i });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(toggle);
    expect(screen.getByText(/own, so no one sees the others/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(onDecide).toHaveBeenCalledWith({ decision: 'allow', mail: { separateCopies: true } });
  });

  it('warns about a recipient that bounced, and says a mailing skips it', async () => {
    approvalMail.mockResolvedValue(
      context({ flagged: [{ address: 'dead@acme.example', reason: 'bounce' }] }),
    );
    draw(approval('mcp__gmail__send_message', { to: ['dead@acme.example'], body: 'x' }));
    expect(await screen.findByText(/dead@acme.example bounced for good/)).toBeTruthy();
    expect(screen.getByText(/Check the address before sending/)).toBeTruthy();
  });

  it('lifts a bounce the person knows to be wrong, but never an opt-out', async () => {
    approvalMail.mockResolvedValue(
      context({
        flagged: [
          { address: 'yok@acme.example', reason: 'bounce' },
          { address: 'cikti@acme.example', reason: 'unsubscribe' },
        ],
      }),
    );
    liftBounce.mockResolvedValue({ lifted: true });
    draw(approval('mcp__gmail__send_message', { to: ['yok@acme.example', 'cikti@acme.example'], body: 'x' }));
    const buttons = await screen.findAllByRole('button', { name: /send to it again/i });
    expect(buttons).toHaveLength(1);
    fireEvent.click(buttons[0]!);
    await waitFor(() => expect(liftBounce).toHaveBeenCalledWith('c1', 'yok@acme.example'));
    // The card asks again for what it shows.
    await waitFor(() => expect(approvalMail).toHaveBeenCalledTimes(2));
  });

  it('offers no changes for a call this server does not run', async () => {
    approvalMail.mockResolvedValue(context({ editable: false }));
    draw(approval('mcp__outlook__send_mail', { to: ['a@acme.example'], body: 'x', includeSignature: true }));
    await waitFor(() => expect(approvalMail).toHaveBeenCalled());
    expect(screen.queryByRole('switch')).toBeNull();
  });
});

describe("a mail draft's card", () => {
  const mailDraft = vi.mocked(api.mailDraft);
  const saveMailDraft = vi.mocked(api.saveMailDraft);
  const sendMailDraft = vi.mocked(api.sendMailDraft);
  const draft: MailDraft = {
    to: ['ali@acme.example'],
    cc: [],
    bcc: [],
    subject: 'Teklif',
    text: 'Ekte teklif var.',
    html: null,
    from: null,
    attachments: [],
    inThread: false,
    link: 'https://mail.google.com/mail/?authuser=ben%40example.com#drafts?compose=dm1',
  };
  const message = (ref: Partial<MailDraftRef> = {}) =>
    ({
      id: 'm1',
      threadId: 't1',
      role: 'system',
      text: 'Email draft saved in Gmail.',
      props: { mailDraft: { connectionId: 'c1', draftId: 'r1', ...ref } },
    }) as unknown as Message;
  const drawDraft = (m: Message) =>
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MailDraftCard m={m} />
      </QueryClientProvider>,
    );

  beforeEach(() => {
    vi.clearAllMocks();
    connectionSender.mockResolvedValue({
      address: 'ben@example.com',
      signature: '<b>Ben</b>',
      aliases: [{ address: 'ben@example.com', signature: '<b>Ben</b>' }],
    });
    mailDraft.mockResolvedValue({ draft, connection: 'Gmail', flagged: [] });
  });
  afterEach(cleanup);

  it('shows the draft as the mail, and sends it with the signature', async () => {
    sendMailDraft.mockResolvedValue(message({ sentAt: new Date().toISOString() }));
    drawDraft(message());
    expect(await screen.findByText('Teklif')).toBeTruthy();
    expect(screen.getByRole('link', { name: /open in gmail/i }).getAttribute('href')).toBe(draft.link);
    const toggle = screen.getByRole('switch', { name: /signature/i });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(sendMailDraft).toHaveBeenCalledWith('m1', { includeSignature: true }));
  });

  it('sends without the signature when the person turns it off', async () => {
    sendMailDraft.mockResolvedValue(message());
    drawDraft(message());
    fireEvent.click(await screen.findByRole('switch', { name: /signature/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(sendMailDraft).toHaveBeenCalledWith('m1', {}));
  });

  it("saves the person's edit, each address on its own", async () => {
    saveMailDraft.mockResolvedValue({
      draft: { ...draft, subject: 'Yeni' },
      connection: 'Gmail',
      flagged: [],
    });
    drawDraft(message());
    fireEvent.click(await screen.findByRole('button', { name: /edit/i }));
    fireEvent.change(screen.getByDisplayValue('ali@acme.example'), {
      target: { value: 'ali@acme.example, veli@acme.example' },
    });
    fireEvent.change(screen.getByDisplayValue('Teklif'), { target: { value: 'Yeni' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(saveMailDraft).toHaveBeenCalledWith('m1', {
        to: ['ali@acme.example', 'veli@acme.example'],
        cc: [],
        bcc: [],
        subject: 'Yeni',
        body: 'Ekte teklif var.',
      }),
    );
    expect(await screen.findByText('Yeni')).toBeTruthy();
  });

  it('waits for a recipient before it sends', async () => {
    mailDraft.mockResolvedValue({ draft: { ...draft, to: [] }, connection: 'Gmail', flagged: [] });
    drawDraft(message());
    await screen.findByText('Teklif');
    expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('folds to one line once sent, without asking the account', () => {
    drawDraft(message({ sentAt: new Date().toISOString() }));
    expect(screen.getByText('Sent')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
    expect(mailDraft).not.toHaveBeenCalled();
  });

  it('says when the account no longer has the draft', async () => {
    mailDraft.mockResolvedValue({ draft: null, connection: 'Gmail', flagged: [] });
    drawDraft(message());
    expect(await screen.findByText(/no longer has it/i)).toBeTruthy();
  });

  it('says why the draft could not be read and offers another try', async () => {
    mailDraft.mockRejectedValue(new Error('The mail account refused: HTTP 500'));
    drawDraft(message());
    expect(await screen.findByText(/HTTP 500/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });
});
