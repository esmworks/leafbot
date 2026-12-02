import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Approval, ApprovalBatchResult, Bot, PermissionRule, Thread } from '@leafbot/shared';
import { cardView } from '../src/channels/common';
import { translator } from '../src/i18n';
import { narrowOptions } from '../src/services/approvals';
import { OWNER_ID } from '../src/users';
import { testServer, waitFor, type TestServer } from './helpers';

const bash = (command: string) => ({ command });

describe('narrowOptions', () => {
  it('offers the exact command and its first words, narrowest first', () => {
    expect(narrowOptions('Bash', bash('git status --short'))).toEqual([
      { kind: 'exact', patterns: ['Bash(git status --short)'] },
      { kind: 'prefix', patterns: ['Bash(git status:*)'] },
    ]);
  });

  it('keeps a program that can do anything to its exact command', () => {
    expect(narrowOptions('Bash', bash('rm -rf build'))).toEqual([
      { kind: 'exact', patterns: ['Bash(rm -rf build)'] },
    ]);
  });

  it('offers a file folder, a site, a tool and a connection, never a whole shell or file tool', () => {
    expect(narrowOptions('Write', { file_path: '/data/a/b.txt' }).map((o) => o.patterns)).toEqual([
      ['Write(/data/a/b.txt)'],
      ['Write(/data/a/*)'],
    ]);
    expect(narrowOptions('WebFetch', { url: 'https://x.example/a' }).map((o) => o.kind)).toEqual([
      'exact',
      'prefix',
    ]);
    expect(narrowOptions('mcp__notlar__create_note', {}).map((o) => o.patterns)).toEqual([
      ['mcp__notlar__create_note({})'],
      ['mcp__notlar__create_note'],
      ['mcp__notlar__*'],
    ]);
  });

  it('offers nothing for a step with a secret or hidden characters', () => {
    expect(
      narrowOptions('Bash', bash(`curl -H "Authorization: Bearer sk-ant-api03-${'k'.repeat(40)}" x`)),
    ).toEqual([]);
    expect(narrowOptions('Bash', bash('git status​'))).toEqual([]);
  });
});

describe('cards in a chat app', () => {
  const tr = translator('tr');
  const card = (input: Record<string, unknown>) =>
    ({
      id: 'a1',
      kind: 'tool',
      toolName: 'Bash',
      input,
      summary: 'Bot bir komut çalıştırmak istiyor.',
    }) as Approval;

  it('warn about hidden characters, write them out and offer no "always"', () => {
    const view = cardView(card(bash('git push‮ origin')), {}, tr);
    expect(view.text).toContain(tr('channel.hidden', { what: 'U+202E' }));
    expect(view.text).toContain('git push<U+202E> origin');
    expect(view.buttons.map((b) => b.data)).toEqual(['a:a1:y', 'a:a1:n']);
    const plain = cardView(card(bash('git push origin')), {}, tr);
    expect(plain.text).not.toContain('U+');
    expect(plain.buttons).toHaveLength(3);
  });
});

