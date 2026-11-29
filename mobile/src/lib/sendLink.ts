import type { Bot } from '@leafbot/shared';

/** The longest text a link puts in the message box; a message itself may not be longer. */
export const SEND_LINK_MAX = 20_000;

/**
 * The bot a `leafbot://send` link is for: the one it names by id or by name (any case), or with no
 * name the manager bot, else the first bot. Archived bots are left out. Null when it names a bot
 * there is none of, or there are no bots: the link then opens nothing in particular.
 */
export function sendLinkBot(bots: Bot[], wanted: string | undefined): Bot | null {
  const live = bots.filter((b) => !b.archivedAt);
  const name = wanted?.trim();
  if (!name) return live.find((b) => b.isManager) ?? live[0] ?? null;
  const lower = name.toLocaleLowerCase();
  return live.find((b) => b.id === name) ?? live.find((b) => b.name.toLocaleLowerCase() === lower) ?? null;
}

/**
 * The text a link brings: its `text`, and a shared `url` under it when it is not already in the
 * text. Cut to what a message can hold.
 */
export function sendLinkText(text: string | undefined, url: string | undefined): string {
  const body = (text ?? '').trim();
  const link = (url ?? '').trim();
  const joined = link && !body.includes(link) ? (body ? `${body}\n\n${link}` : link) : body;
  return joined.slice(0, SEND_LINK_MAX);
}
