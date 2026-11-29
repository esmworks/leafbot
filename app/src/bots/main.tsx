import './theme';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { PageBroken } from '@/components/PageBroken';
import { TooltipProvider } from '@/components/ui/tooltip';
import { desktop } from '@/lib/desktop';
import { isIslandView } from '@/lib/island';
import '@/lib/zoom';
import '../index.css';
import { BotsApp } from './BotsApp';

// In the desktop app's window: the `frameless:` styles and the window drag areas.
if (desktop?.framelessTitleBar) document.documentElement.classList.add('frameless');
// The desktop app's strip at the top of the screen: this page in a see-through window over the
// menu bar, with the cards of all the person's servers and nothing else.
const island = isIslandView();
if (island) {
  document.documentElement.classList.add('island');
  // Drawn to the menu bar's size in points: the window's interface size would throw it off.
  document.documentElement.style.zoom = '';
}
const Island = lazy(() => import('@/features/Island').then((m) => ({ default: m.Island })));

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 30_000, refetchOnWindowFocus: false, retry: 1 },
  },
});
// Conversations kept from the last visit or read ahead of a click stay in memory until they are
// opened, rather than going after the usual five minutes unopened.
for (const key of ['messages', 'main-thread']) queryClient.setQueryDefaults([key], { gcTime: 30 * 60_000 });

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <TooltipProvider delayDuration={300}>
        <ErrorBoundary fallback={<PageBroken />}>
          {island ? (
            <Suspense fallback={null}>
              <Island />
            </Suspense>
          ) : (
            <BotsApp />
          )}
        </ErrorBoundary>
      </TooltipProvider>
    </QueryClientProvider>
  </StrictMode>,
);
