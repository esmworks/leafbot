import type { Tunnel } from '@leafbot/client/tunnel';
import { toast } from 'sonner';
import { useT } from '@/i18n';
import { desktop } from './desktop';
import { useTransport } from './transport';

/** The address that opens one bot's chat on this server: `…?bot=<id>`. */
export function botWindowAddress(
  botId: string,
  at: Pick<Location, 'origin' | 'pathname'> = location,
): string {
  return `${at.origin}${at.pathname}?bot=${encodeURIComponent(botId)}`;
}

/** The bot an opened address names, or null; read from a page address's query. */
export function linkedBot(search: string): string | null {
  const id = new URLSearchParams(search).get('bot');
  return id && /^[\w-]{1,64}$/.test(id) ? id : null;
}

/**
 * Takes the linked bot from this page's address once, and drops it from the address so a reload
 * opens what the person moved on to.
 */
export function takeLinkedBot(): string | null {
  const id = linkedBot(location.search);
  if (id) {
    const url = new URL(location.href);
    url.searchParams.delete('bot');
    history.replaceState(history.state, '', url);
  }
  return id;
}

/**
 * Shows a bot's chat in a window of its own: the desktop app opens one; a browser opens a new tab.
 * False when the desktop app cannot (the page of another server than this computer's own).
 */
export async function openBotWindow(botId: string): Promise<boolean> {
  if (desktop?.openBot) return desktop.openBot(botId);
  // A desktop shell older than this feature would send the address to the person's browser.
  if (desktop) return false;
  // With `noopener` the browser gives no window back, so there is nothing to check.
  window.open(botWindowAddress(botId), '_blank', 'noopener');
  return true;
}

/**
 * Whether a bot's chat can open in a window of its own here: always in a browser; in the desktop
 * app only on this computer's own server's page, since a second window for another server would
 * need the account's bridge, which only the main window has. Where it cannot, the action is not
 * offered at all.
 */
export function ownWindowPossible(
  tunnel: Pick<Tunnel, 'local'> | null,
  shell: { openBot?: unknown } | null = desktop,
): boolean {
  if (!shell) return true;
  if (!shell.openBot) return false;
  return !tunnel || tunnel.local;
}

/** `ownWindowPossible` for the server this page shows now. */
export function useOwnWindowPossible(): boolean {
  return ownWindowPossible(useTransport((s) => s.tunnel));
}

/** The action behind "Open in new window": opens it, and says so when the desktop app cannot. */
export function useOpenInOwnWindow() {
  const t = useT();
  return async (botId: string) => {
    try {
      if (!(await openBotWindow(botId))) toast.info(t('bot.newWindowHere'));
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
}
