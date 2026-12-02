import { FRAME_FIND, FRAME_FIND_OPEN, FRAME_FIND_RESULT, frameDocument } from '@leafbot/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// The finder is a script the server puts in each framed page. It is run here the way the frame
// would: it answers the window that embeds it, which in a test is this window itself.
const results: { count: number; index: number }[] = [];
let opened = 0;
const listen = (e: MessageEvent) => {
  const m = e.data as { method?: string; params?: { count: number; index: number } } | null;
  if (m?.method === FRAME_FIND_RESULT) results.push(m.params!);
  if (m?.method === FRAME_FIND_OPEN) opened++;
};

const ask = async (query: string, step: number) => {
  window.dispatchEvent(
    new MessageEvent('message', {
      data: { jsonrpc: '2.0', method: FRAME_FIND, params: { query, step } },
      source: window,
    }),
  );
  await new Promise((r) => setTimeout(r, 5));
  return results.at(-1)!;
};

describe('the finder in a framed page', () => {
  beforeAll(() => {
    document.body.innerHTML = '<p>Rapor ve rapor özeti</p><script>var rapor = 1</script><p>Son RAPOR</p>';
    const doc = frameDocument('<p>x</p>', "default-src 'none'", { reportSize: true });
    const script = [...doc.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]!).at(-1)!;
    window.addEventListener('message', listen);
    new Function(script)();
  });
  afterAll(() => window.removeEventListener('message', listen));

  it('counts matches without regard to case, leaves script text out, and steps round', async () => {
    expect(await ask('rapor', 0)).toEqual({ count: 3, index: 0 });
    expect(await ask('rapor', 1)).toEqual({ count: 3, index: 1 });
    expect(await ask('rapor', 1)).toEqual({ count: 3, index: 2 });
    expect(await ask('rapor', 1)).toEqual({ count: 3, index: 0 });
    expect(await ask('rapor', -1)).toEqual({ count: 3, index: 2 });
  });

  it('reports no match, and clears on an empty query', async () => {
    expect(await ask('yokböyle', 0)).toEqual({ count: 0, index: -1 });
    expect(await ask('', 0)).toEqual({ count: 0, index: -1 });
  });

  it('passes ⌘F up to the app', async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', metaKey: true }));
    await new Promise((r) => setTimeout(r, 5));
    expect(opened).toBe(1);
  });

  it('is only in a page the app frames, not one opened to print', () => {
    expect(frameDocument('<p>x</p>', "default-src 'none'", { reportSize: false })).not.toContain(FRAME_FIND);
  });
});
