import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { upstreamProxy, type UpstreamProxy } from '@leafbot/shared/egress';
import { findBrowser, findFfmpeg } from './browser/find';
import { browsersFor, readMemory, TURN_MEMORY_MB, turnMemoryFor, turnsFor } from './runtime/memory';
import { BASH_MAX_TIMEOUT_MS, stallLimits, type StallLimits } from './runtime/watchdog';

export interface Config {
  host: string;
  port: number;
  /**
   * Model services set in the server's environment, used while the settings name none: memory
   * search (`AI_EMBEDDINGS_*`), speech to text (`STT_*`) and text to speech (`TTS_*`).
   */
  aiEndpoints: Partial<Record<'embeddings' | 'stt' | 'tts', EnvAiEndpoint>>;
  /** A SearXNG address (`WEB_SEARCH_URL`) bots on API keys search the web with; null, no search. */
  webSearchUrl: string | null;
  /** Root for workspaces, the access key file and the embedded database. */
  dataDir: string;
  /** `postgres://...` for a real server; unset means embedded PGlite in `dataDir/db` (or memory in tests). */
  databaseUrl: string | null;
  /**
   * `LEAFBOT_MOVE_DB_FROM`: the PostgreSQL a server in Docker kept its database in before; with no
   * `databaseUrl`, its rows are moved into the embedded database once (see db/move.ts).
   */
  moveDbFrom?: string | null;
  /** In-memory database (tests). */
  memoryDb: boolean;
  accessKey: string | null;
  /** Extra hosts allowed in the Host header (besides loopback names). */
  allowedHosts: string[];
  /** Extra browser origins allowed (besides same-host). */
  allowedOrigins: string[];
  secureCookies: boolean;
  /**
   * A secret the reverse proxy in front of the server sends in the X-Leafbot-Proxy header
   * (`LEAFBOT_PROXY_SECRET`). Behind a proxy every request comes from the proxy's address, so the
   * sign-in limit would count all people as one; a request carrying the secret is trusted to name the
   * person's address in X-Forwarded-For. A secret rather than the proxy's address, because that
   * address depends on how Docker wires the networks, and other containers can reach the server too.
   */
  proxySecret: string | null;
  /**
   * The address other services reach this server at (`https://leafbot.example.com`), for routine
   * webhooks and sign-in callbacks; null uses the address the page was opened at.
   */
  publicUrl: string | null;
  /**
   * Turns that run at once. On a Linux server of its own it follows the memory the server may use;
   * on the person's own computer, which is also theirs to work on, it stays at 3.
   */
  maxConcurrentTurns: number;
  /** Whether a new turn waits while the memory holds no room for it (a Linux server of its own). */
  memoryGate: boolean;
  /** What one turn is taken to need, for the gate and the default number of turns. */
  turnMemoryMb: number;
  /** Built UI to serve, if present. */
  appDir: string | null;
  engine: 'claude' | 'fake';
  claudeModel: string;
  /** Bot-to-bot loop guards. */
  maxJobDepth: number;
  maxJobsPerChain: number;
  routineTickMs: number;
  /** Disable the routine timer (tests). */
  routinesEnabled: boolean;
  /**
   * The server runs inside the desktop app on the user's own computer, so it stops when that
   * computer sleeps or the app quits. Otherwise it is a separate, always-on host.
   */
  onUserComputer: boolean;
  /**
   * Coding agents on a server that runs for others (`SERVER_AGENTS`: Codex for a ChatGPT plan,
   * Antigravity for a Google one), each turn run inside the Bash sandbox: the way to a plan the
   * owner already pays for, rather than a key billed by the request.
   */
  agentsOnServer: boolean;
  /**
   * The macOS helper that moves the mouse and types on this computer for a bot the person allowed
   * to use it; the desktop app passes its path. Null where there is none (another system, or a
   * server that does not run on the person's own computer).
   */
  personComputer: string | null;
  /** Chrome, Edge or Chromium program for the bots' browsers; null = bots have no browser. */
  browserPath: string | null;
  /**
   * The desktop app's own browser for the bots (`LEAFBOT_DESKTOP_BROWSER`, a WebSocket address on
   * this computer the app gives the server it starts): each bot's browser is a hidden window of the
   * app. Null when the server was not started by the app, or the app has none.
   */
  desktopBrowser: string | null;
  /** Chromium's own sandbox for web pages; turn off only where it cannot start (e.g. running as root). */
  browserSandbox: boolean;
  /** The ffmpeg program that encodes a page's frames into a video; null = bots make no page videos. */
  ffmpegPath: string | null;
  /** Browsers open at once; the least recently used idle one closes to make room. */
  maxBrowsers: number;
  /** An unwatched browser the bot has not used for this long is closed. */
  browserIdleMs: number;
  /** Private-network hosts the bots' browsers may still reach; every other one is refused. */
  browserLocalHosts: string[];
  /**
   * A SOCKS5 proxy the bots' browsers leave through when this server starts them itself and they
   * do not go through the person's computer: some sites refuse a data centre's address outright.
   */
  browserEgressProxy: UpstreamProxy | undefined;
  /** The longest one step in a bot's browser may take before the browser starts afresh. */
  browserCallMs: number;
  /**
   * The computer service that gives each bot its own desktop; null = none, bots use this
   * server's shell sandbox and browser instead.
   */
  computer: { url: string; token: string } | null;
  /**
   * The Leaf Bot account this server can be linked to, and the relay browsers reach it through
   * (`LEAFBOT_ACCOUNT_URL`, `LEAFBOT_RELAY_URL`, `LEAFBOT_WEB_HOST`). Optional so test setups need
   * not name it; unset means the public service.
   */
  account?: { issuer: string; relayUrl: string; webHost: string };
  /** A desktop nobody is watching and the bot has not used for this long goes to sleep. */
  computerIdleMs: number;
  /**
   * A card in a turn nobody started from the app (a routine, another bot) is closed unanswered
   * after this long; the bot is told and goes on without that step.
   */
  unattendedApprovalMs: number;
  /** How long a connected app's tool call may run before it is given up on. */
  mcpCallTimeoutMs: number;
  /**
   * How long a turn may stay silent before it is stopped as stalled: `silenceMs` while the model
   * should be answering, `toolSilenceMs` while a tool call runs.
   */
  stall: StallLimits;
  /** How long the person's emoji on a bot message must stay put before the bot is told of it. */
  reactionDelayMs: number;
  /** Telegram's Bot API; a self-hosted Bot API server can stand in for it. */
  telegramApi: string;
  /** How long one request for new Telegram messages waits for one to arrive. */
  telegramPollSeconds: number;
  /** Slack's Web API; tests put a stand-in here. */
  slackApi: string;
  /** Discord's REST API with its version; tests put a stand-in here. */
  discordApi: string;
  /**
   * Microsoft's sign-in service, where a Teams bot gets the token it replies with, and the Bot
   * Framework's description of the keys that sign what Teams sends; tests put stand-ins here.
   */
  teamsLogin: string;
  teamsOpenId: string;
  /** Whether chat apps (Telegram, WhatsApp) connect at all; tests that do not use them leave them off. */
  channelsEnabled: boolean;
  /**
   * The public model catalog that fills in model names, thinking levels and limits the engine's own
   * list lacks, and adds models released since; null keeps to the engine's list (tests, offline).
   */
  modelCatalogUrl: string | null;
  /**
   * The public ACP agent registry the "More agents" catalog reads; null leaves the catalog to the
   * copy kept on disk (tests, offline).
   */
  acpRegistryUrl: string | null;
}

