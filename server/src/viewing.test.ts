import { describe, expect, it } from 'vitest';
import { VIEW_TTL_MS, Viewers } from './viewing';

describe('Viewers', () => {
  it('names the people looking at a conversation, not at another', () => {
    const v = new Viewers();
    v.set('s1', 'ann', 'thread-a', 0);
    v.set('s2', 'bob', 'thread-b', 0);
    expect([...v.looking('thread-a', 1)]).toEqual(['ann']);
    expect([...v.looking('thread-b', 1)]).toEqual(['bob']);
  });

  it('forgets a page that stopped saying so', () => {
    const v = new Viewers();
    v.set('s1', 'ann', 'thread-a', 0);
    expect(v.looking('thread-a', VIEW_TTL_MS - 1).size).toBe(1);
    expect(v.looking('thread-a', VIEW_TTL_MS).size).toBe(0);
  });

  it('keeps a page that says it again', () => {
    const v = new Viewers();
    v.set('s1', 'ann', 'thread-a', 0);
    v.set('s1', 'ann', 'thread-a', VIEW_TTL_MS - 1);
    expect(v.looking('thread-a', VIEW_TTL_MS + 1).size).toBe(1);
  });

  it('lets go when the page looks away, moves on or closes', () => {
    const v = new Viewers();
    v.set('s1', 'ann', 'thread-a', 0);
    v.set('s1', 'ann', null, 1);
    expect(v.looking('thread-a', 2).size).toBe(0);

    v.set('s1', 'ann', 'thread-a', 3);
    v.set('s1', 'ann', 'thread-b', 4);
    expect(v.looking('thread-a', 5).size).toBe(0);

    v.set('s1', 'ann', 'thread-a', 6);
    v.drop('s1');
    expect(v.looking('thread-a', 7).size).toBe(0);
  });

  it('still counts a person whose other page looks there', () => {
    const v = new Viewers();
    v.set('s1', 'ann', 'thread-a', 0);
    v.set('s2', 'ann', 'thread-a', 0);
    v.drop('s1');
    expect([...v.looking('thread-a', 1)]).toEqual(['ann']);
  });

  it('counts the conversation beside the chat apart from the chat, and lets both go on close', () => {
    const v = new Viewers();
    v.set('s1', 'ann', 'thread-a', 0);
    v.set('s1', 'ann', 'thread-b', 0, 'side');
    expect([...v.looking('thread-a', 1)]).toEqual(['ann']);
    expect([...v.looking('thread-b', 1)]).toEqual(['ann']);

    v.set('s1', 'ann', null, 2, 'side');
    expect(v.looking('thread-b', 3).size).toBe(0);
    expect(v.looking('thread-a', 3).size).toBe(1);

    v.set('s1', 'ann', 'thread-b', 4, 'side');
    v.drop('s1');
    expect(v.looking('thread-a', 5).size).toBe(0);
    expect(v.looking('thread-b', 5).size).toBe(0);
  });

  it('takes nothing that is not an id', () => {
    const v = new Viewers();
    v.set('s1', 'ann', 42, 0);
    v.set('s2', 'ann', 'x'.repeat(65), 0);
    v.set('s3', 'ann', '../a', 0);
    expect(v.looking('42', 1).size).toBe(0);
    expect(v.looking('../a', 1).size).toBe(0);
  });
});
