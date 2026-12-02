import { FRAME_FIND } from '@leafbot/shared';
import type { FrameMessage } from '@/components/LiveFrame';
import type { Finder, FindResult } from './domFind';

/** How long a frame has to answer a search; an older page that does not know it never does. */
const ANSWER_MS = 1500;

/**
 * A finder for a page in a sandboxed frame, which the app cannot read: it asks the frame by message
 * (see `FRAME_FIND`), and `answer` is given what the frame sends back.
 */
export function frameFinder(target: {
  current: ((m: FrameMessage) => void) | null;
}): Finder & { answer(result: FindResult): void } {
  // One answer comes back for each search, in order.
  const waiting: ((r: FindResult) => void)[] = [];
  const ask = (query: string, step: number) =>
    new Promise<FindResult>((done) => {
      const timer = setTimeout(() => {
        const at = waiting.indexOf(resolve);
        if (at >= 0) waiting.splice(at, 1);
        done({ count: 0, index: -1 });
      }, ANSWER_MS);
      const resolve = (r: FindResult) => {
        clearTimeout(timer);
        done(r);
      };
      waiting.push(resolve);
      target.current?.({ jsonrpc: '2.0', method: FRAME_FIND, params: { query, step } });
    });
  return {
    search: ask,
    clear: () => void ask('', 0),
    answer: (result) => waiting.shift()?.(result),
  };
}
