import { FRAME_FIND_OPEN, FRAME_FIND_RESULT } from '@leafbot/shared';
import { useCallback, useState, type KeyboardEvent } from 'react';
import type { FrameMessage } from '@/components/LiveFrame';
import type { FindResult } from '@/lib/domFind';
import { frameFinder } from '@/lib/frameFind';

/** Whether a key press is ⌘F / Ctrl+F. */
export const isFindKey = (e: {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}) => (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'f';

/**
 * Find in a page that runs in a sandboxed frame: the frame passes ⌘F up (the key never reaches the
 * app from inside it), the find bar asks it by message, and ⌘F pressed on the card around the frame
 * opens the bar as well. Give `postRef` and `onNotify` to the frame.
 */
export function usePageFind() {
  // A plain object, as the frame fills it in: the page is not drawn from what it holds.
  const [postRef] = useState<{ current: ((m: FrameMessage) => void) | null }>(() => ({ current: null }));
  const [finder] = useState(() => frameFinder(postRef));
  const [open, setOpen] = useState(false);
  const onNotify = useCallback(
    (method: string, params: Record<string, unknown>) => {
      if (method === FRAME_FIND_RESULT) finder.answer(params as unknown as FindResult);
      else if (method === FRAME_FIND_OPEN) setOpen(true);
    },
    [finder],
  );
  const onKeyDown = useCallback((e: KeyboardEvent) => {
    if (!isFindKey(e)) return;
    e.preventDefault();
    e.stopPropagation();
    setOpen(true);
  }, []);
  return { postRef, onNotify, onKeyDown, finder, open, setOpen };
}
