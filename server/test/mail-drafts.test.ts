import type { AuditPage, Bot, MailDraft, MailDraftCardData, Message, Thread } from '@leafbot/shared';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type * as GmailModule from '../src/connections/gmail';
import type * as MailModule from '../src/connections/mail';
import { schema } from '../src/db';
import { translator } from '../src/i18n';
import { OWNER_ID } from '../src/users';
import { testServer, type TestServer } from './helpers';

// Gmail's answers to the bot's own calls, without a Google account.
const gmailAnswer = vi.hoisted(() => ({ text: '', isError: false }));
vi.mock('../src/connections/gmail', async (importOriginal) => ({
  ...(await importOriginal<typeof GmailModule>()),
  runGmailTool: async () => ({
    content: [{ type: 'text', text: gmailAnswer.text }],
    ...(gmailAnswer.isError && { isError: true }),
  }),
}));
// An IMAP account's answers, without a mail server.
const imapAccount = vi.hoisted(() => ({
  text: '',
  draft: null as unknown,
  sent: [] as { draftId: string; opts: unknown }[],
  rejected: [] as string[],
}));
vi.mock('../src/connections/mail', async (importOriginal) => ({
  ...(await importOriginal<typeof MailModule>()),
  runMailTool: async () => ({ content: [{ type: 'text', text: imapAccount.text }] }),
  mailDraft: async () => imapAccount.draft,
  sendMailDraft: async (_t: unknown, draftId: string, opts: unknown) => {
    imapAccount.sent.push({ draftId, opts });
    return {
      id: '<m@x>',
      threadId: null,
      ...(imapAccount.rejected.length && { rejected: imapAccount.rejected }),
    };
  },
}));

const DRAFT: MailDraft = {
  to: ['ali@example.com'],
  cc: [],
  bcc: [],
  subject: 'Teklif',
  text: 'Ekte teklif var.',
  html: null,
  from: null,
  attachments: [],
  inThread: false,
  link: null,
};

