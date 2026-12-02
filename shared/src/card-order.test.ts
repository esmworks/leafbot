import { describe, expect, it } from 'vitest';
import { cardsUnderReplies } from './card-order';

const row = (id: string, role: string, turnId: string | null, props: Record<string, unknown> = {}) => ({
  id,
  role,
  turnId,
  props,
});
const ids = (rows: { id: string }[]) => rows.map((r) => r.id);

describe('cards under replies', () => {
  it('puts a WhatsApp draft card under the reply of the turn that made it', () => {
    const rows = [
      row('run', 'user', 't1'),
      row('card', 'approval', null, { approvalId: 'a', afterTurn: 't1' }),
      row('reply', 'assistant', 't1'),
      row('next', 'user', 't2'),
    ];
    expect(ids(cardsUnderReplies(rows))).toEqual(['run', 'reply', 'card', 'next']);
  });

  it('puts a draft card of a routine run from its own conversation under the run report', () => {
    // The run works in the routine's conversation; the card and the report copy land in the main one.
    const rows = [
      row('card', 'approval', null, { approvalId: 'a', afterRun: 'r1' }),
      row('other', 'assistant', 't9'),
      row('report', 'assistant', null, { routineReport: true, routineRunId: 'r1' }),
    ];
    expect(ids(cardsUnderReplies(rows))).toEqual(['other', 'report', 'card']);
  });

  it('puts a mail draft card under its turn reply', () => {
    const rows = [
      row('draft', 'system', 't1', { mailDraft: { connectionId: 'c', draftId: 'd' } }),
      row('reply', 'assistant', 't1'),
    ];
    expect(ids(cardsUnderReplies(rows))).toEqual(['reply', 'draft']);
  });

  it('keeps several cards of one turn in the order they were made', () => {
    const rows = [
      row('a', 'approval', null, { afterTurn: 't1' }),
      row('b', 'approval', null, { afterTurn: 't1' }),
      row('reply', 'assistant', 't1'),
    ];
    expect(ids(cardsUnderReplies(rows))).toEqual(['reply', 'a', 'b']);
  });

  it('leaves the card in place while its reply is still being written', () => {
    const rows = [row('run', 'user', 't1'), row('card', 'approval', null, { afterTurn: 't1' })];
    expect(cardsUnderReplies(rows)).toBe(rows);
  });

  it('leaves a card that holds its turn where it was asked', () => {
    // The bot waits for that answer, so what it wrote next belongs below the card.
    const rows = [row('card', 'approval', 't1', { approvalId: 'a' }), row('reply', 'assistant', 't1')];
    expect(cardsUnderReplies(rows)).toBe(rows);
  });

  it('leaves a card made for another conversation turn alone', () => {
    const rows = [row('card', 'approval', null, { afterTurn: 'elsewhere' }), row('reply', 'assistant', 't1')];
    expect(cardsUnderReplies(rows)).toBe(rows);
  });
});
