import { describe, expect, it } from 'vitest';
import {
  afterAnswer,
  isIslandView,
  islandCardKind,
  islandKey,
  islandLayout,
  islandRetryDelay,
  islandServers,
  islandShapeOf,
  newArrivals,
  orderIslandCards,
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
