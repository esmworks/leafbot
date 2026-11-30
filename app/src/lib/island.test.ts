import { describe, expect, it } from 'vitest';
import {
  afterAnswer,
  forgetIdle,
  hostRetryDelay,
  isIslandView,
  islandCardKind,
  islandKey,
  islandLayout,
  islandRetryDelay,
  islandServers,
  islandShapeOf,
  newArrivals,
  noteTurn,
  orderIslandCards,
  orderIslandWork,
  workingBots,
} from './island';

describe('islandShapeOf', () => {
  it('reads the bar and the notch the shell measured', () => {
    expect(islandShapeOf('?island=1&bar=37&notch=1')).toEqual({ bar: 37, notch: true });
    expect(islandShapeOf('?island=1&bar=24')).toEqual({ bar: 24, notch: false });
  });

  it('keeps a sane bar when the address says none or nonsense', () => {
    expect(islandShapeOf('?island=1')).toEqual({ bar: 32, notch: false });
    expect(islandShapeOf('?island=1&bar=900')).toEqual({ bar: 32, notch: false });
  });
});

describe('islandLayout', () => {
  it('is wider while bots are at work, to name the bot on either side of a notch', () => {
    expect(islandLayout('compact', { bar: 37, notch: true }, true).width).toBe(460);
    expect(islandLayout('compact', { bar: 24, notch: false }, true).width).toBe(300);
  });

  it('sits in the menu bar while small, wide enough to clear a notch', () => {
    expect(islandLayout('compact', { bar: 37, notch: true })).toEqual({ width: 312, height: 37, radius: 16 });
    expect(islandLayout('compact', { bar: 24, notch: false })).toEqual({
      width: 216,
      height: 24,
      radius: 12,
    });
  });

  it('grows by a line to show a new card, and opens as tall as the card', () => {
    expect(islandLayout('peek', { bar: 37, notch: true }).height).toBe(75);
    expect(islandLayout('open', { bar: 37, notch: true }).height).toBeNull();
  });
});

describe('newArrivals', () => {
  it('shows nothing on the first look, then only what is new', () => {
    expect(newArrivals(null, ['a', 'b'])).toEqual([]);
    expect(newArrivals(new Set(['a', 'b']), ['a', 'b', 'c'])).toEqual(['c']);
    expect(newArrivals(new Set(['a', 'b']), ['b'])).toEqual([]);
  });
});

describe('isIslandView', () => {
  it('is the page the shell opens for the strip', () => {
    expect(isIslandView('?island=1&bar=37')).toBe(true);
    expect(isIslandView('?quick=1')).toBe(false);
  });
});

describe('islandCardKind', () => {
  it('answers steps and questions in place and sends sign-ins to the chat', () => {
    expect(islandCardKind('tool')).toBe('tool');
    expect(islandCardKind('question')).toBe('question');
    expect(islandCardKind('login')).toBe('open');
  });
});

describe('afterAnswer', () => {
  it('goes on to the next question', () => {
    expect(afterAnswer(['', '', ''], 0, 'a')).toEqual({ answers: ['a', '', ''], next: 1 });
  });

  it('sends once every question has its answer', () => {
    expect(afterAnswer(['a', ''], 1, 'b')).toEqual({ answers: ['a', 'b'], next: null });
    expect(afterAnswer([''], 0, 'only')).toEqual({ answers: ['only'], next: null });
  });

  it('goes back to one left open after a question answered again earlier on', () => {
    expect(afterAnswer(['a', 'b', ''], 0, 'c')).toEqual({ answers: ['c', 'b', ''], next: 2 });
    expect(afterAnswer(['', 'b', 'c'], 2, 'd')).toEqual({ answers: ['', 'b', 'd'], next: 0 });
  });
});

describe('islandServers', () => {
  const here = { entry: { id: 'this-computer' }, hostId: 'h1' };
  const account = [{ id: 'h1' }, { id: 'r1' }, { id: 'r2' }];

  it('lists this computer once, first, then the account servers', () => {
    expect(islandServers(here, account).map((s) => s.id)).toEqual(['this-computer', 'r1', 'r2']);
  });

  it('takes the account servers alone where this computer runs none', () => {
    expect(islandServers(null, account).map((s) => s.id)).toEqual(['h1', 'r1', 'r2']);
  });

  it('leaves out the servers turned off', () => {
    expect(islandServers(here, account, (id) => id !== 'r1').map((s) => s.id)).toEqual([
      'this-computer',
      'r2',
    ]);
  });
});

