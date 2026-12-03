import type { Approval, Bot, BotSummary, NoticeEvent, Thread } from '@leafbot/shared';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { schema } from '../src/db';
import { cardOfTeam, managerMayNotAnswer } from '../src/services/approvals';
import { ThreadService } from '../src/services/threads';
import { OWNER_ID } from '../src/users';
import { testServer, waitFor, type TestServer } from './helpers';

/** A manager answers the cards waiting on the person, in the person's words. */
describe('a manager answering waiting cards', () => {
  let t: TestServer;
  beforeEach(async () => {
    t = await testServer();
  });
  afterEach(() => t.dispose());

  const main = async (botId: string) => (await t.api<Thread>('GET', `/api/bots/${botId}/main-thread`)).body;
  const pending = async () => (await t.api<Approval[]>('GET', '/api/approvals?status=pending')).body;
  const card = (id: string) => t.api<Approval>('GET', `/api/approvals/${id}`).then((r) => r.body);
  /**
   * The bot's latest reply once it says `text`. The waiting bots' turns stay open on their cards,
   * so the turns are never all idle here.
   */
  const said = (threadId: string, text: string) =>
    waitFor(async () => {
      const last = (await t.messages(threadId)).filter((m) => m.role === 'assistant').at(-1)?.text ?? '';
      return last.includes(text) ? last : null;
    });
  const answer = (items: unknown[]) => `[araç:cards_answer ${JSON.stringify({ answers: items })}]`;

  /** A bot waiting on a question card in its own conversation; `managerId`: the manager it reports to. */
  const asking = async (name: string, isManager = false, managerId: string | null = null) => {
    const bot = await t.bot({ name, isManager, managerId });
    const thread = await main(bot.id);
    const call = { questions: [{ question: 'Hangi şehir?', options: ['İstanbul', 'Ankara'] }] };
    await t.send(thread.id, `[araç:ask_user ${JSON.stringify(call)}]`);
    const c = await waitFor(async () => (await pending()).find((x) => x.botId === bot.id));
    return { bot, thread, card: c };
  };

  it('answers a question from the person’s own word without a card, and says so', async () => {
    const worker = await asking('Yazar');
    const m = await t.bot({ name: 'Müdür', isManager: true });
    const home = await main(m.id);
    await t.send(home.id, '[araç:cards_waiting {}]');
    const listed = await said(home.id, worker.card.id);
    expect(listed).toContain('Hangi şehir?');

    await t.send(
      home.id,
      answer([{ card: worker.card.id, bot: 'yazar', decision: 'yes', answer: 'Ankara' }]),
    );
    await said(home.id, 'yanıtlandı');
    // No card of the manager's own: the person said it, in their own conversation.
    expect((await pending()).filter((x) => x.botId === m.id)).toHaveLength(0);
    const done = await card(worker.card.id);
    expect(done).toMatchObject({ status: 'allowed', answer: 'Ankara', answeredVia: m.id });
    // The waiting bot hears whose answer it is.
    expect(await said(worker.thread.id, 'Ankara')).toContain('Müdür');
  });

  it('answers nothing when the manager may only look', async () => {
    const worker = await asking('Yazar');
    const m = await t.bot({ name: 'Müdür', isManager: true, permissionMode: 'readonly' });
    const home = await main(m.id);
    await t.send(
      home.id,
      answer([{ card: worker.card.id, bot: 'Yazar', decision: 'yes', answer: 'Ankara' }]),
    );
    await said(home.id, 'yanıtlanmadı');
    expect((await card(worker.card.id)).status).toBe('pending');
  });

  it('asks the person on one card once a card’s words came from outside', async () => {
    const worker = await asking('Yazar');
    // The turn that asked had read a mail, as a turn records it: the question may quote it.
    const [row] = await t.db.db
      .select()
      .from(schema.approvals)
      .where(eq(schema.approvals.id, worker.card.id));
    await t.db.db.update(schema.turns).set({ outside: 'email' }).where(eq(schema.turns.id, row!.turnId!));
    const m = await t.bot({ name: 'Müdür', isManager: true, permissionMode: 'auto' });
    const home = await main(m.id);
    await t.send(
      home.id,
      `[araç:cards_waiting {}] ${answer([{ card: worker.card.id, bot: 'Yazar', decision: 'yes', answer: 'Ankara' }])}`,
    );
    const asked = await waitFor(async () => (await pending()).find((x) => x.botId === m.id));
    expect(asked.toolName).toBe('cards_answer');
    expect(asked.input.questions).toEqual([
      expect.objectContaining({ context: expect.stringContaining('Ankara') }),
    ]);
    expect((await card(worker.card.id)).status).toBe('pending');

    await t.api('POST', `/api/approvals/${asked.id}`, { decision: 'allow' });
    await said(home.id, 'yanıtlandı');
    expect(await card(worker.card.id)).toMatchObject({ status: 'allowed', answeredVia: m.id });
  });

  it('asks the person when another bot, not the person, tells the manager to answer', async () => {
    const g = (await t.api<{ id: string }>('POST', '/api/groups', { name: 'Ekip' })).body;
    const worker = await asking('Yazar');
    const m = await t.bot({ name: 'Müdür', isManager: true, permissionMode: 'auto', groupId: g.id });
    const other = await t.bot({ name: 'Haberci', permissionMode: 'auto', groupId: g.id });
    const said = answer([{ card: worker.card.id, bot: 'Yazar', decision: 'yes', answer: 'Ankara' }]);
    await t.send(
      (await main(other.id)).id,
      `[araç:bot_send ${JSON.stringify({ bot: 'Müdür', message: said })}]`,
    );
    const asked = await waitFor(async () => (await pending()).find((x) => x.botId === m.id));
    expect(asked.toolName).toBe('cards_answer');
    expect((await card(worker.card.id)).status).toBe('pending');
    await t.api('POST', `/api/approvals/${asked.id}`, { decision: 'deny' });
    await waitFor(async () => (await pending()).every((x) => x.botId !== m.id));
    expect((await card(worker.card.id)).status).toBe('pending');
  });

  it('hands each answer of a several-question card to its question, with the manager named', async () => {
    const bot = await t.bot({ name: 'Teklifçi' });
    const thread = await main(bot.id);
    const call = {
      questions: [
        { question: 'Kondenser hangisi olsun?', options: ['GBOX 50', 'GBOX 40'] },
        { question: 'Ödeme şekli ne olsun?', options: ['Peşin', 'Vadeli'] },
      ],
    };
    await t.send(thread.id, `[araç:ask_user ${JSON.stringify(call)}]`);
    const c = await waitFor(async () => (await pending()).find((x) => x.botId === bot.id));
    const m = await t.bot({ name: 'Müdür', isManager: true });
    const home = await main(m.id);
    await t.send(
      home.id,
      answer([{ card: c.id, bot: 'Teklifçi', decision: 'yes', answers: ['GBOX 50', 'Peşin'] }]),
    );
    const heard = await said(thread.id, 'Peşin');
    expect(heard).toContain('Kondenser hangisi olsun? → GBOX 50');
    expect(heard).toContain('Ödeme şekli ne olsun? → Peşin');
    expect(heard).toContain('Müdür');
  });

  it('keeps an option the manager picks as it is, so an approve button still approves', async () => {
    const bot = await t.bot({ name: 'Yazar' });
    const m = await t.bot({ name: 'Müdür', isManager: true });
    const thread = await main(bot.id);
    const waiting = t.services.approvals.ask({
      threadId: thread.id,
      botId: bot.id,
      turnId: null,
      kind: 'question',
      toolName: 'app_add',
      input: {},
      summary: 'Uygulama açılsın mı?',
      options: ['Onayla', 'Reddet'],
    });
    const c = await waitFor(async () => (await pending()).find((x) => x.botId === bot.id));
    await t.services.approvals.answer(
      c.id,
      { decision: 'allow', answer: 'Onayla', remember: false },
      OWNER_ID,
      {
        via: { botId: m.id, name: m.name },
      },
    );
    expect(await waiting).toMatchObject({ status: 'allowed', answer: 'Onayla', via: 'Müdür' });
  });

  it('turns a step down with the person’s words, signed, and never remembers it', async () => {
    const m = await t.bot({ name: 'Müdür', isManager: true });
    const g = (await t.api<{ id: string }>('POST', '/api/groups', { name: 'Ekip' })).body;
    const careful = await t.bot({ name: 'Dikkatli', permissionMode: 'ask', groupId: g.id });
    await t.bot({ name: 'Serbest', groupId: g.id, permissionMode: 'auto' });
    const tc = await main(careful.id);
    await t.send(tc.id, '[araç:bot_send {"bot":"Serbest","message":"merhaba"}]');
    const step = await waitFor(async () => (await pending()).find((x) => x.botId === careful.id));
    expect(step.kind).toBe('tool');

    const home = await main(m.id);
    await t.send(
      home.id,
      answer([{ card: step.id, bot: 'Dikkatli', decision: 'no', answer: 'Daha samimi yaz' }]),
    );
    await said(home.id, 'reddedildi');
    expect(await card(step.id)).toMatchObject({ status: 'denied', answeredVia: m.id });
    expect(await said(tc.id, 'Daha samimi yaz')).toContain('Müdür');
    const rules = await t.db.db
      .select()
      .from(schema.permissionRules)
      .where(eq(schema.permissionRules.botId, careful.id));
    expect(rules).toHaveLength(0);
  });

  it('leaves another manager’s card and a mismatched bot name unanswered', async () => {
    const other = await asking('Başka Müdür', true);
    const worker = await asking('Yazar');
    const m = await t.bot({ name: 'Müdür', isManager: true });
    const home = await main(m.id);
    await t.send(
      home.id,
      answer([
        { card: other.card.id, bot: 'Başka Müdür', decision: 'yes', answer: 'Ankara' },
        { card: worker.card.id, bot: 'Başka Müdür', decision: 'yes', answer: 'Ankara' },
      ]),
    );
    const out = await said(home.id, 'tutmuyor');
    expect(out).toContain('kullanıcıda kalır');
    expect((await card(other.card.id)).status).toBe('pending');
    expect((await card(worker.card.id)).status).toBe('pending');
    // The service refuses it too, whoever calls it.
    await expect(
      t.services.approvals.answer(
        other.card.id,
        { decision: 'allow', answer: 'Ankara', remember: true },
        OWNER_ID,
        { via: { botId: m.id, name: m.name } },
      ),
    ).rejects.toMatchObject({ status: 403 });
  });
});

