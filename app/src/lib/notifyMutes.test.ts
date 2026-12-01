import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls = vi.hoisted(() => ({ mute: [] as [string, string | null][], unmute: [] as string[] }));
vi.mock('./api', () => ({
  api: {
    muteBot: (botId: string, until: string | null) => {
      calls.mute.push([botId, until]);
      return Promise.resolve({ ok: true });
    },
    unmuteBot: (botId: string) => {
      calls.unmute.push(botId);
      return Promise.resolve({ ok: true });
    },
  },
}));

const { useNotify } = await import('./notify');
const MUTED_KEY = 'leafbot.notify.muted';
const stored = () => JSON.parse(localStorage.getItem(MUTED_KEY) ?? '{}') as Record<string, unknown>;

describe('sessiz botlar kişiyle her cihaza gider', () => {
  beforeEach(() => {
    calls.mute.length = 0;
    calls.unmute.length = 0;
    localStorage.clear();
    useNotify.setState({ mutes: {}, synced: false });
  });

  it('sessizi tutmayan eski sunucuda cihaz kendi listesini tutar', () => {
    useNotify.getState().fromServer([{ botId: 'a' }]);
    useNotify.getState().mute('a', null);
    expect(useNotify.getState().synced).toBe(false);
    expect(stored()).toEqual({ a: null });
    expect(calls.mute).toEqual([]);
  });

  it('sunucunun listesini alır; sessize alma ve açma sunucuya gider', () => {
    useNotify.getState().fromServer([
      { botId: 'a', mute: { until: null } },
      { botId: 'b', mute: null },
    ]);
    expect(useNotify.getState()).toMatchObject({ synced: true, mutes: { a: null } });
    useNotify.getState().mute('b', 1_900_000_000_000);
    useNotify.getState().unmute('a');
    expect(calls.mute).toEqual([['b', new Date(1_900_000_000_000).toISOString()]]);
    expect(calls.unmute).toEqual(['a']);
    expect(useNotify.getState().mutes).toEqual({ b: 1_900_000_000_000 });
    expect(stored()).toEqual({});
  });

  it('cihazın önceki sessizlerini bir kez sunucuya verir, listelemediği botlarınkini saklar', () => {
    localStorage.setItem(MUTED_KEY, JSON.stringify({ a: null, other: null }));
    useNotify.getState().fromServer([{ botId: 'a', mute: null }]);
    expect(calls.mute).toEqual([['a', null]]);
    expect(stored()).toEqual({ other: null });
    // Turned on elsewhere afterwards: this device does not mute it again.
    useNotify.getState().fromServer([{ botId: 'a', mute: null }]);
    expect(calls.mute).toHaveLength(1);
  });
});
