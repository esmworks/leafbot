import { describe, expect, it } from 'vitest';
import { FrameKeys } from './frame-keys';

describe('çerçeve anahtarları', () => {
  it('bir dakika sonra hiçbir şey açmaz', () => {
    let now = 1_000;
    const keys = new FrameKeys(() => now);
    const key = keys.issue('u1', '/api/apps/m1/frame');
    now += 60_000;
    expect(keys.take(key, `/api/apps/m1/frame?fk=${key}`, true)).toBeNull();
  });

  it('süresi içinde istendiği adresi bir kez, isteyen kişi olarak açar', () => {
    const keys = new FrameKeys(() => 0);
    const key = keys.issue('u1', '/api/page-apps/a1/page?theme=dark');
    expect(keys.take(key, `/api/page-apps/a1/page?theme=dark&fk=${key}`, true)).toEqual({
      userId: 'u1',
      kind: 'local',
    });
    expect(keys.take(key, `/api/page-apps/a1/page?theme=dark&fk=${key}`, true)).toBeNull();
  });

  it('bu bilgisayarın anahtarı loopback dışından açmaz ve yanlış denemede biter', () => {
    const keys = new FrameKeys(() => 0);
    const key = keys.issue('u1', '/api/page-apps/a1/page', 'local');
    expect(keys.take(key, `/api/page-apps/a1/page?fk=${key}`, false)).toBeNull();
    expect(keys.take(key, `/api/page-apps/a1/page?fk=${key}`, true)).toBeNull();
  });

  it('genel adresin anahtarı loopback dışından da bir kez açar', () => {
    const keys = new FrameKeys(() => 0);
    const key = keys.issue('u2', '/api/bots/b1/library/page?path=a.jsx', 'public');
    expect(keys.take(key, `/api/bots/b1/library/page?path=a.jsx&fk=${key}`, false)).toEqual({
      userId: 'u2',
      kind: 'public',
    });
    expect(keys.take(key, `/api/bots/b1/library/page?path=a.jsx&fk=${key}`, false)).toBeNull();
  });

  it('tünelden istenen anahtarlar bu bilgisayarın anahtarlarını düşürmez', () => {
    const keys = new FrameKeys(() => 0);
    const local = keys.issue('u1', '/api/page-apps/a1/page', 'local');
    for (let i = 0; i < 500; i++) keys.issue('u2', `/api/page-apps/p${i}/page`, 'public');
    expect(keys.take(local, `/api/page-apps/a1/page?fk=${local}`, true)).toEqual({
      userId: 'u1',
      kind: 'local',
    });
  });
});