/** A bot reports to a manager: its cards are that manager's to bring up, and reach the person through it. */
describe('a manager and the bots that report to it', () => {
  let t: TestServer;
  beforeEach(async () => {
    // The waiting bots' turns stay open on their cards; the manager's turn needs a place beside them.
    t = await testServer({ maxConcurrentTurns: 6 });
  });
  afterEach(() => t.dispose());

  const main = async (botId: string) => (await t.api<Thread>('GET', `/api/bots/${botId}/main-thread`)).body;
  const pending = async () => (await t.api<Approval[]>('GET', '/api/approvals?status=pending')).body;
  const said = (threadId: string, text: string) =>
    waitFor(async () => {
      const last = (await t.messages(threadId)).filter((m) => m.role === 'assistant').at(-1)?.text ?? '';
      return last.includes(text) ? last : null;
    });
  const asking = async (name: string, managerId: string | null = null) => {
    const bot = await t.bot({ name, managerId });
    const thread = await main(bot.id);
    const call = { questions: [{ question: 'Hangi şehir?', options: ['İstanbul', 'Ankara'] }] };
    await t.send(thread.id, `[araç:ask_user ${JSON.stringify(call)}]`);
    const c = await waitFor(async () => (await pending()).find((x) => x.botId === bot.id));
    return { bot, thread, card: c };
  };

  it('lists its own team’s cards and those of bots with no manager, not another manager’s', async () => {
    const m = await t.bot({ name: 'Paşa', isManager: true });
    const other = await t.bot({ name: 'Vezir', isManager: true });
    const mine = await asking('Depo', m.id);
    const theirs = await asking('Sosyal', other.id);
    const nobodys = await asking('Satış');
    const home = await main(m.id);
    await t.send(home.id, '[araç:cards_waiting {}]');
    const listed = await said(home.id, mine.card.id);
    expect(listed).toContain(nobodys.card.id);
    expect(listed).not.toContain(theirs.card.id);

    // Nor can it answer one of another manager's team.
    await t.send(
      home.id,
      `[araç:cards_answer ${JSON.stringify({ answers: [{ card: theirs.card.id, bot: 'Sosyal', decision: 'yes', answer: 'Ankara' }] })}]`,
    );
    await said(home.id, theirs.card.id);
    expect((await pending()).some((x) => x.id === theirs.card.id)).toBe(true);
  });

  it('hears with each message which of its team wait on the person, without the cards’ words', async () => {
    const m = await t.bot({ name: 'Paşa', isManager: true });
    await asking('Depo', m.id);
    await asking('Satış');
    const home = await main(m.id);
    await t.send(home.id, 'Günaydın');
    await said(home.id, '');
    const context = t.engine.requests.filter((r) => r.threadId === home.id).at(-1)?.context ?? '';
    expect(context).toContain('Depo (1 kart');
    // Only its own team, and never what a card says: that may quote a mail.
    expect(context).not.toContain('Satış');
    expect(context).not.toContain('Hangi şehir?');

    // A bot not a manager hears nothing of the sort.
    const plain = await main((await t.bot({ name: 'Sıradan' })).id);
    await t.send(plain.id, 'Merhaba');
    await said(plain.id, '');
    expect(t.engine.requests.filter((r) => r.threadId === plain.id).at(-1)?.context ?? '').not.toContain(
      'kart',
    );
  });

  it('names the manager on its team’s card notices', async () => {
    const notices: NoticeEvent[] = [];
    t.services.ctx.bus.on('notice', (e) => notices.push(e));
    const m = await t.bot({ name: 'Paşa', isManager: true });
    const depo = await asking('Depo', m.id);
    const satis = await asking('Satış');
    expect(notices.find((e) => e.kind === 'needsYou' && e.botId === depo.bot.id)?.via).toBe(m.id);
    expect(notices.find((e) => e.kind === 'needsYou' && e.botId === satis.bot.id)?.via).toBeUndefined();
  });

  it('takes only a manager, never itself; a manager reports to no one and, demoted, loses its team', async () => {
    const m = await t.bot({ name: 'Paşa', isManager: true });
    const plain = await t.bot({ name: 'Sıradan' });
    const depo = await t.bot({ name: 'Depo' });
    expect((await t.api('PATCH', `/api/bots/${depo.id}`, { managerId: plain.id })).status).toBe(400);
    expect((await t.api('PATCH', `/api/bots/${depo.id}`, { managerId: depo.id })).status).toBe(400);
    const linked = await t.api<Bot>('PATCH', `/api/bots/${depo.id}`, { managerId: m.id });
    expect(linked.body.managerId).toBe(m.id);

    const other = await t.bot({ name: 'Vezir', isManager: true, managerId: m.id });
    expect(other.managerId).toBeNull();

    await t.api('PATCH', `/api/bots/${m.id}`, { isManager: false });
    const after = await t.api<Bot>('GET', `/api/bots/${depo.id}`);
    expect(after.body.managerId).toBeNull();
  });

  it('links a bot it makes, and changes whom a bot reports to with bot_update', async () => {
    const m = await t.bot({ name: 'Paşa', isManager: true });
    await t.bot({ name: 'Vezir', isManager: true });
    const home = await main(m.id);
    await t.send(home.id, `[araç:bot_create ${JSON.stringify({ name: 'Yeni' })}]`);
    const made = await waitFor(async () =>
      (await t.api<Bot[]>('GET', '/api/bots')).body.find((b) => b.name === 'Yeni'),
    );
    expect(made.managerId).toBe(m.id);

    await t.send(home.id, `[araç:bot_update ${JSON.stringify({ bot: 'Yeni', manager: 'vezir' })}]`);
    await waitFor(async () =>
      (await t.api<Bot[]>('GET', '/api/bots')).body.find((b) => b.name === 'Yeni' && b.managerId !== m.id),
    );
    await t.send(home.id, `[araç:bot_update ${JSON.stringify({ bot: 'Yeni', cards_with_manager: false })}]`);
    await waitFor(async () =>
      (await t.api<Bot[]>('GET', '/api/bots')).body.find(
        (b) => b.name === 'Yeni' && b.cardsWithManager === false,
      ),
    );
    await t.send(home.id, `[araç:bot_update ${JSON.stringify({ bot: 'Yeni', manager: 'Kimse' })}]`);
    expect(await said(home.id, 'Kimse')).toContain('yönetici bot yok');
  });
});

