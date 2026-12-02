import { afterEach, describe, expect, it, vi } from 'vitest';
import { botWindowAddress, linkedBot, openBotWindow, takeLinkedBot } from './botWindow';

afterEach(() => vi.restoreAllMocks());

describe('botu kendi penceresinde açma', () => {
  it('adres botun kimliğini sorguda taşır; yalnız düz karakterli kimlik kabul edilir', () => {
    expect(botWindowAddress('b_1', { origin: 'https://bot.example', pathname: '/' })).toBe(
      'https://bot.example/?bot=b_1',
    );
    expect(linkedBot('?bot=b_1')).toBe('b_1');
    expect(linkedBot('?bot=a/b')).toBeNull();
    expect(linkedBot('?bot=')).toBeNull();
    expect(linkedBot('?thread=x')).toBeNull();
  });

  it('açılan sayfa botu adresten bir kez alır ve adresten siler', () => {
    history.replaceState(null, '', '/?bot=b_9&x=1');
    expect(takeLinkedBot()).toBe('b_9');
    expect(location.search).toBe('?x=1');
    expect(takeLinkedBot()).toBeNull();
  });

  it('tarayıcıda yeni sekme açar', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    expect(await openBotWindow('b_2')).toBe(true);
    expect(open).toHaveBeenCalledWith(`${location.origin}${location.pathname}?bot=b_2`, '_blank', 'noopener');
  });
});
