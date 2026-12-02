import { useEffect } from 'react';
import type { AppSocket } from './tunnelSocket';

/** Without a key, a click or the pointer moving this long, the person counts as away from the screen. */
export const IDLE_MS = 3 * 60_000;
/** How often the server hears it again while the person stays; it lets go of a word not repeated. */
export const BEAT_MS = 60_000;

/** What the page shows and whether its person is there to see it. */
export interface ViewState {
  /** The conversation drawn in the chat or the room, if any. */
  thread: string | null;
  /** That chat or room is on screen, not covered by a page or a list. */
  shown: boolean;
  /** The window is visible and has the focus. */
  looking: boolean;
  idleMs: number;
}

/** The conversation the person reads now, or null when they do not see one. */
export function viewedThread(v: ViewState): string | null {
  return v.thread && v.shown && v.looking && v.idleMs < IDLE_MS ? v.thread : null;
}

const state = { thread: null as string | null, side: null as string | null, shown: false };
const listeners = new Set<() => void>();
const changed = () => {
  for (const l of listeners) l();
};

/** Says, while the component is drawn, which conversation it shows. */
export function useShownThread(threadId: string | null) {
  useEffect(() => {
    state.thread = threadId;
    changed();
    return () => {
      if (state.thread !== threadId) return;
      state.thread = null;
      changed();
    };
  }, [threadId]);
}

/** Says, while it is drawn, which conversation is shown beside the chat. */
export function useShownSideThread(threadId: string | null) {
  useEffect(() => {
    state.side = threadId;
    changed();
    return () => {
      if (state.side !== threadId) return;
      state.side = null;
      changed();
    };
  }, [threadId]);
}

/** Whether the chat or the room is on screen; a page over it or the list in its place hides it. */
export function useConversationShown(shown: boolean) {
  useEffect(() => {
    state.shown = shown;
    changed();
  }, [shown]);
}

const INPUT = ['keydown', 'pointerdown', 'pointermove', 'wheel', 'touchstart'] as const;

/**
 * Tells the server which conversation the person reads now, so their phone does not ring about a
 * reply they see coming in. Said again every `BEAT_MS` while it holds; null as soon as it stops.
 */
export function reportViewing(s: AppSocket): () => void {
  let lastInput = Date.now();
  let sent: string | null = null;
  let sentSide: string | null = null;
  const seen = (thread: string | null): string | null =>
    viewedThread({
      thread,
      shown: state.shown,
      looking: document.visibilityState === 'visible' && document.hasFocus(),
      idleMs: Date.now() - lastInput,
    });
  const now = () => seen(state.thread);
  const tell = (force = false) => {
    const next = s.connected ? now() : null;
    if (force || next !== sent) {
      sent = next;
      if (s.connected) s.emit('view', next);
    }
    // The conversation beside the chat is said apart, so a server that knows only the chat's
    // word reads it as before. Nothing is said of it while there is none.
    const side = s.connected ? seen(state.side) : null;
    if ((force && side !== null) || side !== sentSide) {
      sentSide = side;
      if (s.connected) s.emit('view:side', side);
    }
  };
  const onInput = () => {
    const wasIdle = Date.now() - lastInput >= IDLE_MS;
    lastInput = Date.now();
    if (wasIdle) tell();
  };
  const onChange = () => tell();
  // The server forgets a word not repeated; a view that holds is said again.
  const beat = setInterval(() => {
    if (now() !== null || seen(state.side) !== null) tell(true);
    else tell();
  }, BEAT_MS);
  // A new connection is a new socket the server knows nothing of yet.
  const onConnect = () => {
    sent = null;
    sentSide = null;
    tell(true);
  };
  listeners.add(onChange);
  for (const e of INPUT) window.addEventListener(e, onInput, { passive: true, capture: true });
  window.addEventListener('focus', onChange);
  window.addEventListener('blur', onChange);
  document.addEventListener('visibilitychange', onChange);
  s.on('connect', onConnect);
  if (s.connected) tell(true);
  return () => {
    clearInterval(beat);
    listeners.delete(onChange);
    for (const e of INPUT) window.removeEventListener(e, onInput, { capture: true });
    window.removeEventListener('focus', onChange);
    window.removeEventListener('blur', onChange);
    document.removeEventListener('visibilitychange', onChange);
    s.off('connect', onConnect);
  };
}