describe('which cards are a manager’s', () => {
  const bots = [
    { id: 'm', isManager: true, managerId: null, archivedAt: null },
    { id: 'v', isManager: true, managerId: null, archivedAt: null },
    { id: 'old', isManager: true, managerId: null, archivedAt: '2026-01-01' },
    { id: 'a', isManager: false, managerId: 'm', archivedAt: null },
    { id: 'b', isManager: false, managerId: 'v', archivedAt: null },
    { id: 'c', isManager: false, managerId: null, archivedAt: null },
    { id: 'd', isManager: false, managerId: 'old', archivedAt: null },
  ];
  it('its team, bots with no manager, and those whose manager is gone; not another manager’s team', () => {
    expect(cardOfTeam('a', 'm', bots)).toBe(true);
    expect(cardOfTeam('b', 'm', bots)).toBe(false);
    expect(cardOfTeam('c', 'm', bots)).toBe(true);
    expect(cardOfTeam('d', 'm', bots)).toBe(true);
    expect(cardOfTeam('v', 'm', bots)).toBe(true);
    expect(cardOfTeam('unknown', 'm', bots)).toBe(true);
  });
});

describe('the cards that stay with the person', () => {
  const base = {
    kind: 'tool',
    toolName: 'bot_send',
    input: {},
    options: [],
    summary: '',
    botId: 'w',
  } as const;
  const may = (card: Partial<Approval>, line: Record<string, unknown> = {}) =>
    managerMayNotAnswer({ ...base, ...card } as Approval, line, 'm');

  it('keeps payments, keys, sign-ins, the person’s devices, two-person steps and lookalikes', () => {
    expect(may({})).toBeNull();
    expect(may({ toolName: 'browser_card' })).toBe('cards.keep.payment');
    expect(may({ toolName: 'browser_login' })).toBe('cards.keep.secret');
    expect(may({ toolName: 'credential_request' })).toBe('cards.keep.secret');
    expect(may({ kind: 'login' })).toBe('cards.keep.secret');
    expect(
      may({
        kind: 'question',
        toolName: 'ask_user',
        input: { questions: [{ question: 'Şifre?', secret: true }] },
      }),
    ).toBe('cards.keep.secret');
    expect(may({ needsSecond: true })).toBe('cards.keep.second');
    expect(may({ botId: 'm' })).toBe('cards.keep.manager');
    expect(may({}, { resembles: 'bank.example' })).toBe('cards.keep.lookalike');
  });

  it('keeps listening to a call and posting in its chat', () => {
    expect(may({ toolName: 'call_listen' })).toBe('cards.keep.device');
    expect(may({ toolName: 'call_chat' })).toBe('cards.keep.device');
  });

  it('keeps a command the setup bot runs as root on the person’s server', () => {
    expect(may({ toolName: 'server_change' })).toBe('cards.keep.server');
  });
});

