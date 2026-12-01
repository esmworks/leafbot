import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppSocket } from './tunnelSocket';
import {
  BEAT_MS,
  IDLE_MS,
  reportViewing,
  useConversationShown,
  useShownThread,
  viewedThread,
} from './viewing';

describe('viewedThread', () => {
  const base = { thread: 't1', shown: true, looking: true, idleMs: 0 };

  it('is the conversation on screen while the person is there', () => {
    expect(viewedThread(base)).toBe('t1');
  });

  it('is none when the window is away, the chat hidden or the person idle', () => {
    expect(viewedThread({ ...base, looking: false })).toBeNull();
    expect(viewedThread({ ...base, shown: false })).toBeNull();
    expect(viewedThread({ ...base, idleMs: IDLE_MS })).toBeNull();
    expect(viewedThread({ ...base, thread: null })).toBeNull();
  });
});

describe('reportViewing', () => {
  let focused = true;
  const sent: (string | null)[] = [];
  const handlers = new Map<string, () => void>();
  const socket = {
    connected: true,
    emit: (_e: string, id: string | null) => void sent.push(id),
    on: (e: string, h: () => void) => void handlers.set(e, h),
    off: (e: string) => void handlers.delete(e),
  } as unknown as AppSocket;

  beforeEach(() => {
    vi.useFakeTimers();
    focused = true;
    sent.length = 0;
    vi.spyOn(document, 'hasFocus').mockImplementation(() => focused);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('says which conversation is read, again while it holds, and none when the person leaves', () => {
    const shown = renderHook(() => useConversationShown(true));
    const thread = renderHook(({ id }) => useShownThread(id), { initialProps: { id: 't1' } });
    const stop = reportViewing(socket);
    expect(sent).toEqual(['t1']);

    // The server lets go of a word not repeated.
    vi.advanceTimersByTime(BEAT_MS);
    expect(sent).toEqual(['t1', 't1']);

    thread.rerender({ id: 't2' });
    expect(sent.at(-1)).toBe('t2');

    focused = false;
    window.dispatchEvent(new Event('blur'));
    expect(sent.at(-1)).toBeNull();

    focused = true;
    window.dispatchEvent(new Event('focus'));
    expect(sent.at(-1)).toBe('t2');

    // Nobody at the keys: the next beat takes the view back, and a key brings it back at once.
    vi.advanceTimersByTime(IDLE_MS + BEAT_MS);
    expect(sent.at(-1)).toBeNull();
    window.dispatchEvent(new KeyboardEvent('keydown'));
    expect(sent.at(-1)).toBe('t2');

    stop();
    thread.unmount();
    shown.unmount();
  });

  it('counts no conversation while a page covers the chat', () => {
    const shown = renderHook(({ on }) => useConversationShown(on), { initialProps: { on: false } });
    const thread = renderHook(() => useShownThread('t1'));
    const stop = reportViewing(socket);
    expect(sent.filter((x) => x !== null)).toEqual([]);
    shown.rerender({ on: true });
    expect(sent.at(-1)).toBe('t1');
    stop();
    thread.unmount();
    shown.unmount();
  });

  it('tells a new connection again', () => {
    const shown = renderHook(() => useConversationShown(true));
    const thread = renderHook(() => useShownThread('t1'));
    const stop = reportViewing(socket);
    sent.length = 0;
    handlers.get('connect')?.();
    expect(sent).toEqual(['t1']);
    stop();
    thread.unmount();
    shown.unmount();
  });
});
