import { parseCard, type Message } from '@leafbot/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '@/lib/api';
import { ChatCard } from './ChatCard';

vi.mock('@/lib/api', () => ({ api: { answerCard: vi.fn(), tickCard: vi.fn() } }));
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));
const answerCard = vi.mocked(api.answerCard);
const tickCard = vi.mocked(api.tickCard);

const tree = {
  type: 'Card',
  children: [
    { type: 'Title', value: 'Toplantı' },
    {
      type: 'Form',
      onSubmitAction: { type: 'book' },
      children: [
        { type: 'Label', value: 'Konu', fieldName: 'topic' },
        { type: 'Input', name: 'topic', required: true },
        { type: 'DatePicker', name: 'day', defaultValue: '2026-12-01' },
        { type: 'Checkbox', name: 'remind', label: 'Hatırlat' },
        { type: 'Button', label: 'Ayarla', submit: true },
      ],
    },
    {
      type: 'Button',
      label: 'Site',
      onClickAction: { type: 'open_url', payload: { url: 'https://example.com' } },
    },
  ],
  cancel: { label: 'Vazgeç' },
};

const message = (props: Record<string, unknown> = {}): Message => {
  const r = parseCard(tree);
  if (!r.ok) throw new Error('card refused');
  return {
    id: 'm1',
    threadId: 't1',
    role: 'assistant',
    author: 'bot:b1',
    text: '',
    props: { card: r.card, cardRev: 2, ...props },
    clientId: null,
    turnId: null,
    createdAt: new Date().toISOString(),
  };
};

const draw = (m: Message) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ChatCard m={m} />
    </QueryClientProvider>,
  );

