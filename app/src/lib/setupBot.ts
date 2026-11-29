import type { QueryClient } from '@tanstack/react-query';
import { api } from './api';
import { useUi } from './store';

/**
 * Opens the chat of this computer's setup bot, which installs Leaf Bot on a server over SSH (the
 * desktop app's server only). The bot is made the first time, so the list of bots is read again.
 */
export async function openSetupBot(qc: QueryClient): Promise<string> {
  const { bot } = await api.setupBot();
  await qc.invalidateQueries({ queryKey: ['bots'] });
  useUi.getState().openChat(bot.id);
  return bot.id;
}
