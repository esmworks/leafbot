import type { AuditPage, Bot, MailDraft, MailDraftCardData, Message, Thread } from '@leafbot/shared';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as GmailModule from '../src/connections/gmail';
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
  const sendDraft = () =>
    vi.spyOn(t.services.connections, 'sendDraft').mockResolvedValue({ id: 'm9', threadId: 't1' });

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
