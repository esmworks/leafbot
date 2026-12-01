import { describe, expect, it } from 'vitest';
import { badgeBots } from '@/components/sidebar/mutes';

describe('the icon count', () => {
  const now = 1_000_000;

  it('leaves out muted bots, as the computer does', () => {
    expect(badgeBots(['a', 'b', 'c'], { b: null }, now)).toEqual(['a', 'c']);
  });

  it('counts a bot again once its mute has run out', () => {
    expect(badgeBots(['a', 'b'], { a: now + 1, b: now - 1 }, now)).toEqual(['b']);
  });
});