// A draft the bot saved shows as the mail itself in the chat, whatever the bot's level; sending it
// is the person's own step, and it meets the rules that would stop the bot's own send.
describe("a mail draft's card", () => {
  let t: TestServer;
  let bot: Bot;
  let thread: Thread;
  let connectionId: string;
  let draft: MailDraft | null;

  beforeEach(async () => {
    t = await testServer();
    bot = await t.bot({ permissionMode: 'auto' });
    thread = (await t.api<Thread>('GET', `/api/bots/${bot.id}/main-thread`)).body;
    connectionId = randomUUID();
    const tool = (name: string) => ({
      name,
      title: null,
      description: '',
      inputSchema: { type: 'object' },
      hinted: 'write' as const,
      kind: null,
      enabled: true,
      local: 'gmail' as const,
    });
    await t.services.ctx.db.insert(schema.connections).values({
      id: connectionId,
      slug: 'gmail',
      name: 'Gmail',
      url: 'https://gmailmcp.googleapis.com/mcp/v1',
      auth: 'oauth',
      status: 'connected',
      tools: [tool('create_draft'), tool('send_message')],
    });
    draft = { ...DRAFT };
    vi.spyOn(t.services.connections, 'draftCard').mockImplementation(
      async (): Promise<MailDraftCardData> => ({ draft, connection: 'Gmail', flagged: [] }),
    );
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await t.dispose();
  });

  const show = async (draftId = 'r1', sent = false) =>
    t.services.mailDrafts.show({
      threadId: thread.id,
      botId: bot.id,
      turnId: 'turn-1',
      connectionId,
      connection: 'Gmail',
      draftId,
      sent,
      t: await t.services.settings.translator(),
    });
  const cards = async () => (await t.messages(thread.id)).filter((m) => m.props.mailDraft);
  const sendDraft = () => vi.spyOn(t.services.connections, 'sendDraft').mockResolvedValue({ id: 'm9' });

  it('shows the draft once, as it now is: a saved change folds the earlier card', async () => {
    await show();
    await show();
    const [first, second] = await cards();
    expect(first!.props.mailDraft).toMatchObject({ draftId: 'r1', replaced: true });
    expect(second!.props.mailDraft).toEqual({ connectionId, draftId: 'r1' });
    expect(second!.author).toBe(`bot:${bot.id}`);
    expect(second!.text).toContain('Gmail');
    expect(
      (await t.api<MailDraftCardData>('GET', `/api/messages/${first!.id}/mail-draft`)).body.draft,
    ).toBeNull();
    expect(
      (await t.api<MailDraftCardData>('GET', `/api/messages/${second!.id}/mail-draft`)).body.draft,
    ).toEqual(DRAFT);
  });

  it('turns the card to sent when the bot sends the draft itself, adding nothing', async () => {
    await show();
    await show('r1', true);
    const all = await cards();
    expect(all).toHaveLength(1);
    expect(all[0]!.props.mailDraft).toMatchObject({ sentBy: null });
    expect((all[0]!.props.mailDraft as { sentAt?: string }).sentAt).toBeTruthy();
  });

  it('sends from the card once, tells the bot, and keeps it in the audit log', async () => {
    const send = sendDraft();
    await show();
    const [card] = await cards();
    const r = await t.api<Message>('POST', `/api/messages/${card!.id}/mail-draft/send`, {
      includeSignature: true,
    });
    expect(r.status).toBe(200);
    expect(send).toHaveBeenCalledWith(connectionId, 'r1', { includeSignature: true });
    expect(r.body.props.mailDraft).toMatchObject({ draftId: 'r1' });
    expect((r.body.props.mailDraft as { sentAt?: string }).sentAt).toBeTruthy();
    const note = (await t.messages(thread.id)).at(-1)!;
    expect(note.props.mailDraftNote).toBe(card!.id);
    expect(note.text).toContain('Teklif');
    expect(note.text).toContain('ali@example.com');
    const again = await t.api('POST', `/api/messages/${card!.id}/mail-draft/send`, {});
    expect(again.status).toBe(409);
    expect(send).toHaveBeenCalledTimes(1);
    const audit = (await t.api<AuditPage>('GET', '/api/audit')).body;
    expect(audit.entries.map((e) => e.action)).toContain('connection.mailSent');
  });

  it('refuses to save or send a card a later one replaced, or a draft the account no longer has', async () => {
    const send = sendDraft();
    await show();
    await show();
    const [old, now] = await cards();
    expect((await t.api('POST', `/api/messages/${old!.id}/mail-draft/send`, {})).status).toBe(409);
    expect(
      (
        await t.api('PUT', `/api/messages/${old!.id}/mail-draft`, {
          to: [],
          cc: [],
          bcc: [],
          subject: '',
          body: '',
        })
      ).status,
    ).toBe(409);
    draft = null;
    expect((await t.api('POST', `/api/messages/${now!.id}/mail-draft/send`, {})).status).toBe(409);
    expect(send).not.toHaveBeenCalled();
  });

  it("meets a block rule on the account's send tool, and sends nothing", async () => {
    const send = sendDraft();
    const rule = await t.api('POST', '/api/rules', { list: 'block', pattern: 'mcp__gmail__send_message' });
    expect(rule.status).toBe(200);
    await show();
    const [card] = await cards();
    const r = await t.api('POST', `/api/messages/${card!.id}/mail-draft/send`, {});
    expect(r.status).toBe(403);
    expect(send).not.toHaveBeenCalled();
  });

  // The seam the card hangs on: the bot's own call, through the tools a turn gives it.
  it("follows the bot's create_draft and send_message calls, and not a failed one", async () => {
    const shown = vi.fn(async () => undefined);
    const tools = await t.services.connections.toolsFor(
      bot.id,
      OWNER_ID,
      translator('tr'),
      new AbortController().signal,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      shown,
    );
    const named = (n: string) => tools.find((x) => x.name === n)!;
    gmailAnswer.text = JSON.stringify({ created: true, draftId: 'r7', messageId: 'dm7', threadId: 't7' });
    await named('create_draft').handler({ body: 'Merhaba' });
    expect(shown).toHaveBeenCalledWith({ connectionId, connection: 'Gmail', draftId: 'r7' });

    gmailAnswer.text = JSON.stringify({ sent: true, id: 'm7', threadId: 't7' });
    await named('send_message').handler({ draftId: 'r7' });
    expect(shown).toHaveBeenLastCalledWith({ connectionId, connection: 'Gmail', draftId: 'r7', sent: true });

    shown.mockClear();
    gmailAnswer.isError = true;
    gmailAnswer.text = 'Gmail refused sending the draft (HTTP 400)';
    await named('send_message').handler({ draftId: 'r8' });
    await named('create_draft').handler({ body: 'x' });
    expect(shown).not.toHaveBeenCalled();
    gmailAnswer.isError = false;
  });

  it("is not another person's to read or send", async () => {
    const send = sendDraft();
    await show();
    const [card] = await cards();
    const mel = await t.person('mel');
    const melGet = await mel.api('GET', `/api/messages/${card!.id}/mail-draft`);
    expect([403, 404]).toContain(melGet.status);
    const melSend = await mel.api('POST', `/api/messages/${card!.id}/mail-draft/send`, {});
    expect([403, 404]).toContain(melSend.status);
    expect(send).not.toHaveBeenCalled();
  });

  it("is not for the bot's owner when the mail account is another person's", async () => {
    const send = sendDraft();
    await t.person('mel');
    await t.services.ctx.db.update(schema.connections).set({ userId: 'mel' });
    await show();
    const [card] = await cards();
    expect((await t.api('GET', `/api/messages/${card!.id}/mail-draft`)).status).toBe(403);
    expect((await t.api('POST', `/api/messages/${card!.id}/mail-draft/send`, {})).status).toBe(403);
    expect(send).not.toHaveBeenCalled();
  });
});