describe('ChatCard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    answerCard.mockResolvedValue(message() as never);
  });
  afterEach(cleanup);

  it('draws the card with its defaults and sends the form with the revision it was made on', async () => {
    draw(message());
    expect(screen.getByRole('heading', { name: 'Toplantı' })).toBeTruthy();
    const day = screen.getByDisplayValue('2026-12-01');
    expect(day.getAttribute('type')).toBe('date');
    fireEvent.change(screen.getByLabelText('Konu'), { target: { value: 'Bütçe' } });
    fireEvent.click(screen.getByLabelText('Hatırlat'));
    fireEvent.click(screen.getByRole('button', { name: 'Ayarla' }));
    await waitFor(() => expect(answerCard).toHaveBeenCalledTimes(1));
    const [id, sent] = answerCard.mock.calls[0]!;
    expect(id).toBe('m1');
    expect(sent).toMatchObject({ rev: 2, values: { topic: 'Bütçe', day: '2026-12-01', remind: true } });
  });

  it('does not send while a required field is empty, and drops the warning once it is filled', () => {
    draw(message());
    fireEvent.click(screen.getByRole('button', { name: 'Ayarla' }));
    expect(answerCard).not.toHaveBeenCalled();
    expect(screen.getByText(/Konu/, { selector: 'div' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Konu'), { target: { value: 'Bütçe' } });
    expect(screen.queryByText(/Konu/, { selector: 'div' })).toBeNull();
  });

  it('opens a link button in a new window instead of answering', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    draw(message());
    fireEvent.click(screen.getByRole('button', { name: 'Site' }));
    expect(open).toHaveBeenCalledWith('https://example.com', '_blank', 'noopener,noreferrer');
    expect(answerCard).not.toHaveBeenCalled();
  });

  it('shows an answered card with what was sent and takes no more presses', () => {
    draw(
      message({
        cardAnswered: true,
        cardAnswer: { node: 'cancel', label: 'Vazgeç', values: {} },
      }),
    );
    const other = screen.getByRole('button', { name: 'Ayarla' });
    expect((other as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByLabelText('Konu') as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Vazgeç' }));
    expect(answerCard).not.toHaveBeenCalled();
  });

  const drawn = (tree: unknown, props: Record<string, unknown> = {}) => {
    const r = parseCard(tree);
    if (!r.ok) throw new Error('card refused');
    return { ...message(), props: { card: r.card, cardRev: 1, ...props } } as Message;
  };

  it('ticks a checklist item on an answered card without answering it again', async () => {
    tickCard.mockResolvedValue(message() as never);
    draw(
      drawn(
        {
          type: 'Card',
          children: [
            { type: 'Checkbox', name: 'qa', label: 'QA', onChangeAction: { type: 'tick' } },
            { type: 'Checkbox', name: 'copy', label: 'Metin', onChangeAction: { type: 'tick' } },
          ],
          confirm: { label: 'Bitti' },
        },
        {
          cardAnswered: true,
          cardAnswer: { node: 'confirm', label: 'Bitti', values: {} },
          cardTicks: { copy: true },
        },
      ),
    );
    expect(screen.getByRole('checkbox', { name: 'Metin' }).getAttribute('aria-checked')).toBe('true');
    const qa = screen.getByRole('checkbox', { name: 'QA' });
    fireEvent.click(qa);
    expect(qa.getAttribute('aria-checked')).toBe('true');
    await waitFor(() => expect(tickCard).toHaveBeenCalledWith('m1', { name: 'qa', value: true, rev: 1 }));
    expect(answerCard).not.toHaveBeenCalled();
    // Taken by the server before the conversation is read again: the box stays ticked.
    await waitFor(() => expect(tickCard.mock.results[0]?.type).toBe('return'));
    await Promise.resolve();
    expect(qa.getAttribute('aria-checked')).toBe('true');
  });

  it('draws a chart that also opens as a table of its numbers', () => {
    draw(
      drawn({
        type: 'Chart',
        data: [
          { day: 'Pzt', signups: 1200 },
          { day: 'Sal', signups: 1350 },
        ],
        series: [{ type: 'line', dataKey: 'signups', label: 'Kayıt' }],
        xAxis: 'day',
      }),
    );
    expect(screen.getByRole('img', { name: 'Kayıt' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /table|tablo/i }));
    expect(screen.getByRole('columnheader', { name: 'Kayıt' })).toBeTruthy();
    expect(screen.getByRole('cell', { name: 'Sal' })).toBeTruthy();
  });
  it('opens an event of a timeline on the card when its block is pressed, sending nothing', () => {
    draw(
      drawn({
        type: 'Timeline',
        events: [
          { label: 'Dişçi', start: '09:00', end: '10:00' },
          {
            label: 'Q4 gözden geçirme',
            start: '14:00',
            end: '15:30',
            caption: 'Priya ile',
            detail: '12 slayt',
          },
        ],
      }),
    );
    expect(screen.queryByText('12 slayt')).toBeNull();
    const block = screen.getByRole('button', { name: '14:00–15:30 Q4 gözden geçirme' });
    fireEvent.click(block);
    expect(block.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('12 slayt')).toBeTruthy();
    expect(screen.getByText('14:00–15:30 · Priya ile')).toBeTruthy();
    expect(answerCard).not.toHaveBeenCalled();
  });

  it('lists the events past the last lane under the track, each opening on the card', () => {
    draw(
      drawn({
        type: 'Timeline',
        events: ['A', 'B', 'C', 'D', 'E'].map((label) => ({
          label,
          start: '09:00',
          end: '10:00',
          detail: `${label} ayrıntı`,
        })),
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: /E$/ }));
    expect(screen.getByText('E ayrıntı')).toBeTruthy();
  });

  it('adds up the number fields as they change', () => {
    draw(
      drawn({
        type: 'Card',
        children: [
          { type: 'Input', name: 'a', inputType: 'number', defaultValue: '10', placeholder: 'A' },
          { type: 'Input', name: 'b', inputType: 'number', placeholder: 'B' },
          { type: 'Total', label: 'Toplam', of: ['a', 'b'], unit: 'sa' },
        ],
      }),
    );
    expect(screen.getByText(/^10\s+sa$/)).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText('B'), { target: { value: '2.5' } });
    expect(screen.getByText(/^12[.,]5\s+sa$/)).toBeTruthy();
  });
});
