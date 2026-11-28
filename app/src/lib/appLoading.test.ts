import { describe, expect, it } from 'vitest';
import { appStarting, loadingShown, useAppLoading } from './appLoading';

const phase = () => useAppLoading.getState().phase;

describe('the app loading screen', () => {
  it('counts as ready only once no loading screen came back in the same step', async () => {
    appStarting();
    expect(phase()).toBe('starting');
    const first = loadingShown();
    expect(phase()).toBe('loading');
    // One loading screen gives way to another, as the app's stages do.
    first();
    const second = loadingShown();
    await Promise.resolve();
    expect(phase()).toBe('loading');
    second();
    await Promise.resolve();
    expect(phase()).toBe('ready');
  });
});
