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
 * What a command out of the sandbox names that holds keys: a place (`.ssh`, `.env`…), a command that
 * prints a token or the environment, or one of the server's own folders (`own`: its data, the Claude
 * login), which the sandbox kept from every command. Null for none.
 */
export function hostSecret(command: string, own: string[]): string | null {
  const place = secretPlace(command);
  if (place) return place;
  if (TOKEN_COMMAND.test(command)) return 'token';
  return own.some((dir) => dir && command.includes(dir)) ? 'Leaf Bot' : null;
}

/**
 * Whether what a command out of the sandbox prints may come from outside: it names a network
 * program or an address, hands an interpreter code inline, or runs a program that answers with a
 * service's data (`gh`, `aws`, `git pull`…). Its output then counts as outside text for the turn.
 */
export function hostFetches(command: string): boolean {
  return reachesOut('Bash', { command }) || SERVICE_COMMAND.test(command);
}
