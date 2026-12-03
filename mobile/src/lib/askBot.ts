import { addToDraft } from '@/lib/draft';
import { nav } from '@/lib/nav';
import { useApi, useServer } from '@/lib/server';

/**
 * Puts a message in a bot's main conversation box and opens it, for the person to read and send;
 * nothing is sent from here. It goes under what the person already started there, not over it.
 */
export function useAskBot() {
  const api = useApi();
  const { origin } = useServer();
  return async (botId: string, text: string) => {
    const main = await api.mainThread(botId);
    await addToDraft(origin, main.id, text);
    nav.chat(botId, { threadId: main.id });
  };
}
