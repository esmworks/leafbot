import { describe, expect, it } from 'vitest';
import { FrameKeys } from './frame-keys';

describe('çerçeve anahtarları', () => {
  it('bir dakika sonra hiçbir şey açmaz', () => {
    let now = 1_000;
    const keys = new FrameKeys(() => now);
    const key = keys.issue('u1', '/api/apps/m1/frame');
    now += 60_000;
    expect(keys.take(key, `/api/apps/m1/frame?fk=${key}`)).toBeNull();
  });

  it('süresi içinde istendiği adresi bir kez, isteyen kişi olarak açar', () => {
    const keys = new FrameKeys(() => 0);
    const key = keys.issue('u1', '/api/page-apps/a1/page?theme=dark');
    expect(keys.take(key, `/api/page-apps/a1/page?theme=dark&fk=${key}`)).toBe('u1');
    expect(keys.take(key, `/api/page-apps/a1/page?theme=dark&fk=${key}`)).toBeNull();
  });
});