// A mail account reached over IMAP keeps its drafts in its Drafts folder; its card works the same.
describe("an IMAP account's draft card", () => {
  let t: TestServer;
  let bot: Bot;
  let thread: Thread;
  let connectionId: string;

  beforeEach(async () => {
    t = await testServer();
    bot = await t.bot({ permissionMode: 'auto' });
    thread = (await t.api<Thread>('GET', `/api/bots/${bot.id}/main-thread`)).body;
    // Nothing listens on port 1: the account's check fails at once, and it is then set up as if read.
    const servers = {
      imap: { host: '127.0.0.1', port: 1, security: 'tls' },
      smtp: { host: '127.0.0.1', port: 1, security: 'tls' },
    };
    const r = await t.api<{ id: string }>('POST', '/api/connections', {
      name: 'deniz@example.com',
      url: 'imaps://127.0.0.1:1',
      auth: 'token',
      password: 'pw',
      mail: { address: 'deniz@example.com', ...servers },
    });
    connectionId = r.body.id;
    const { mailTools } = await import('../src/connections/mail');
    await t.services.ctx.db
      .update(schema.connections)
      .set({ status: 'connected', tools: mailTools([]) })
      .where(eq(schema.connections.id, connectionId));
    imapAccount.draft = { ...DRAFT };
    imapAccount.sent = [];
    imapAccount.rejected = [];
  });
  afterEach(async () => {
    await t.dispose();
  });

  const turnTools = async (shown: (d: unknown) => Promise<void>) =>
    t.services.connections.toolsFor(
      bot.id,
      OWNER_ID,
      translator('tr'),
      new AbortController().signal,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      shown,
    );
  const cards = async () => (await t.messages(thread.id)).filter((m) => m.props.mailDraft);

  it("follows the bot's create_draft, and leaves the card open when a send may not have gone", async () => {
    const shown = vi.fn(async () => undefined);
    const tools = await turnTools(shown);
    const named = (n: string) => tools.find((x) => x.name === n)!;
    imapAccount.text = JSON.stringify({ created: true, draftId: 'k-12345678', folder: 'Drafts' });
    await named('create_draft').handler({ body: 'Merhaba' });
    expect(shown).toHaveBeenCalledWith({
      connectionId,
      connection: 'deniz@example.com',
      draftId: 'k-12345678',
    });

    shown.mockClear();
    imapAccount.text = JSON.stringify({ sent: 'unknown', draftId: 'k-12345678', draftKept: true });
    await named('send_message').handler({ draftId: 'k-12345678' });
    expect(shown).not.toHaveBeenCalled();

    imapAccount.text = JSON.stringify({ sent: true, draftId: 'k-12345678', savedToSent: true });
    await named('send_message').handler({ draftId: 'k-12345678' });
    expect(shown).toHaveBeenCalledWith(expect.objectContaining({ draftId: 'k-12345678', sent: true }));
  });

  it('reads the draft from the account, sends it, and says whom the server turned away', async () => {
    await t.services.mailDrafts.show({
      threadId: thread.id,
      botId: bot.id,
      turnId: 'turn-1',
      connectionId,
      connection: 'deniz@example.com',
      draftId: 'k-12345678',
      t: await t.services.settings.translator(),
    });
    const [card] = await cards();
    const read = await t.api<MailDraftCardData>('GET', `/api/messages/${card!.id}/mail-draft`);
    expect(read.status).toBe(200);
    expect(read.body).toMatchObject({ draft: DRAFT, connection: 'deniz@example.com' });

    imapAccount.rejected = ['ali@example.com'];
    const sent = await t.api<Message>('POST', `/api/messages/${card!.id}/mail-draft/send`, {
      includeSignature: true,
    });
    expect(sent.status).toBe(200);
    expect(imapAccount.sent).toEqual([{ draftId: 'k-12345678', opts: { includeSignature: true } }]);
    const note = (await t.messages(thread.id)).at(-1)!;
    expect(note.props.mailDraftNote).toBe(card!.id);
    expect(note.text).toContain('ali@example.com');
    expect(note.text).toMatch(/geri çevirdi|turned these recipients away/);
  });
});
