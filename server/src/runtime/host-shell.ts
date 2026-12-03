import { homedir } from 'node:os';
import { secretPlace } from '@leafbot/shared/mac';
import { reachesOut } from './outside';

/**
 * Commands that print a key, a token or the whole environment rather than name the place one is
 * kept: a command out of the sandbox runs as the owner, so these hand the bot what the owner's
 * programs are signed in with. Matched on the text, as `secretPlace` is: a second look, not a wall.
 */
const TOKEN_COMMAND = new RegExp(
  [
    String.raw`\bgh\s+auth\s+(?:token|status\s+(?:-t|--show-token))`,
    String.raw`(?:^|[;&|(]\s*)(?:printenv|env|set|export\s+-p|declare\s+-x)\s*(?:$|[;&|>)])`,
    String.raw`\baws\s+(?:configure\s+(?:get|export-credentials)|sts\s+get-session-token|ecr\s+get-login)`,
    String.raw`\bgcloud\s+auth\s+(?:application-default\s+)?print-(?:access|identity)-token`,
    String.raw`\baz\s+account\s+get-access-token`,
    String.raw`\b(?:op|bw)\s+(?:read|get|item|list|export)\b`,
    String.raw`\bkubectl\s+config\s+view\b[^;&|]*--raw`,
    String.raw`\bgit\s+credential\b`,
    String.raw`\bnpm\s+token\b`,
  ].join('|'),
  'i',
);

/** Command-line programs that talk to a service on the internet whatever they are asked to do. */
const SERVICE_COMMAND =
  /(?:^|[^\w-])(?:gh|glab|hub|aws|gcloud|gsutil|az|kubectl|helm|doctl|flyctl|heroku|vercel|netlify|wrangler|firebase|terraform|op|bw)(?=$|[^\w-])|\bgit\s+(?:fetch|pull|clone|ls-remote|submodule\s+update)\b|\b(?:npm|pnpm|yarn)\s+(?:view|info|show)\b|\bdocker\s+(?:pull|search|login)\b/i;

/**
 * What lets a command on this computer act as the owner on this server: the access key's file (by
 * its name, so a search or a pattern that finds it counts too), the file that holds the server's
 * address, and the command-line client, which reads the key itself. With the key a request from this
 * computer is the owner's, and the owner answers every bot's cards.
 */
const SERVER_KEY = /access[-*?]+key|server[-*?]+url|(?:^|[\s;&|(/])leafbot\s+(?:ask|phone)\b/i;

/**
 * What a command out of the sandbox names that holds keys: a place (`.ssh`, `.env`…), a command that
 * prints a token or the environment, one of the server's own folders (`own`: its data, the Claude
 * login), which the sandbox kept from every command, its access key, or its port (`port`), the way
 * to it from this computer, which the sandbox keeps closed too. The bot's own folders (`mine`), which
 * lie inside the server's data, are its to work in and do not count, unless the command climbs out
 * of them with `..`. Null for none.
 */
export function hostSecret(
  command: string,
  own: string[],
  mine: string[] = [],
  o: { home?: string; port?: number } = {},
): string | null {
  const place = secretPlace(command);
  if (place) return place;
  if (TOKEN_COMMAND.test(command)) return 'token';
  let text = spelled(command, o.home ?? homedir());
  if (SERVER_KEY.test(text)) return 'Leaf Bot';
  // The port as a number of its own, however the address before it is written (`127.1`, `0`, a
  // name that points here): a number that only happens to be the same costs a card, nothing more.
  if (o.port && new RegExp(`(?<![\\w.-])${o.port}(?![\\w.-])`).test(text)) return 'Leaf Bot';
  // A path that climbs with `..` may leave the bot's folders by any of them; then none is taken
  // out. Otherwise longest first, so a folder inside another is taken out whole.
  if (!/(?:^|[\s/=:])\.\.(?:$|[\s/;&|)])/.test(text))
    for (const dir of [...mine].filter(Boolean).sort((a, b) => b.length - a.length))
      text = text.replace(new RegExp(`${escaped(dir)}(?=$|[\\s/;&|()<>])`, 'g'), ' ');
  return own.some((dir) => dir && text.includes(dir)) ? 'Leaf Bot' : null;
}

/**
 * A command's text as the shell reads its paths: quotes and escapes dropped, the home folder
 * (`~`, `$HOME`, `${HOME}`) written out. A path written any of these ways is then found by its
 * plain spelling.
 */
function spelled(command: string, home: string): string {
  return command
    .replace(/\\(.)/g, '$1')
    .replace(/["']/g, '')
    .replace(/\$\{HOME\}|\$HOME(?!\w)/g, home)
    .replace(/(^|[\s=:(])~(?=\/|$|[\s;&|)])/g, `$1${home}`);
}

const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Whether what a command out of the sandbox prints may come from outside: it names a network
 * program or an address, hands an interpreter code inline, or runs a program that answers with a
 * service's data (`gh`, `aws`, `git pull`…). Its output then counts as outside text for the turn.
 */
export function hostFetches(command: string): boolean {
  return reachesOut('Bash', { command }) || SERVICE_COMMAND.test(command);
}
