import type { Bot } from '@leafbot/shared';
import { describe, expect, it } from 'vitest';
import { SEND_LINK_MAX, sendLinkBot, sendLinkText } from './sendLink';

const bot = (over: Partial<Bot>) =>
  ({ id: 'b', name: 'Bot', isManager: false, archivedAt: null, ...over }) as Bot;

describe('leafbot://send links', () => {
  const bots = [
    bot({ id: 'a1', name: 'Yazar' }),
    bot({ id: 'm1', name: 'Yönetici', isManager: true }),
    bot({ id: 'old', name: 'Eski', archivedAt: '2026-01-01T00:00:00.000Z' }),
  ];

  it('picks the bot by id or by name in any case, and the manager when none is named', () => {
    expect(sendLinkBot(bots, 'a1')?.id).toBe('a1');
    expect(sendLinkBot(bots, 'yazar')?.id).toBe('a1');
    expect(sendLinkBot(bots, undefined)?.id).toBe('m1');
    expect(sendLinkBot(bots, '  ')?.id).toBe('m1');
    expect(sendLinkBot([bots[0]!], undefined)?.id).toBe('a1');
  });

  it('opens no bot for a name there is none of, nor an archived one', () => {
    expect(sendLinkBot(bots, 'Kimse')).toBeNull();
    expect(sendLinkBot(bots, 'Eski')).toBeNull();
    expect(sendLinkBot([], undefined)).toBeNull();
  });

  it('puts a shared address under the text once, and cuts what a message cannot hold', () => {
    expect(sendLinkText('Bunu oku', 'https://example.com/a')).toBe('Bunu oku\n\nhttps://example.com/a');
    expect(sendLinkText('Bak https://example.com/a', 'https://example.com/a')).toBe(
      'Bak https://example.com/a',
    );
    expect(sendLinkText(undefined, 'https://example.com/a')).toBe('https://example.com/a');
    expect(sendLinkText('  ', undefined)).toBe('');
    expect(sendLinkText('x'.repeat(SEND_LINK_MAX + 5), undefined)).toHaveLength(SEND_LINK_MAX);
  });
});