describe('orderIslandCards', () => {
  const card = (serverId: string, createdAt: string) => ({ serverId, createdAt });

  it('puts the open server first, each server oldest first', () => {
    const cards = [card('a', '3'), card('b', '1'), card('a', '2'), card('b', '4')];
    expect(orderIslandCards(cards, 'b')).toEqual([
      card('b', '1'),
      card('b', '4'),
      card('a', '2'),
      card('a', '3'),
    ]);
  });

  it('keeps the oldest first when no server is open', () => {
    expect(orderIslandCards([card('a', '2'), card('b', '1')], null)).toEqual([
      card('b', '1'),
      card('a', '2'),
    ]);
  });
});

describe('islandKey and islandRetryDelay', () => {
  it('keeps the same card id on two servers apart', () => {
    expect(islandKey('a', '1')).not.toBe(islandKey('b', '1'));
  });

  it('waits longer each time, up to five minutes', () => {
    expect(islandRetryDelay(0)).toBe(2000);
    expect(islandRetryDelay(3)).toBe(16_000);
    expect(islandRetryDelay(20)).toBe(300_000);
  });
});

describe('noteTurn', () => {
  it('keeps the conversation a bot works in, and lets it go when that turn ends', () => {
    const busy = new Map<string, string>();
    noteTurn(busy, { botId: 'b', threadId: 'routine', state: 'running' });
    expect(busy.get('b')).toBe('routine');
    noteTurn(busy, { botId: 'b', threadId: 'routine', state: 'idle' });
    expect(busy.has('b')).toBe(false);
  });

  it('keeps the latest busy conversation when another one of the bot ends', () => {
    const busy = new Map([['b', 'ticket']]);
    noteTurn(busy, { botId: 'b', threadId: 'main', state: 'idle' });
    expect(busy.get('b')).toBe('ticket');
  });

  it('does not count a turn that waits on a card as work', () => {
    const busy = new Map<string, string>();
    noteTurn(busy, { botId: 'b', threadId: 'main', state: 'waiting' });
    expect(busy.size).toBe(0);
  });
});

describe('workingBots', () => {
  const summary = (botId: string, state: string, threadId: string | null = `${botId}-main`) => ({
    botId,
    threadId,
    state,
  });

  it('lists the bots with a turn running or queued, in the order the server lists them', () => {
    expect(
      workingBots(
        [summary('a', 'idle'), summary('b', 'running'), summary('c', 'waiting'), summary('d', 'queued')],
        new Map(),
      ),
    ).toEqual([
      { botId: 'b', threadId: 'b-main' },
      { botId: 'd', threadId: 'd-main' },
    ]);
  });

  it('opens the conversation the bot was seen at work in, else its main one, else none', () => {
    expect(
      workingBots([summary('a', 'running'), summary('b', 'running', null)], new Map([['a', 'routine']])),
    ).toEqual([
      { botId: 'a', threadId: 'routine' },
      { botId: 'b', threadId: null },
    ]);
  });
});

describe('orderIslandWork', () => {
  it('puts the bots of the server open in the window first, the rest as they were', () => {
    const w = (serverId: string, botId: string) => ({ serverId, botId });
    expect(orderIslandWork([w('x', '1'), w('y', '2'), w('x', '3')], 'y')).toEqual([
      w('y', '2'),
      w('x', '1'),
      w('x', '3'),
    ]);
  });
});

describe('forgetIdle', () => {
  it('forgets the conversation of a bot the server shows idle, for an end that was missed', () => {
    const busy = new Map([
      ['a', 'routine'],
      ['b', 'ticket'],
    ]);
    forgetIdle(busy, [
      { botId: 'a', state: 'idle' },
      { botId: 'b', state: 'running' },
    ]);
    expect([...busy]).toEqual([['b', 'ticket']]);
  });
});

describe('hostRetryDelay', () => {
  it("lists again soon while this computer's server has no id at the account, then gives up", () => {
    const here = { hostId: null };
    expect([0, 1, 2, 3, 4, 5, 6].map((n) => hostRetryDelay(here, 2, n))).toEqual([
      5000,
      10_000,
      20_000,
      40_000,
      60_000,
      60_000,
      null,
    ]);
  });

  it('does not once the id is known, without this computer, or with no servers at the account', () => {
    expect(hostRetryDelay({ hostId: 'h' }, 2, 0)).toBeNull();
    expect(hostRetryDelay(null, 2, 0)).toBeNull();
    expect(hostRetryDelay({ hostId: null }, 0, 0)).toBeNull();
  });
});
