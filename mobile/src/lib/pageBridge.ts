import { useCallback, useRef } from 'react';
import { confirm } from '@/components/overlay';
import { t } from '@/i18n';
import { useApi } from '@/lib/server';

/*
 * The phone's side of `window.leafbot` in a bot's page: the page's requests go to the server as the
 * person viewing it, and a connected-app call that changes something, or a message to the bot,
 * waits for the person's yes first. The page runs on its own in a web view and cannot reach the
 * server itself; this is its only way.
 */

/**
 * Which page asks: one in a conversation (with the conversation it is shown in), or a saved app,
 * whose server knows the conversation it was saved from.
 */
export type PageTarget =
  { kind: 'page'; botId: string; path: string; threadId?: string } | { kind: 'app'; id: string };

interface ToolInfo {
  name: string;
  available: boolean;
  app?: string;
  tool?: string;
  title?: string | null;
  description?: string;
  read?: boolean;
}

/** What a page is about to send, shortened for the question. */
function argsText(args: Record<string, unknown>): string {
  if (!Object.keys(args).length) return '';
  const text = JSON.stringify(args, null, 2);
  return text.length > 600 ? `${text.slice(0, 600)}…` : text;
}

/**
 * Answers a page's requests. `name` is what the person knows the page by, shown when it asks to
 * change something.
 */
export function usePageBridge(target: PageTarget, name: string) {
  const api = useApi();
  const tools = useRef<Promise<ToolInfo[]> | null>(null);
  // Its parts, not the object, which is made anew on every render.
  const appId = target.kind === 'app' ? target.id : null;
  const botId = target.kind === 'page' ? target.botId : null;
  const path = target.kind === 'page' ? target.path : null;
  const threadId = target.kind === 'page' ? target.threadId : undefined;
  const send = useCallback(
    async (method: string, params: Record<string, unknown>, confirmed?: boolean) =>
      (appId
        ? await api.pageAppCall(appId, method, params, confirmed)
        : await api.pageCall(botId!, path!, method, params, confirmed, threadId)
      ).result,
    [api, appId, botId, path, threadId],
  );
  return useCallback(
    async (rpc: string, params: Record<string, unknown>): Promise<unknown> => {
      if (!rpc.startsWith('leafbot/')) throw new Error('Method not found');
      const method = rpc.slice('leafbot/'.length);
      // A message to the bot goes in as the person's own words: they read it and say yes first.
      if (method === 'bot.tell') {
        const text = typeof params.text === 'string' ? params.text.trim() : '';
        if (!text) throw new Error('Nothing to send.');
        const yes = await confirm({
          title: t('pageCall.tellTitle', { page: name }),
          message: `${t('pageCall.tellBody')}\n\n${text.length > 600 ? `${text.slice(0, 600)}…` : text}`,
          confirmLabel: t('pageCall.tellAllow'),
          cancelLabel: t('pageCall.tellDeny'),
        });
        if (!yes) throw new Error('The person said no to this.');
        return send(method, { text }, true);
      }
      if (method !== 'connectors.call') return send(method, params);
      tools.current ??= (send('connectors.list', {}) as Promise<ToolInfo[]>).catch((err: unknown) => {
        tools.current = null;
        throw err;
      });
      const info = (await tools.current).find((x) => x.name === params.tool);
      // A tool it did not declare, or one that only reads: the server decides alone.
      if (!info || info.read !== false) return send(method, params);
      const args =
        params.args && typeof params.args === 'object' ? (params.args as Record<string, unknown>) : {};
      const yes = await confirm({
        title: t('pageCall.askTitle', { page: name, app: info.app ?? '' }),
        message: [
          t('pageCall.askBody', { tool: info.title || info.tool || info.name }),
          info.description ?? '',
          argsText(args),
        ]
          .filter(Boolean)
          .join('\n\n'),
        confirmLabel: t('pageCall.allow'),
        cancelLabel: t('pageCall.deny'),
      });
      if (!yes) throw new Error('The person said no to this.');
      return send(method, params, true);
    },
    [send, name],
  );
}
