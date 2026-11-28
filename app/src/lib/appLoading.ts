import { create } from 'zustand';

/**
 * Whether the app is still on its loading screen, for the page around it: the web app on the website
 * keeps its own waiting screen over the app until the app has something to show, rather than handing
 * over to a second, different one. `starting` is the moment before the app has drawn anything.
 */
export const useAppLoading = create<{ phase: 'starting' | 'loading' | 'ready' }>(() => ({
  phase: 'starting',
}));

let shown = 0;

/** The app is about to be drawn afresh. */
export function appStarting() {
  useAppLoading.setState({ phase: 'starting' });
}

/**
 * A loading screen is up; the returned function takes it down. One loading screen often replaces
 * another in the same step, so the app counts as ready only once none came back.
 */
export function loadingShown(): () => void {
  shown++;
  useAppLoading.setState({ phase: 'loading' });
  return () => {
    shown--;
    queueMicrotask(() => {
      if (shown === 0) useAppLoading.setState({ phase: 'ready' });
    });
  };
}
