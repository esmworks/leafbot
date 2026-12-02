import { PHONE, useMedia, useViewportWidth } from '@/lib/media';
import { fitLayout, useUi } from '@/lib/store';

/**
 * Whether this is a phone, the sidebar's width, whether the bot panel fits beside the chat and
 * whether a second conversation does.
 */
export function useLayout() {
  const phone = useMedia(PHONE);
  const viewport = useViewportWidth();
  const chosen = useUi((s) => s.sidebarWidth);
  // Only a conversation drawn beside the chat takes room; one chosen but not shown takes none.
  const sideOpen = useUi((s) => s.sideShown);
  const { sidebar, panelBeside, sideFits } = fitLayout(viewport, chosen, sideOpen);
  return { phone, sidebar, panelBeside: panelBeside && !phone, sideFits: sideFits && !phone };
}
