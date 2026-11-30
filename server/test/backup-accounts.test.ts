import type { Bot, Message } from '@leafbot/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { testServer, type TestServer } from './helpers';

const token = (n: string) => JSON.stringify({ kind: 'token', value: `sk-ant-oat01-${n}` });

describe('yedek hesaplar', () => {
  let t: TestServer;
  let work: string;
  let home: string;
  beforeEach(async () => {
    t = await testServer();
    work = (await t.services.accounts.add('claude', 'İş', token('is'), { asDefault: true })).id;
    home = (await t.services.accounts.add('claude', 'Ev', token('ev'))).id;
  });
  afterEach(() => t.dispose());

  const main = async (botId: string) =>
    (await t.api<{ id: string }>('GET', `/api/bots/${botId}/main-thread`)).body;
  const notes = async (threadId: string) =>
    (await t.messages(threadId)).filter((m: Message) => m.props.kind === 'backupAccount');

  it('hesabın sınırı dolunca sıradaki hesap aynı isteği sürdürür, sonraki tur doğrudan onunla başlar', async () => {
    const bot = await t.bot({ backupAccounts: [home] });
    const thread = await main(bot.id);
    await t.send(thread.id, '[hesap-sınırı:kendi] raporu yaz');
    await t.services.turns.idle();
    const runs = t.engine.requests.map((r) => r.account);
    expect(runs).toEqual([undefined, home]);
    const [note] = await notes(thread.id);
    expect(note!.text).toContain('İş');
    expect(note!.text).toContain('Ev');
    expect((await t.messages(thread.id)).some((m) => m.role === 'error')).toBe(false);

    // The own account rests until its limit resets: the next turn goes to the backup at once.
    await t.send(thread.id, '[hesap-sınırı:kendi] devam');
    await t.services.turns.idle();
    expect(t.engine.requests.map((r) => r.account)).toEqual([undefined, home, home]);
    expect(await notes(thread.id)).toHaveLength(2);
  });

  it('hesapların hepsi dolunca ayarlardaki yedek modele, o da yoksa hataya düşer', async () => {
    const bot = await t.bot({ backupAccounts: [home] });
    const thread = await main(bot.id);
    await t.api('PATCH', '/api/settings', { backupModel: 'openrouter/yedek' });
    await t.send(thread.id, `[hesap-sınırı:kendi,${home}] bak`);
    await t.services.turns.idle();
    expect(t.engine.requests.map((r) => [r.account, r.model])).toEqual([
      [undefined, expect.any(String)],
      [home, expect.any(String)],
      [undefined, 'openrouter/yedek'],
    ]);
  });

  it('kendi hesabının girişi düşünce yedek hesap sürdürür, giriş durumu yine de kapalı görünür', async () => {
    const bot = await t.bot({ backupAccounts: [home] });
    const thread = await main(bot.id);
    await t.send(thread.id, '[hesap-girişi:kendi] bak');
    await t.services.turns.idle();
    expect(t.engine.requests.map((r) => r.account)).toEqual([undefined, home]);
    expect((await t.messages(thread.id)).some((m) => m.role === 'error')).toBe(false);
    expect(t.info().claude.status).toBe('logged-out');
  });

  it('yedek hesabın girişi düşünce botun kendi hesabı kapalı sayılmaz', async () => {
    const bot = await t.bot({ backupAccounts: [home] });
    const thread = await main(bot.id);
    const before = t.info().claude.status;
    await t.send(thread.id, `[hesap-sınırı:kendi] [hesap-girişi:${home}] bak`);
    await t.services.turns.idle();
    expect(t.engine.requests.map((r) => r.account)).toEqual([undefined, home]);
    expect(t.info().claude.status).toBe(before);
    expect(before).not.toBe('logged-out');
  });

  it('bir şey değiştiren tur başka hesapta baştan çalıştırılmaz', async () => {
    const bot = await t.bot({ backupAccounts: [home], permissionMode: 'auto' });
    const thread = await main(bot.id);
    await t.send(thread.id, '[izin:Write {"file_path":"a.txt"}] [hesap-sınırı:kendi] yaz');
    await t.services.turns.idle();
    expect(t.engine.requests.map((r) => r.account)).toEqual([undefined]);
    expect(await notes(thread.id)).toHaveLength(0);
  });

  it('yalnız var olan Claude hesaplarını, her birini bir kez ve kendi hesabı dışında tutar', async () => {
    const bot = await t.bot({ account: work });
    let res = await t.api<Bot>('PATCH', `/api/bots/${bot.id}`, { backupAccounts: [home, work, home] });
    expect(res.status).toBe(200);
    expect(res.body.backupAccounts).toEqual([home]);
    res = await t.api<Bot>('PATCH', `/api/bots/${bot.id}`, { backupAccounts: ['yok'] });
    expect(res.status).toBe(400);
    // A removed account leaves every bot's line.
    await t.services.accounts.remove(home);
    expect((await t.services.bots.get(bot.id)).backupAccounts).toEqual([]);
  });
});
