import type { Approval } from '@leafbot/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '@/lib/api';
import { QuestionCard } from './MessageItem';

vi.mock('@/lib/api', () => ({ api: { answer: vi.fn() } }));
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));
const answer = vi.mocked(api.answer);

const KEY =
  '-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\n-----END OPENSSH PRIVATE KEY-----\n';

const approval: Approval = {
  id: 'a1',
  threadId: 't1',
  botId: 'b1',
  kind: 'question',
  toolName: 'ask_user',
  summary: 'Sign in to Hetzner',
  input: {
    questions: [{ question: 'Password or private key for root@203.0.113.7', options: [], secret: true }],
  },
  options: [],
  status: 'pending',
  answer: null,
  remembered: false,
  createdAt: new Date().toISOString(),
  decidedAt: null,
};

const draw = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <QuestionCard a={approval} color="#2a9d8f" />
    </QueryClientProvider>,
  );

describe('a secret question', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    answer.mockResolvedValue(approval as never);
  });
  afterEach(cleanup);

  it('keeps a private key pasted over several lines whole, without showing it', async () => {
    const { container } = draw();
    const field = container.querySelector('input[type="password"]')!;
    fireEvent.paste(field, { clipboardData: { getData: () => KEY } });
    expect(container.querySelector('input[type="password"]')).toBeNull();
    expect(container.textContent).not.toContain('b3BlbnNzaC1rZXktdjEAAAAA');
    fireEvent.submit(container.querySelector('form')!);
    await waitFor(() => expect(answer).toHaveBeenCalledWith('a1', { decision: 'allow', answer: KEY }));
  });

  it('leaves a password on one line to the field', () => {
    const { container } = draw();
    const field = container.querySelector('input[type="password"]')!;
    fireEvent.paste(field, { clipboardData: { getData: () => 'hunter2' } });
    expect(container.querySelector('input[type="password"]')).not.toBeNull();
  });
});
