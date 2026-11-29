import { describe, expect, it } from 'vitest';
import { answerDesk, deskQuestion, DESK_ASK, DESK_REPLY, type DeskDeps } from './desk';

function deps(over: Partial<DeskDeps> = {}): DeskDeps & { names: string[]; login: { on: boolean } } {
  const names: string[] = [];
  const login = { on: false };
  return {
    names,
    login,
    installCode: async (name) => {
      names.push(name);
      return 'ABCDE-FGHJK-LMNPQ-RSTUV';
    },
    signedIn: () => true,
    openAtLogin: () => login.on,
    setOpenAtLogin: (on) => {
      login.on = on;
    },
    platform: 'darwin',
    ...over,
  };
}

describe('questions from this computer’s server', () => {
  it('takes only its own channel’s messages', () => {
    expect(deskQuestion({ channel: DESK_ASK, id: '1', op: 'thisComputer' })).toMatchObject({ id: '1' });
    expect(deskQuestion({ channel: 'leafbot:mac-aim', id: '1', op: 'x' })).toBeNull();
    expect(deskQuestion('text')).toBeNull();
  });

  it('gets an install code from the account under the server’s name', async () => {
    const d = deps();
    const r = await answerDesk({ id: 'a', op: 'installCode', name: ' Hetzner ' }, d);
    expect(r).toEqual({ channel: DESK_REPLY, id: 'a', ok: true, value: { code: 'ABCDE-FGHJK-LMNPQ-RSTUV' } });
    expect(d.names).toEqual(['Hetzner']);
  });

  it('gives no code while signed out, without asking the account', async () => {
    const d = deps({ signedIn: () => false });
    const r = await answerDesk({ id: 'b', op: 'installCode', name: 'x' }, d);
    expect(r.value).toEqual({ code: null });
    expect(d.names).toEqual([]);
  });

  it('reads and sets opening at login', async () => {
    const d = deps();
    expect((await answerDesk({ id: 'c', op: 'thisComputer' }, d)).value).toEqual({
      openAtLogin: false,
      signedIn: true,
      platform: 'darwin',
    });
    expect((await answerDesk({ id: 'd', op: 'openAtLogin', on: true }, d)).value).toEqual({
      openAtLogin: true,
    });
    expect(d.login.on).toBe(true);
  });

  it('answers a failure with the same id', async () => {
    const d = deps({
      installCode: async () => {
        throw new Error('account down');
      },
    });
    expect(await answerDesk({ id: 'e', op: 'installCode', name: 'x' }, d)).toEqual({
      channel: DESK_REPLY,
      id: 'e',
      ok: false,
      error: 'account down',
    });
    expect((await answerDesk({ id: 'f', op: 'nope' }, d)).ok).toBe(false);
    expect((await answerDesk({ id: 'g', op: 'openAtLogin', on: 'yes' }, d)).ok).toBe(false);
  });
});
