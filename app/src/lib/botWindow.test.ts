import { afterEach, describe, expect, it, vi } from 'vitest';
import { botWindowAddress, linkedBot, openBotWindow, ownWindowPossible, takeLinkedBot } from './botWindow';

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

  it('masaüstünde yalnız bu bilgisayarın sunucusunda sunulur; başka sunucuda hiç gösterilmez', () => {
    const shell = { openBot: async () => true };
    // A browser opens a new tab on any server.
    expect(ownWindowPossible(null, null)).toBe(true);
    expect(ownWindowPossible({ local: false }, null)).toBe(true);
    // The desktop app: this computer's server, reached directly or through its local tunnel.
    expect(ownWindowPossible(null, shell)).toBe(true);
    expect(ownWindowPossible({ local: true }, shell)).toBe(true);
    // An account's server, and a shell older than the feature.
    expect(ownWindowPossible({ local: false }, shell)).toBe(false);
    expect(ownWindowPossible(null, {})).toBe(false);
  });
});