/** A card waiting for a bot that reports to a manager is asked by the manager. */
describe('a team bot’s card shown with its manager', () => {
  let t: TestServer;
  beforeEach(async () => {
    t = await testServer();
  });
  afterEach(() => t.dispose());

  const call = (name: string, input: unknown) => `[araç:${name} ${JSON.stringify(input)}]`;
  const ask = call('ask_user', { questions: [{ question: 'Hangi teklif?', options: ['A', 'B'] }] });
  const main = async (botId: string) => (await t.api<Thread>('GET', `/api/bots/${botId}/main-thread`)).body;
  const pending = () =>
    waitFor(async () => (await t.api<Approval[]>('GET', '/api/approvals?status=pending')).body[0]);
  const summary = async (botId: string) =>
    (await t.api<BotSummary[]>('GET', '/api/summaries')).body.find((s) => s.botId === botId)!;
  const team = async () => {
    const manager = await t.bot({ name: 'Paşa', isManager: true });
    const worker = await t.bot({ name: 'Teklif', managerId: manager.id });
    return { manager, worker };
  };
  const notices = () => {
    const seen: NoticeEvent[] = [];
    t.services.ctx.bus.on('notice', (e: NoticeEvent) => {
      if (e.kind === 'needsYou') seen.push(e);
    });
    return seen;
  };

  it('a card the manager asks for its team bot’s work waits with the manager, not the team bot', async () => {
    const { manager, worker } = await team();
    const home = await main(worker.id);
    const told = notices();
    // The team bot consults its manager, who asks the person.
    await t.send(home.id, call('bot_send', { bot: 'Paşa', message: ask }));
    const card = await pending();
    const boss = await main(manager.id);
    expect(card.botId).toBe(manager.id);
    expect(card.answerIn).toMatchObject({ botId: manager.id, threadId: boss.id });
    expect((await summary(manager.id)).waiting?.threadId).toBe(boss.id);
    expect((await summary(worker.id)).waiting).toBeNull();
    expect(told.at(-1)).toMatchObject({ botId: manager.id, threadId: boss.id });
    await t.api('POST', `/api/approvals/${card.id}`, { decision: 'deny' });
    await t.services.turns.idle();
  });

  it('a card from the team bot’s routine waits with the manager', async () => {
    const { manager, worker } = await team();
    const routine = await t.services.threads.routineThread(worker.id, 'Teklif takibi', null, OWNER_ID);
    await t.send(routine.id, ask);
    const card = await pending();
    const boss = await main(manager.id);
    expect(card.botId).toBe(worker.id);
    expect(card.answerIn).toMatchObject({ botId: manager.id, threadId: boss.id });
    expect((await summary(manager.id)).waiting?.threadId).toBe(boss.id);
    expect((await summary(worker.id)).waiting).toBeNull();

    // Someone who cannot open the manager answers it where it was asked.
    const blind = new ThreadService(t.services.ctx, async () => false);
    expect(await blind.answerPlaces([{ id: card.id, threadId: routine.id, turnId: null }])).toEqual(
      new Map(),
    );
    await t.api('POST', `/api/approvals/${card.id}`, { decision: 'deny' });
    await t.services.turns.idle();
  });

  it('a team bot that keeps its cards has its routine’s card wait with it, its manager still named', async () => {
    const manager = await t.bot({ name: 'Paşa', isManager: true });
    const worker = await t.bot({ name: 'Teklif', managerId: manager.id, cardsWithManager: false });
    expect(worker.cardsWithManager).toBe(false);
    const told = notices();
    const routine = await t.services.threads.routineThread(worker.id, 'Teklif takibi', null, OWNER_ID);
    await t.send(routine.id, ask);
    const card = await pending();
    expect(card.answerIn).toBeUndefined();
    expect((await summary(worker.id)).waiting?.threadId).toBe(routine.id);
    expect((await summary(manager.id)).waiting).toBeNull();
    // Under its own name; the manager is still named for a person who muted the bot.
    expect(told.at(-1)).toMatchObject({ botId: worker.id, threadId: routine.id, via: manager.id });

    // Turned back on, the same card waits with the manager.
    await t.api('PATCH', `/api/bots/${worker.id}`, { cardsWithManager: true });
    const boss = await main(manager.id);
    expect((await summary(manager.id)).waiting?.threadId).toBe(boss.id);
    expect((await summary(worker.id)).waiting).toBeNull();
    await t.api('POST', `/api/approvals/${card.id}`, { decision: 'deny' });
    await t.services.turns.idle();
  });

  it('a card the team bot asks in the person’s own chat with it stays there', async () => {
    const { worker } = await team();
    const home = await main(worker.id);
    await t.send(home.id, ask);
    const card = await pending();
    expect(card.threadId).toBe(home.id);
    expect(card.answerIn).toBeUndefined();
    expect((await summary(worker.id)).waiting?.threadId).toBe(home.id);
    await t.api('POST', `/api/approvals/${card.id}`, { decision: 'deny' });
    await t.services.turns.idle();
  });
});
