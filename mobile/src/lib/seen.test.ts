import { describe, expect, it, vi } from 'vitest';

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { setItem: () => Promise.resolve(), getItem: () => Promise.resolve(null) },
}));

const { isUnread, markRead, markSeen, nextSeen, sharedSeen, syncSeen, unreadBots } = await import('./seen');

describe('seen', () => {
  it('marks a bot unread only after a reply the person has not seen', () => {
    const s = { botId: 'b1', repliedAt: '2026-11-15T10:00:00.000Z' };
    expect(isUnread(s, null)).toBe(false);
    expect(isUnread(s, {})).toBe(true);
    expect(isUnread(s, { b1: '2026-11-15T10:00:00.000Z' })).toBe(false);
    expect(isUnread(s, { b1: '2026-11-15T09:00:00.000Z' })).toBe(true);
    expect(isUnread({ botId: 'b1', repliedAt: null }, {})).toBe(false);
  });

  it('takes the first list as read and forgets bots that are gone', () => {
    const list = [
      { botId: 'b1', repliedAt: 'x' },
      { botId: 'b2', repliedAt: null },
    ];
    expect(nextSeen(null, list)).toEqual({ b1: 'x', b2: '' });
    expect(nextSeen({ b1: 'a', b3: 'c' }, list)).toEqual({ b1: 'a' });
    const same = { b1: 'a' };
    expect(nextSeen(same, list)).toBe(same);
  });

  it('only moves a mark forward', () => {
    const seen = { b1: 'b' };
    expect(markRead(seen, 'b1', 'a')).toBe(seen);
    expect(markRead(seen, 'b1', 'c')).toEqual({ b1: 'c' });
    expect(markRead(seen, 'b2', 'a')).toEqual({ b1: 'b', b2: 'a' });
  });

  it('counts the bots with unread replies for the icon', () => {
    const list = [
      { botId: 'b1', repliedAt: 'b' },
      { botId: 'b2', repliedAt: 'a' },
      { botId: 'b3', repliedAt: null },
    ];
    expect(unreadBots(list, null)).toEqual([]);
    expect(unreadBots(list, { b1: 'a', b2: 'a' })).toEqual(['b1']);
    expect(unreadBots(list, {})).toEqual(['b1', 'b2']);
  });

  it("uses the server's marks for every device, with those still being sent on top", () => {
    const list = [
      { botId: 'b1', repliedAt: 'y', readAt: 'x' },
      { botId: 'b2', repliedAt: 'y', readAt: null },
    ];
    expect(sharedSeen(list)).toEqual({ b1: 'x', b2: '' });
    expect(sharedSeen(list, new Map([['b2', 'y']]))).toEqual({ b1: 'x', b2: 'y' });
    expect(unreadBots(list, sharedSeen(list))).toEqual(['b1', 'b2']);
  });

  it('sends a read to a server that keeps marks, and a list fetched meanwhile does not undo it', async () => {
    const origin = 'https://kept.example';
    const sent: unknown[] = [];
    let answer: () => void = () => {};
    const sender = (marks: unknown) => {
      sent.push(marks);
      return new Promise<void>((resolve) => (answer = resolve));
    };
    const stale = [{ botId: 'b1', repliedAt: 'y', readAt: 'x' }];
    syncSeen(origin, stale);
    markSeen(origin, 'b1', 'y', sender);
    markSeen(origin, 'b1', 'y', sender);
    expect(sent).toEqual([[{ botId: 'b1', at: 'y' }]]);

    // The list asked for before the mark got there still has the old one: the bot stays read here,
    // so opening it again sends nothing more.
    syncSeen(origin, stale);
    markSeen(origin, 'b1', 'y', sender);
    expect(sent).toHaveLength(1);

    answer();
    await new Promise((r) => setTimeout(r, 0));
    syncSeen(origin, [{ botId: 'b1', repliedAt: 'z', readAt: 'y' }]);
    markSeen(origin, 'b1', 'z', sender);
    expect(sent).toEqual([[{ botId: 'b1', at: 'y' }], [{ botId: 'b1', at: 'z' }]]);
  });
});
