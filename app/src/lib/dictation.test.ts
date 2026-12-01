import { describe, expect, it } from 'vitest';
import { dictationError, isDictationKey, spokenLanguage, voiceNoteName } from './dictation';

describe('dictationError', () => {
  it('says where to turn the microphone on when permission is refused', () => {
    expect(dictationError('NotAllowedError', 'Permission denied', false).key).toBe('chat.micDenied');
    expect(dictationError('SecurityError', 'x', false).key).toBe('chat.micDenied');
    expect(dictationError('not-allowed', 'not-allowed', false).key).toBe('chat.micDenied');
  });

  it('points the desktop app at the system settings instead', () => {
    expect(dictationError('NotAllowedError', 'x', true).key).toBe('chat.micDeniedDesktop');
  });

  it('tells a missing microphone from a busy one', () => {
    expect(dictationError('NotFoundError', 'x', false).key).toBe('chat.micMissing');
    expect(dictationError('NotReadableError', 'x', false).key).toBe('chat.micBusy');
    expect(dictationError('AbortError', 'x', false).key).toBe('chat.micBusy');
  });

  it('keeps the browser message for anything else', () => {
    expect(dictationError('TypeError', 'odd', false)).toEqual({ message: 'odd' });
  });
});

describe('spokenLanguage', () => {
  it('asks for the app language, a set one, or none so the service can tell', () => {
    expect(spokenLanguage('app', 'tr')).toBe('tr');
    expect(spokenLanguage('en', 'tr')).toBe('en');
    expect(spokenLanguage('auto', 'tr')).toBeUndefined();
  });
});

describe('isDictationKey', () => {
  const key = (over: Partial<Parameters<typeof isDictationKey>[0]>) => ({
    key: 'd',
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    defaultPrevented: false,
    isComposing: false,
    ...over,
  });

  it('is ⌘D on a Mac and Ctrl+D elsewhere, and never the Mac text field\u2019s own Ctrl+D', () => {
    expect(isDictationKey(key({ metaKey: true }), true)).toBe(true);
    expect(isDictationKey(key({ ctrlKey: true }), true)).toBe(false);
    expect(isDictationKey(key({ ctrlKey: true }), false)).toBe(true);
    expect(isDictationKey(key({ metaKey: true }), false)).toBe(false);
    expect(isDictationKey(key({ metaKey: true, key: 'D' }), true)).toBe(true);
  });

  it('leaves other D chords, a key already taken and composing text alone', () => {
    expect(isDictationKey(key({}), true)).toBe(false);
    expect(isDictationKey(key({ metaKey: true, shiftKey: true }), true)).toBe(false);
    expect(isDictationKey(key({ metaKey: true, altKey: true }), true)).toBe(false);
    expect(isDictationKey(key({ metaKey: true, defaultPrevented: true }), true)).toBe(false);
    expect(isDictationKey(key({ metaKey: true, isComposing: true }), true)).toBe(false);
    expect(isDictationKey(key({ metaKey: true, key: 'f' }), true)).toBe(false);
  });
});

describe('voiceNoteName', () => {
  it('starts with voice- so the server writes the note out, and takes the extension of the format', () => {
    const at = new Date(2026, 11, 2, 9, 5, 7);
    expect(voiceNoteName('audio/webm;codecs=opus', at)).toBe('voice-20261202-090507.webm');
    expect(voiceNoteName('audio/mp4', at)).toBe('voice-20261202-090507.m4a');
    expect(voiceNoteName('audio/ogg;codecs=opus', at)).toBe('voice-20261202-090507.ogg');
  });
});
