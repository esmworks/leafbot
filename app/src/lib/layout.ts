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
  const sideOpen = useUi((s) => !!s.sideThread && s.sideThread.botId === s.botId && !s.roomId);
  const { sidebar, panelBeside, sideFits } = fitLayout(viewport, chosen, sideOpen);
  return { phone, sidebar, panelBeside: panelBeside && !phone, sideFits: sideFits && !phone };
}
