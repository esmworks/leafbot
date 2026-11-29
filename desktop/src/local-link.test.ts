import { describe, expect, it } from 'vitest';
import { accountNamer, localLinker, type LocalLinkDeps } from './local-link';

function setup(opts: { linked?: boolean; session?: string | null; refuse?: boolean; fail?: boolean } = {}) {
  const calls: string[] = [];
  let linked = opts.linked ?? false;
  let session = opts.session === undefined ? 'tok-1' : opts.session;
  const deps: LocalLinkDeps = {
    state: async () => ({ linked, hostId: linked ? 'host-1' : null }),
    session: () => session,
    installCode: async (name) => {
      calls.push(`code:${name}`);
      if (opts.fail) throw new Error('unreachable');
      return 'C0DE';
    },
    link: async (code, name) => {
      calls.push(`link:${code}:${name}`);
      if (opts.refuse) return false;
      linked = true;
      return true;
    },
    name: () => 'Mac',
    warn: (m) => calls.push(`warn:${m}`),
  };
  return {
    calls,
    linked: () => linked,
    unlink: () => (linked = false),
    signIn: (s: string | null) => (session = s),
    hostId: localLinker(deps),
  };
}

describe('bu bilgisayarın sunucusunu hesaba bağlama', () => {
  it('bağlı değilse ve oturum varsa kurulum koduyla bağlar, kimliğini verir', async () => {
    const t = setup();
    expect(await t.hostId()).toBe('host-1');
    expect(t.calls).toEqual(['code:Mac', 'link:C0DE:Mac']);
  });

  it('zaten bağlıysa bir şey istemez', async () => {
    const t = setup({ linked: true });
    expect(await t.hostId()).toBe('host-1');
    expect(t.calls).toEqual([]);
  });

  it('oturum yokken bağlamaz', async () => {
    const t = setup({ session: null });
    expect(await t.hostId()).toBeNull();
    expect(t.calls).toEqual([]);
  });

  it('olmazsa uyarır ve aynı oturumda yeniden denemez; Ayarlar’dan kaldırılan bağ kendiliğinden geri gelmez', async () => {
    const t = setup({ fail: true });
    expect(await t.hostId()).toBeNull();
    expect(await t.hostId()).toBeNull();
    expect(t.calls.filter((c) => c.startsWith('code:'))).toHaveLength(1);
    expect(t.calls.some((c) => c.startsWith('warn:'))).toBe(true);

    const ok = setup();
    await ok.hostId();
    ok.unlink();
    expect(await ok.hostId()).toBeNull();
    expect(ok.linked()).toBe(false);
    // Another account signed in: tried once for it.
    ok.signIn('tok-2');
    expect(await ok.hostId()).toBe('host-1');
  });

  it('sunucu reddederse bağlı saymaz', async () => {
    const t = setup({ refuse: true });
    expect(await t.hostId()).toBeNull();
    expect(t.linked()).toBe(false);
  });

  it('aynı anda gelen sorular tek bağlamaya iner', async () => {
    const t = setup();
    expect(await Promise.all([t.hostId(), t.hostId()])).toEqual(['host-1', 'host-1']);
    expect(t.calls.filter((c) => c.startsWith('link:'))).toHaveLength(1);
  });
});

function namer(
  opts: {
    name?: string | null;
    session?: string | null;
    refuse?: boolean;
    hang?: boolean;
    named?: boolean;
    waitMs?: number;
  } = {},
) {
  const calls: string[] = [];
  let session = opts.session === undefined ? 'tok-1' : opts.session;
  const name = accountNamer(
    {
      session: () => session,
      accountName: async () => {
        calls.push('me');
        if (opts.hang) await new Promise(() => {});
        return opts.name === undefined ? 'Ayşe Yılmaz' : opts.name;
      },
      send: async (n) => {
        calls.push(`send:${n}`);
        return !opts.refuse;
      },
      unnamed: async () => !opts.named,
      warn: (m) => calls.push(`warn:${m}`),
    },
    opts.waitMs ?? 20,
  );
  return { calls, name, signIn: (s: string | null) => (session = s) };
}

describe('hesabın adını bu bilgisayarın sunucusuna verme', () => {
  it('oturum varsa hesabın adını bir kez sunucuya verir', async () => {
    const t = namer();
    await t.name();
    await t.name();
    expect(t.calls).toEqual(['me', 'send:Ayşe Yılmaz']);
  });

  it('yeni oturumda yeniden verir', async () => {
    const t = namer();
    await t.name();
    t.signIn('tok-2');
    await t.name();
    expect(t.calls.filter((c) => c.startsWith('send:'))).toHaveLength(2);
  });

  it('oturum yokken ya da hesabın adı yokken bir şey göndermez', async () => {
    const out = namer({ session: null });
    await out.name();
    expect(out.calls).toEqual([]);
    const unnamed = namer({ name: '  ' });
    await unnamed.name();
    expect(unnamed.calls).toEqual(['me']);
  });

  it('sunucu almazsa uyarır', async () => {
    const t = namer({ refuse: true });
    await t.name();
    expect(t.calls.some((c) => c.startsWith('warn:'))).toBe(true);
  });

  it('hesaba ulaşılamazsa sayfayı bekletmez', async () => {
    const t = namer({ hang: true });
    await t.name();
    expect(t.calls).toEqual(['me']);
  });

  it('sunucu sahibine bir ad veriyorsa hesabı beklemez, adı arkadan gönderir', async () => {
    // A minute's wait would time the test out: only a server with no name waits.
    expect(await namer({ named: true, hang: true, waitMs: 60_000 }).name()).toBeUndefined();
    const t = namer({ named: true });
    await t.name();
    await new Promise((done) => setTimeout(done, 0));
    expect(t.calls).toEqual(['me', 'send:Ayşe Yılmaz']);
  });
});