const list = (v: string | undefined) =>
  (v ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

/**
 * How long a card opened while the person is away waits for an answer. A missing or invalid value
 * is the default; the top is 24 days, under the longest delay a timer can hold.
 */
function unattendedHours(raw: string | undefined): number {
  const hours = Number(raw);
  if (!raw || !Number.isFinite(hours) || hours <= 0) return 12;
  return Math.min(hours, 24 * 24);
}

/** A connected app's tool call limit: 5 minutes unless set, between 10 seconds and an hour. */
export function mcpCallSeconds(raw: string | undefined): number {
  const seconds = Number(raw);
  if (!raw || !Number.isFinite(seconds) || seconds <= 0) return 300;
  return Math.min(Math.max(seconds, 10), 3600);
}

/**
 * How long a turn may stay silent: 10 minutes unless set, between 2 minutes and 4 hours. It cannot
 * be switched off; a turn that hangs would otherwise keep its conversation busy for good.
 */
export function turnStallMinutes(raw: string | undefined): number {
  const minutes = Number(raw);
  if (!raw || !Number.isFinite(minutes) || minutes <= 0) return 10;
  return Math.min(Math.max(minutes, 2), 240);
}

/** An http(s) origin without a trailing slash or path; anything else is ignored with a warning. */
export function publicUrl(raw: string | undefined): string | null {
  if (!raw?.trim()) return null;
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('protocol');
    return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
  } catch {
    console.warn(`LEAFBOT_PUBLIC_URL is not an http(s) address and is ignored: ${raw}`);
    return null;
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env, overrides: Partial<Config> = {}): Config {
  const dataDir = resolve(env.LEAFBOT_DATA_DIR ?? resolve(process.cwd(), 'data'));
  const defaultApp = resolve(import.meta.dirname, '../../app/dist');
  const appDir = env.LEAFBOT_APP_DIR
    ? resolve(env.LEAFBOT_APP_DIR)
    : existsSync(defaultApp)
      ? defaultApp
      : null;
  const mcpCallTimeoutMs = mcpCallSeconds(env.LEAFBOT_MCP_TIMEOUT_SECONDS) * 1000;
  const config: Config = {
    host: env.LEAFBOT_HOST ?? '127.0.0.1',
    port: Number(env.LEAFBOT_PORT ?? 4319),
    dataDir,
    // Compose passes an unset value as empty. A DATABASE_URL that names the database to move from is
    // that database still given to servers from before the move (see docker/compose.yml): this one
    // moves out of it and runs on the embedded database.
    databaseUrl: env.DATABASE_URL && env.DATABASE_URL !== env.LEAFBOT_MOVE_DB_FROM ? env.DATABASE_URL : null,
    moveDbFrom: env.LEAFBOT_MOVE_DB_FROM || null,
    memoryDb: false,
    accessKey: env.LEAFBOT_ACCESS_KEY ?? null,
    allowedHosts: list(env.LEAFBOT_ALLOWED_HOSTS),
    allowedOrigins: list(env.LEAFBOT_ALLOWED_ORIGINS),
    secureCookies: env.LEAFBOT_SECURE_COOKIES === '1',
    proxySecret: env.LEAFBOT_PROXY_SECRET?.trim() || null,
    publicUrl: publicUrl(env.LEAFBOT_PUBLIC_URL),
    // Worked out below, once the overrides say where the server runs.
    maxConcurrentTurns: 3,
    memoryGate: false,
    turnMemoryMb: TURN_MEMORY_MB,
    appDir,
    engine: env.LEAFBOT_ENGINE === 'fake' ? 'fake' : 'claude',
    claudeModel: env.LEAFBOT_CLAUDE_MODEL ?? '',
    maxJobDepth: 4,
    maxJobsPerChain: 20,
    routineTickMs: 30_000,
    routinesEnabled: true,
    onUserComputer: env.LEAFBOT_ON_USER_COMPUTER === '1',
    agentsOnServer: env.LEAFBOT_ON_USER_COMPUTER !== '1',
    personComputer:
      env.LEAFBOT_ON_USER_COMPUTER === '1' &&
      (process.platform === 'darwin' || process.platform === 'win32' || process.platform === 'linux') &&
      env.LEAFBOT_PERSON_COMPUTER
        ? env.LEAFBOT_PERSON_COMPUTER
        : null,
    browserPath: findBrowser(env),
    desktopBrowser:
      env.LEAFBOT_ON_USER_COMPUTER === '1' &&
      /^ws:\/\/127\.0\.0\.1:\d+\/[0-9a-f]+$/.test(env.LEAFBOT_DESKTOP_BROWSER ?? '')
        ? env.LEAFBOT_DESKTOP_BROWSER!
        : null,
    browserSandbox: env.LEAFBOT_BROWSER_SANDBOX !== '0',
    ffmpegPath: findFfmpeg(env),
    maxBrowsers: 3,
    browserIdleMs: 15 * 60_000,
    browserCallMs: 90_000,
    browserLocalHosts: list(env.LEAFBOT_BROWSER_LOCAL_HOSTS).map((h) => h.toLowerCase()),
    browserEgressProxy: upstreamProxy(env.LEAFBOT_EGRESS_PROXY),
    computer:
      env.LEAFBOT_COMPUTER_URL && env.LEAFBOT_COMPUTER_TOKEN
        ? { url: env.LEAFBOT_COMPUTER_URL.replace(/\/+$/, ''), token: env.LEAFBOT_COMPUTER_TOKEN }
        : null,
    computerIdleMs: Number(env.LEAFBOT_COMPUTER_IDLE_MINUTES ?? 15) * 60_000,
    account: {
      issuer: (env.LEAFBOT_ACCOUNT_URL?.trim() || 'https://api.leafbot.app').replace(/\/+$/, ''),
      relayUrl: env.LEAFBOT_RELAY_URL?.trim() || 'wss://signal.leafbot.app/v1/signal',
      webHost: env.LEAFBOT_WEB_HOST?.trim() || 'www.leafbot.app',
    },
    unattendedApprovalMs: unattendedHours(env.LEAFBOT_UNATTENDED_HOURS) * 60 * 60_000,
    mcpCallTimeoutMs,
    stall: stallLimits({
      silenceMs: turnStallMinutes(env.LEAFBOT_TURN_STALL_MINUTES) * 60_000,
      mcpCallTimeoutMs,
      shellMaxMs: BASH_MAX_TIMEOUT_MS,
    }),
    reactionDelayMs: 4000,
    telegramApi: (env.LEAFBOT_TELEGRAM_API || 'https://api.telegram.org').replace(/\/+$/, ''),
    telegramPollSeconds: 50,
    slackApi: (env.LEAFBOT_SLACK_API || 'https://slack.com/api').replace(/\/+$/, ''),
    discordApi: (env.LEAFBOT_DISCORD_API || 'https://discord.com/api/v10').replace(/\/+$/, ''),
    // Fixed, not read from the environment: where the keys come from decides whose requests are
    // believed, so it is not something a setting swaps.
    teamsLogin: 'https://login.microsoftonline.com',
    teamsOpenId: 'https://login.botframework.com/v1/.well-known/openidconfiguration',
    channelsEnabled: true,
    modelCatalogUrl: modelCatalogUrl(env.LEAFBOT_MODEL_CATALOG_URL),
    acpRegistryUrl: acpRegistryUrl(env.LEAFBOT_ACP_REGISTRY_URL),
    aiEndpoints: aiEndpointsFrom(env),
    webSearchUrl: webSearchUrl(env.WEB_SEARCH_URL),
    ...overrides,
  };
  return { ...config, ...sizing(config, env, overrides) };
}

/** A positive whole number from the environment; blank, zero or anything else is unset. */
function count(raw: string | undefined): number | undefined {
  const n = Number(raw?.trim() || NaN);
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

/**
 * How much runs at once. A Linux server of its own sizes itself from the memory it may use (its
 * container's limit, not the machine's), and its gate holds a turn back while there is no room. On
 * the person's own computer, and on a system whose memory figures mean something else, the old
 * fixed numbers stay. A number set in the environment, or by the caller, wins.
 */
function sizing(
  config: Config,
  env: NodeJS.ProcessEnv,
  overrides: Partial<Config>,
): Pick<Config, 'maxConcurrentTurns' | 'maxBrowsers' | 'memoryGate' | 'turnMemoryMb'> {
  const own = !config.onUserComputer && process.platform === 'linux';
  const limit = own ? readMemory().limitBytes : 0;
  const turnMemoryMb =
    overrides.turnMemoryMb ??
    count(env.LEAFBOT_TURN_MEMORY_MB) ??
    (own ? turnMemoryFor(limit) : TURN_MEMORY_MB);
  const turns =
    overrides.maxConcurrentTurns ?? count(env.LEAFBOT_MAX_TURNS) ?? (own ? turnsFor(limit, turnMemoryMb) : 3);
  // With the bots' desktops, the browsers run there and the desktop service sets their number.
  const browsers =
    overrides.maxBrowsers ??
    count(env.LEAFBOT_MAX_BROWSERS) ??
    (own
      ? config.computer
        ? (count(env.LEAFBOT_COMPUTER_MAX) ?? 3)
        : browsersFor(limit, turns, turnMemoryMb)
      : 3);
  // The fake engine of the tests starts no process, so it needs no room.
  const gate = overrides.memoryGate ?? (own && config.engine === 'claude' && env.LEAFBOT_MEMORY_GATE !== '0');
  return { maxConcurrentTurns: turns, maxBrowsers: browsers, memoryGate: gate, turnMemoryMb };
}

/** The SearXNG address bots on API keys search the web with; http(s) only, else none. */
function webSearchUrl(raw: string | undefined): string | null {
  const v = raw?.trim();
  if (!v) return null;
  try {
    const url = new URL(v);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href.replace(/\/+$/, '') : null;
  } catch {
    return null;
  }
}

/** models.dev unless the environment names another address; `off` turns the catalog off. */
function modelCatalogUrl(raw: string | undefined): string | null {
  const v = raw?.trim();
  if (v === 'off' || v === '0') return null;
  return v || 'https://models.dev/api.json';
}

/** The ACP project's own registry unless the environment names another address; `off` turns it off. */
function acpRegistryUrl(raw: string | undefined): string | null {
  const v = raw?.trim();
  if (v === 'off' || v === '0') return null;
  return v || 'https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json';
}

export interface EnvAiEndpoint {
  baseUrl: string;
  model: string;
  apiKey: string;
  voice: string;
}

/** The model services the environment names; one without both an address and a model is left out. */
export function aiEndpointsFrom(env: NodeJS.ProcessEnv): Config['aiEndpoints'] {
  const pick = (prefix: string): EnvAiEndpoint | undefined => {
    const baseUrl = env[`${prefix}_BASE_URL`]?.trim();
    const model = env[`${prefix}_MODEL`]?.trim();
    if (!baseUrl || !model) return undefined;
    return {
      baseUrl: baseUrl.replace(/\/+$/, ''),
      model,
      apiKey: env[`${prefix}_API_KEY`]?.trim() ?? '',
      voice: env[`${prefix}_VOICE`]?.trim() ?? '',
    };
  };
  const out: Config['aiEndpoints'] = {};
  const embeddings = pick('AI_EMBEDDINGS');
  const stt = pick('STT');
  const tts = pick('TTS');
  if (embeddings) out.embeddings = embeddings;
  if (stt) out.stt = stt;
  if (tts) out.tts = tts;
  return out;
}
