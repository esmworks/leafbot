import { afterEach, describe, expect, it, vi } from 'vitest';
import { follow, type Follower } from './BotAvatar';

const avatarAt = (left: number) => {
  const el = document.createElement('span');
  el.getBoundingClientRect = () =>
    ({ left, top: 0, width: 40, height: 40, right: left + 40, bottom: 40 }) as DOMRect;
  const looks: unknown[] = [];
  const f = {
    el,
    mounted: { update: (u: { lookAt: unknown }) => looks.push(u.lookAt) },
    eyes: { x: 0.5, y: 0.5 },
  };
  return { f: f as unknown as Follower, looks };
};

afterEach(() => vi.unstubAllGlobals());

describe('avatars following the pointer', () => {
  it('share one listener and one frame, and each looks from its own place', () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => frames.push(fn));
    const added = vi.spyOn(window, 'addEventListener');
    const removed = vi.spyOn(window, 'removeEventListener');
    const a = avatarAt(0);
    const b = avatarAt(500);
    const stopA = follow(a.f);
    const stopB = follow(b.f);
    expect(added.mock.calls.filter(([type]) => type === 'pointermove')).toHaveLength(1);

    window.dispatchEvent(new MouseEvent('pointermove', { clientX: 250, clientY: 20 }));
    window.dispatchEvent(new MouseEvent('pointermove', { clientX: 260, clientY: 20 }));
    expect(frames).toHaveLength(1);
    frames[0]!(0);
    expect(a.looks).toHaveLength(1);
    expect(b.looks).toHaveLength(1);
    expect(a.looks[0]).not.toEqual(b.looks[0]);

    stopA();
    expect(removed.mock.calls.filter(([type]) => type === 'pointermove')).toHaveLength(0);
    stopB();
    expect(removed.mock.calls.filter(([type]) => type === 'pointermove')).toHaveLength(1);
    // Each goes back to its own looks when it stops following.
    expect(a.looks.at(-1)).toBeNull();
    expect(b.looks.at(-1)).toBeNull();
  });
});
