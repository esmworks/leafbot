import type { Approval } from '@leafbot/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { AwayCard, CardBatch } from './MessageItem';

const approval = (id: string, command: string, over: Partial<Approval> = {}): Approval => ({
  id,
  threadId: 't1',
  botId: 'b1',
  kind: 'tool',
  toolName: 'Bash',
  summary: 'Depo bir komut çalıştırmak istiyor',
  input: { command },
  options: [],
  status: 'pending',
  answer: null,
  remembered: false,
  createdAt: '2026-11-18T00:00:00.000Z',
  decidedAt: null,
  ...over,
});

function show(cards: Approval[], node: (qc: QueryClient) => React.ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  qc.setQueryData(['approvals'], cards);
  return render(<QueryClientProvider client={qc}>{node(qc)}</QueryClientProvider>).container;
}

describe('bekleyen kartların tek yığını', () => {
  afterEach(cleanup);

  it('iki ya da daha fazla adım bekleyince hepsine izin ver / hepsini reddet sunar', () => {
    const view = show([approval('a1', 'make build'), approval('a2', 'make test')], () => (
      <CardBatch threadId="t1" />
    ));
    expect(view.textContent).toContain('2 steps waiting');
    expect(view.textContent).toContain('Allow all (2)');
    expect(view.textContent).toContain('Deny all (2)');
  });

  it('tek kart ya da başka sohbetin kartları için yığın göstermez', () => {
    expect(show([approval('a1', 'make build')], () => <CardBatch threadId="t1" />).textContent).toBe('');
    cleanup();
    const other = [approval('a1', 'make build'), approval('a2', 'make test')];
    expect(show(other, () => <CardBatch threadId="t9" />).textContent).toBe('');
  });

  it('gizli karakterli adımı "hepsine izin ver"e katmaz, "hepsini reddet"e katar', () => {
    const view = show(
      [approval('a1', 'make build'), approval('a2', 'make test'), approval('a3', 'git push‮ origin')],
      () => <CardBatch threadId="t1" />,
    );
    expect(view.textContent).toContain('Allow all (2)');
    expect(view.textContent).toContain('Deny all (3)');
  });
});

describe('komut kartı', () => {
  afterEach(cleanup);
  const away = (card: Approval) => show([card], () => <AwayCard approval={card} bots={new Map()} />);

  it('gizli karakter taşıyan komutu uyarır, yazıyla gösterir ve "hep izin ver" sunmaz', () => {
    const view = away(approval('a1', 'git push‮ origin', { answerIn: null, line: { approvalId: 'a1' } }));
    expect(view.textContent).toContain('invisible or deceptive characters (U+202E)');
    expect(view.textContent).toContain('git push<U+202E> origin');
    expect(view.textContent).toContain('Allow this time');
    expect(view.textContent).not.toContain('Always allow');
    expect(view.textContent).not.toContain('Allow only');
  });

  it('sıradan komutta uyarı yok; dar kural seçenekleri varsa menü gelir', () => {
    const view = away(
      approval('a1', 'git status', {
        answerIn: null,
        line: { approvalId: 'a1' },
        narrow: [{ kind: 'prefix', patterns: ['Bash(git status:*)'] }],
      }),
    );
    expect(view.textContent).not.toContain('deceptive');
    expect(view.textContent).toContain('Always allow');
    expect(view.textContent).toContain('Allow only…');
  });

  it('"hep izin ver" sunmayan kart dar kural da sunmaz', () => {
    const view = away(
      approval('a1', 'git status', {
        answerIn: null,
        line: { approvalId: 'a1', noAlways: true },
        narrow: [{ kind: 'prefix', patterns: ['Bash(git status:*)'] }],
      }),
    );
    expect(view.textContent).not.toContain('Allow only');
  });
});