describe('answering cards', () => {
  let t: TestServer;
  let bot: Bot;
  let first: Thread;
  beforeEach(async () => {
    t = await testServer({ maxConcurrentTurns: 6 });
    bot = await t.bot({ name: 'Bug Hunter' });
    first = (await t.api<Thread>('GET', `/api/bots/${bot.id}/main-thread`)).body;
  });
  afterEach(() => t.dispose());

  const ask = (command: string) => `[izin:Bash ${JSON.stringify({ command })}]`;
  const pending = () => t.api<Approval[]>('GET', '/api/approvals?status=pending').then((r) => r.body);
  const waitFor3 = (n: number) =>
    waitFor(async () => {
      const r = await pending();
      return r.length === n ? r : undefined;
    });

  it('keeps a narrow rule from a card: the bot stays at its level, and only covered cards go ahead', async () => {
    const second = await t.services.threads.create(bot.id, { title: 'İkinci', userId: OWNER_ID });
    const third = await t.services.threads.create(bot.id, { title: 'Üçüncü', userId: OWNER_ID });
    await t.send(first.id, ask('git log --oneline -3'));
    await t.send(second.id, ask('git log -20'));
    await t.send(third.id, ask('make deploy'));
    const cards = await waitFor3(3);
    const card = cards.find((c) => c.input.command === 'git log --oneline -3')!;
    expect(card.narrow?.map((o) => o.kind)).toEqual(['exact', 'prefix']);
    await t.api('POST', `/api/approvals/${card.id}`, { decision: 'allow', remember: true, narrow: 'prefix' });
    expect((await t.api<Bot>('GET', `/api/bots/${bot.id}`)).body.permissionMode).toBe('ask');
    const rules = (await t.api<PermissionRule[]>('GET', '/api/rules')).body.filter((r) => r.list === 'allow');
    expect(rules.map((r) => [r.pattern, r.botId])).toEqual([['Bash(git log:*)', bot.id]]);
    // The step the rule covers went through; the other one still asks.
    const left = await waitFor3(1);
    expect(left[0]!.input.command).toBe('make deploy');
    await t.api('POST', `/api/approvals/${left[0]!.id}`, { decision: 'deny' });
    await t.services.turns.idle();
    // A later step the rule covers no longer asks.
    await t.send(second.id, ask('git log --stat'));
    await t.services.turns.idle();
    expect(await pending()).toHaveLength(0);
  });

  it('refuses a narrow rule the card does not offer', async () => {
    await t.send(first.id, ask('rm -rf build'));
    const [card] = await waitFor3(1);
    const r = await t.api('POST', `/api/approvals/${card!.id}`, {
      decision: 'allow',
      remember: true,
      narrow: 'prefix',
    });
    expect(r.status).toBe(409);
    expect((await pending()).length).toBe(1);
    await t.api('POST', `/api/approvals/${card!.id}`, { decision: 'deny' });
    await t.services.turns.idle();
  });

  it('answers several cards at once, each as its own answer, and leaves a hidden-character one to be read', async () => {
    const second = await t.services.threads.create(bot.id, { title: 'İkinci', userId: OWNER_ID });
    const third = await t.services.threads.create(bot.id, { title: 'Üçüncü', userId: OWNER_ID });
    await t.send(first.id, ask('make build'));
    await t.send(second.id, ask('make test'));
    await t.send(third.id, ask('git status​'));
    const cards = await waitFor3(3);
    const hidden = cards.find((c) => String(c.input.command).includes('​'))!;
    const res = await t.api<ApprovalBatchResult>('POST', '/api/approvals-batch', {
      ids: cards.map((c) => c.id),
      decision: 'allow',
    });
    expect(res.body.answered).toHaveLength(2);
    expect(res.body.skipped).toEqual([{ id: hidden.id, reason: 'hidden' }]);
    const rows = (await t.api<Approval[]>('GET', '/api/approvals')).body;
    const done = rows.filter((a) => a.status === 'allowed');
    expect(done).toHaveLength(2);
    // Not "always": no rule, no change of level.
    expect(done.every((a) => !a.remembered)).toBe(true);
    expect(
      (await t.api<PermissionRule[]>('GET', '/api/rules')).body.filter((r) => r.list === 'allow'),
    ).toEqual([]);
    // Deny all takes the one left, hidden characters or not.
    const denied = await t.api<ApprovalBatchResult>('POST', '/api/approvals-batch', {
      ids: [hidden.id],
      decision: 'deny',
    });
    expect(denied.body.answered).toEqual([hidden.id]);
    await t.services.turns.idle();
    expect(await pending()).toHaveLength(0);
  });
  it('lets a member answer their own cards at once, never a card of a conversation they cannot see', async () => {
    await t.api('PUT', `/api/bots/${bot.id}/access`, { everyone: 'chat', people: {} });
    const ayse = await t.person('ayse');
    const hers = (await ayse.api<Thread>('GET', `/api/bots/${bot.id}/main-thread`)).body;
    const r = await ayse.api('POST', `/api/threads/${hers.id}/messages`, {
      clientId: 'c-ayse-1',
      text: ask('make lint'),
    });
    expect(r.status).toBeLessThan(300);
    await t.send(first.id, ask('make release'));
    // The owner's list leaves out a member's own conversation, so the cards are read as stored.
    const cards = await waitFor(async () => {
      const r = await t.services.approvals.list({ status: 'pending' });
      return r.length === 2 ? r : undefined;
    });
    const own = cards.find((c) => c.threadId === hers.id)!;
    const other = cards.find((c) => c.threadId === first.id)!;
    // The mail context of a card is behind the card's own rule, not the admin's.
    expect((await ayse.api('GET', `/api/approvals/${own.id}/mail`)).status).toBe(200);
    expect((await ayse.api('GET', `/api/approvals/${other.id}/mail`)).status).toBe(404);
    const res = await ayse.api<ApprovalBatchResult>('POST', '/api/approvals-batch', {
      ids: [own.id, other.id],
      decision: 'allow',
    });
    expect(res.status).toBe(200);
    expect(res.body.answered).toEqual([own.id]);
    expect(res.body.skipped).toEqual([{ id: other.id, reason: 'failed' }]);
    await t.api('POST', `/api/approvals/${other.id}`, { decision: 'deny' });
    await t.services.turns.idle();
  });
});
