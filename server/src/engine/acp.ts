import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { createServer, type Server as HttpServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { Readable, Writable } from 'node:stream';
import {
  client as acpClient,
  ndJsonStream,
  PROTOCOL_VERSION,
  type AgentApp,
  type AgentCapabilities,
  type ClientContext,
  type McpServer,
  type NewSessionResponse,
  type PermissionOption,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type SessionConfigOption,
  type SessionUpdate,
  type Stream,
  type ToolCallUpdate,
} from '@agentclientprotocol/sdk';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
  CallToolRequestSchema,
  CancelledNotificationSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import {
  ACP_AGENTS,
  type AcpAgentId,
  type AcpAgentModel,
  type AcpAgentModels,
  type Effort,
} from '@leafbot/shared';
import { z } from 'zod';
import { translator, type T } from '../i18n';
import type { AddedCommand } from '../services/acp-agents';
import { shellScript } from '../services/shell-parts';
import { AGENT_TOOLS, knownDirs, ownBinDirs, which, withDirs } from './agent-tools';
import { ANTIGRAVITY_SET_ENV, antigravityArgs, antigravityEnv } from './antigravity';
import type { AgentJail, AgentJailOptions } from './agent-jail';
import { codexAgent, modelsKey, OUTDATED } from './codex-app';
import { PI_EXTENSION_PATH, piAgent, writePiExtension } from './pi-rpc-app';
import {
  resultImages,
  resultText,
  toolPermName,
  withContext,
  type AppTool,
  type Engine,
  type PermissionAsk,
  type PlanItem,
  type TurnOutcome,
  type TurnRequest,
} from './types';

/**
 * Another coding agent's command-line tool (Gemini CLI, Codex, OpenCode…) as a bot's engine,
 * spoken to over the Agent Client Protocol: the app starts the tool for a turn, hands it the
 * message and shows what it writes back.
 *
 * Such a tool runs on the server's computer with its own login, its own file and shell tools and
 * its own rules for when to ask. The app cannot put it in the bot's sandbox: it only hears about a
 * step when the tool asks, or after the tool started it. So it is offered only where the server
 * runs on the owner's own computer. Who may use such a bot is for its sharing rules to say: whoever
 * adds a coding agent to a shared bot lets the people it is shared with run it on this computer.
 * What it does ask about goes through the same cards and rules as any other bot's steps, and the
 * app's own tools reach it through a local MCP server that asks the same way.
 */

/** How each agent's tool is started in its protocol mode. */
export const ACP_COMMANDS: Record<AcpAgentId, { command: string; args: string[] }> = {
  gemini: { command: 'gemini', args: ['--acp'] },
  // Started with the folder it keeps its sign-in in (`antigravityArgs`), added at the start.
  antigravity: { command: 'agy', args: ['acp'] },
  // Codex's own app server, spoken to through `codexAgent`: no bridge program is needed.
  codex: { command: 'codex', args: ['app-server'] },
  opencode: { command: 'opencode', args: ['acp'] },
  kimi: { command: 'kimi', args: ['acp'] },
  // pi's own RPC mode, spoken to through `piAgent`, with the extension that asks before its steps.
  pi: { command: 'pi', args: ['--mode', 'rpc', '-e', PI_EXTENSION_PATH] },
  codezal: { command: 'codezal', args: ['acp'] },
};

export { builtInOf } from '@leafbot/shared';

/**
 * The agents a server that runs for others runs, each inside the sandbox: the ways to a plan the
 * owner pays for (ChatGPT through Codex, a Google account through Antigravity).
 */
export const SERVER_AGENTS: readonly AcpAgentId[] = ['codex', 'antigravity'];
export const onServer = (id: string | undefined): boolean =>
  !!id && (SERVER_AGENTS as readonly string[]).includes(id);

/** Between these the shell prints its PATH, apart from whatever its start-up files print. */
const PATH_MARK = '__LEAFBOT_PATH__';
let shellPathOnce: Promise<string> | null = null;

/**
 * The PATH the person's own shell has. An app opened from the Dock starts with the system's short
 * one, where tools installed with Homebrew or a Node version manager are not found; the shell's
 * start-up files add them. Read once, and the server's own PATH stays when the shell does not answer.
 */
export function shellPath(env: NodeJS.ProcessEnv = process.env): Promise<string> {
  shellPathOnce ??= new Promise((resolve) => {
    const fallback = env.PATH ?? '';
    if (process.platform === 'win32') return resolve(fallback);
    execFile(
      env.SHELL || '/bin/zsh',
      ['-ilc', `printf '${PATH_MARK}%s${PATH_MARK}' "$PATH"`],
      { timeout: 5000, env, encoding: 'utf8' },
      (_err, stdout) => {
        const found = String(stdout ?? '').split(PATH_MARK)[1];
        const path = found ? withDirs(found, fallback.split(delimiter)) : fallback;
        resolve(
          withDirs(
            path,
            knownDirs().filter((d) => existsSync(d)),
          ),
        );
      },
    ).stdin?.end();
  });
  // The app's own copies come last, read each time: one installed later is found at once.
  return shellPathOnce.then((path) => withDirs(path, ownBinDirs()));
}

/** Whether a command is found on a PATH, as the shell would find it. */
export async function onPath(command: string, path: string): Promise<boolean> {
  return (await which(command, path)) !== null;
}

/** A started agent: where to talk to it, and how to end it. */
export interface AcpProcess {
  target: Stream | AgentApp;
  /** Rejects once the tool exits by itself, with what it wrote to stderr last. */
  exited: Promise<never>;
  close(): void;
  /** The address the agent reaches the app's tools by, where it runs in a sandbox of its own. */
  tools?(url: string): string;
}

/**
 * Where the server runs for others rather than on its owner's computer: which agents may run, each
 * only inside the OS sandbox, and how that sandbox is opened.
 */
export interface AcpJail {
  agents: readonly string[];
  /** Whether the sandbox works here; read for each turn, since the server learns it after it starts. */
  ready(): boolean;
  open(
    agent: string,
    command: { command: string; args: string[] },
    sandbox: AgentJailOptions['sandbox'],
    env: Record<string, string>,
    onReach: ((host: string) => void) | undefined,
    /** The bot the agent runs for; none while it only lists its models. */
    botId: string | null,
  ): Promise<AgentJail>;
}

/** Why an agent was not started where the server runs for others, as a message key. */
export class JailRefused extends Error {
  constructor(readonly key: 'engine.acpOff' | 'engine.agentNoSandbox' | 'engine.agentNotInstalled') {
    super(key);
  }
}

export interface AcpEngineOptions {
  /** Starts the agent for a turn; tests give an agent of their own. */
  start?(agent: string, cwd: string): AcpProcess;
  /**
   * How an agent the person added from the registry starts, by id; null when the id is not one.
   * An added agent stands before a built-in one of the same id. The engine never takes a command
   * from a request: the model names only an id.
   */
  added?(id: string): Promise<AddedCommand | null>;
  /** The variables the tool starts with; the server's own secrets are left out. */
  env?: NodeJS.ProcessEnv;
  /**
   * Variables of the bot's own for an agent: for Codex, the folder of the plan the bot runs on. No
   * bot (listing models) gets the server's own.
   */
  botEnv?(agent: string, botId: string | null): Promise<Record<string, string>>;
  /** Set where the server runs for others: only these agents run, and only in the sandbox. */
  jail?: AcpJail;
  /** How long a stopped agent has before it is ended; `CANCEL_GRACE_MS` unless a test says. */
  cancelGraceMs?: number;
  /** How long an agent has to open its session; `START_TIMEOUT_MS` unless a test says. */
  startTimeoutMs?: number;
  /** How each agent's tool starts, where it differs from `ACP_COMMANDS`; for tests. */
  commands?: Partial<typeof ACP_COMMANDS>;
  /** How long an agent has to list its models; `MODELS_TIMEOUT_MS` unless a test says. */
  modelsTimeoutMs?: number;
  /** Where pi keeps the sessions of the turns it runs; a folder of the system's temporary ones otherwise. */
  piSessionDir?: string;
  /** Where Antigravity keeps its sign-in and history (`antigravityHome`). */
  antigravityHome?: string;
  version: string;
}

/** Variables the server holds for itself, which no agent tool needs. */
const PRIVATE_ENV = /^(LEAFBOT_|DATABASE_URL$|PG|ANTHROPIC_|CLAUDE_CODE_OAUTH_TOKEN$)/;

/**
 * OpenCode lets every step through unless its settings say to ask, and the app hears only about
 * the steps an agent asks about: an "Ask first" bot on it would run commands and change files with
 * no card. Its commands, file changes and reach outside its folder are made to ask, so they meet the
 * bot's cards and rules as the other agents' steps do. OpenCode 1 reads `permission` and OpenCode 2
 * reads `permissions`; each takes its own spelling and leaves the other alone.
 */
const OPENCODE_ASK = {
  permission: { bash: 'ask', edit: 'ask', external_directory: 'ask' },
  permissions: ['shell', 'edit', 'external_directory'].map((action) => ({
    action,
    resource: '*',
    effect: 'ask',
  })),
};

/** OpenCode's inline settings with the asking rules last, over whatever the person set there. */
function openCodeConfig(own: string | undefined): string {
  let base: Record<string, unknown> = {};
  try {
    const parsed: unknown = own ? JSON.parse(own) : {};
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
      base = parsed as Record<string, unknown>;
  } catch {
    // Settings OpenCode could not read either: the asking rules alone.
  }
  const permission = base.permission && typeof base.permission === 'object' ? base.permission : {};
  const permissions = Array.isArray(base.permissions) ? base.permissions : [];
  return JSON.stringify({
    ...base,
    permission: { ...permission, ...OPENCODE_ASK.permission },
    permissions: [...permissions, ...OPENCODE_ASK.permissions],
  });
}

/** OpenCode by any id: the built-in one and the registry's. */
const OPENCODE_ID = /^opencode(-v\d+)?$/;

export function agentEnv(env: NodeJS.ProcessEnv, agent?: string): NodeJS.ProcessEnv {
  const out = Object.fromEntries(Object.entries(env).filter(([k]) => !PRIVATE_ENV.test(k)));
  if (agent && OPENCODE_ID.test(agent))
    out.OPENCODE_CONFIG_CONTENT = openCodeConfig(env.OPENCODE_CONFIG_CONTENT);
  // Codex is the way to a ChatGPT plan: a key or another address in the environment would move it
  // to billing by the request without anyone choosing it.
  if (agent === 'codex') {
    delete out.OPENAI_API_KEY;
    delete out.OPENAI_BASE_URL;
  }
  // Antigravity is the way to a Google account's plan, in the same way.
  if (agent === 'antigravity') return antigravityEnv(out);
  return out;
}

/**
 * Built-in agents whose tool speaks a protocol of its own, turned into the Agent Client Protocol in
 * this process; the others speak it themselves.
 */
const ADAPTERS: Partial<
  Record<
    string,
    (
      io: { stdin: Writable; stdout: Readable },
      version: string,
      jailed: boolean,
      env: NodeJS.ProcessEnv,
    ) => AgentApp
  >
> = {
  // In the app's own sandbox Codex's would be a sandbox inside another, which does not start there;
  // the outer one holds it to the bot's folders instead. Never without it.
  codex: (io, version, jailed, env) =>
    codexAgent(io, {
      version,
      sandbox: jailed ? 'danger-full-access' : 'workspace-write',
      modelsKey: modelsKey(version, env),
    }),
  pi: (io) => piAgent(io),
};

function startProcess(
  { command, args }: { command: string; args: string[] },
  cwd: string,
  env: NodeJS.ProcessEnv,
  adapt?: (io: { stdin: Writable; stdout: Readable }) => AgentApp,
): AcpProcess {
  // A group of its own, so ending it also ends the commands it started.
  const child = spawn(command, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
  const kill = (signal: NodeJS.Signals) => {
    try {
      if (child.pid) process.kill(-child.pid, signal);
    } catch {
      child.kill(signal);
    }
  };
  let stderr = '';
  child.stderr.on('data', (d: Buffer) => {
    stderr = (stderr + d.toString()).slice(-2000);
  });
  // A broken pipe after the tool exited is told by `exited`, not thrown.
  child.stdin.on('error', () => {});
  const exited = new Promise<never>((_, reject) => {
    child.once('error', (err) => reject(err));
    child.once('exit', (code, signal) =>
      reject(Object.assign(new Error(stderr.trim() || `exit ${code ?? signal}`), { exit: true })),
    );
  });
  exited.catch(() => {});
  return {
    target: adapt
      ? adapt({ stdin: child.stdin, stdout: child.stdout })
      : ndJsonStream(
          Writable.toWeb(child.stdin) as WritableStream<Uint8Array>,
          Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
        ),
    exited,
    close() {
      if (child.exitCode !== null || child.signalCode !== null) return;
      kill('SIGTERM');
      setTimeout(() => kill('SIGKILL'), 3000).unref();
    },
  };
}

/**
 * The name cards and permission rules use for one of the agent's own steps: what the same kind of
 * step is called for Claude bots, so "read files", "run commands" and the like mean the same here.
 * A step of a kind the protocol leaves open keeps the agent's own title.
 */
export function stepAsk(call: ToolCallUpdate): PermissionAsk {
  const raw = (call.rawInput && typeof call.rawInput === 'object' ? call.rawInput : {}) as Record<
    string,
    unknown
  >;
  const path = call.locations?.[0]?.path;
  const title = call.title ?? '';
  switch (call.kind) {
    case 'read':
      return { toolName: 'Read', input: { ...raw, ...(path && { file_path: path }) } };
    case 'search':
      return { toolName: 'Grep', input: { ...raw, ...(path && { path }) } };
    case 'edit':
    case 'delete':
    case 'move':
      return { toolName: 'Edit', input: { ...raw, ...(path && { file_path: path }) } };
    case 'execute':
      return {
        toolName: 'Bash',
        // A command the agent runs through a shell of its own is judged and shown as its script.
        input: { ...raw, command: shellScript(typeof raw.command === 'string' ? raw.command : title) },
      };
    case 'fetch':
      return { toolName: 'WebFetch', input: { ...raw, ...(!raw.url && title && { url: title }) } };
    default:
      return { toolName: `acp:${call.name ?? title ?? 'step'}`.slice(0, 120), input: raw };
  }
}

/** The answer to an agent's question that matches ours: once, never "always", so it asks again. */
export function pickOption(options: PermissionOption[], allow: boolean): RequestPermissionResponse {
  const kinds = allow ? ['allow_once', 'allow_always'] : ['reject_once', 'reject_always'];
  for (const kind of kinds) {
    const o = options.find((x) => x.kind === kind);
    if (o) return { outcome: { outcome: 'selected', optionId: o.optionId } };
  }
  return { outcome: { outcome: 'cancelled' } };
}

/** The host a fetch step reaches, when it says. */
function hostOf(call: ToolCallUpdate): string | null {
  const raw = (call.rawInput ?? {}) as { url?: unknown };
  const url = typeof raw.url === 'string' ? raw.url : (call.title ?? '');
  try {
    return new URL(url).hostname || null;
  } catch {
    return null;
  }
}

/** A tool's name as the agent sees it: a connection's tools keep their connection's name before it. */
const exposedName = (tool: AppTool) => (tool.server ? `${tool.server}__${tool.name}` : tool.name);

/**
 * Whether an agent's question is about calling one of the app's tools on the app's MCP server:
 * agents name such a step by the tool, often with the server's name (`memory_save (leafbot MCP
 * Server)`, `mcp__leafbot__memory_save`), and do not call it a read, edit or command.
 */
export function appToolCall(call: ToolCallUpdate, exposed: ReadonlySet<string>): boolean {
  if (call.kind && call.kind !== 'other') return false;
  const label = `${call.name ?? ''} ${call.title ?? ''}`;
  if (!/leafbot/i.test(label)) return false;
  return label
    .split(/[^A-Za-z0-9_]+/)
    .some((word) => [...exposed].some((name) => word === name || word.endsWith(`__${name}`)));
}

/**
 * Whether the agent takes the bot's instructions for its system prompt in `_meta.codezal.instructions`,
 * as it says when it starts. There they guide every turn as instructions; in the first message they
 * read as something the person said, and fall out of view once the agent shortens a long conversation.
 */
export function takesInstructions(caps: AgentCapabilities): boolean {
  const own = caps._meta?.codezal;
  return typeof own === 'object' && own !== null && (own as { instructions?: unknown }).instructions === true;
}

/**
 * Codezal runs its tools without asking unless its session is in its `ask` mode, and the app hears only
 * of the steps an agent asks about: on its own default an "Ask first" bot would run commands and change
 * files with no card. Known by what it says when it starts, so a copy added from the registry is put in
 * that mode too.
 */
export function asksOnlyInAskMode(caps: AgentCapabilities): boolean {
  const own = caps._meta?.codezal;
  return typeof own === 'object' && own !== null;
}

/** The mode in which Codezal asks before commands, file changes, MCP calls and reach outside its folder. */
export const CODEZAL_ASK_MODE = 'ask';

/** Thinking levels, lowest first, as agents name them; the bot's effort maps onto the nearest one. */
const LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

/**
 * The agent's own thinking-level choice set to the bot's effort: the same value, or the nearest
 * one it offers. Null when the agent offers none or already stands there. Without it, a bot set to
 * think harder on an agent ran at the agent's default all the same.
 */
export function thoughtLevel(
  options: SessionConfigOption[],
  effort: Effort,
): { configId: string; value: string } | null {
  const option = options.find((o) => o.category === 'thought_level' && o.type === 'select');
  if (!option || option.type !== 'select') return null;
  const values = option.options.flatMap((o) => ('options' in o ? o.options : [o]));
  const rank = (v: { value: string; name: string }) =>
    Math.max(LEVELS.indexOf(v.value.toLowerCase()), LEVELS.indexOf(v.name.toLowerCase()));
  const want = LEVELS.indexOf(effort);
  const ranked = values.filter((v) => rank(v) >= 0);
  if (!ranked.length) return null;
  const best = ranked.reduce((a, b) => (Math.abs(rank(b) - want) < Math.abs(rank(a) - want) ? b : a));
  return best.value === option.currentValue ? null : { configId: option.id, value: best.value };
}

/** An agent's choice of model among its session settings, when it offers one. */
function modelOption(options: SessionConfigOption[]) {
  const option = options.find((o) => o.category === 'model' && o.type === 'select');
  return option && option.type === 'select' ? option : null;
}

/** The models an agent offers in its session settings, and the one the session stands on. */
export function offeredModels(
  options: SessionConfigOption[],
): { current: string | null; models: AcpAgentModel[] } | null {
  const option = modelOption(options);
  if (!option) return null;
  const models = option.options.flatMap((o): AcpAgentModel[] =>
    'options' in o
      ? o.options.map((m) => ({
          value: m.value,
          name: m.name,
          description: m.description ?? null,
          group: o.name,
        }))
      : [{ value: o.value, description: o.description ?? null, ...byProvider(o.name) }],
  );
  // Each heading's models together, headings in the order the agent first names them; models
  // under no heading come first, where they cannot read as part of the heading above.
  const order = [null, ...new Set(models.map((m) => m.group))];
  models.sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group));
  return { current: option.currentValue ?? null, models };
}

/**
 * An ungrouped model named `provider/Name`, as agents that reach many providers name them, listed
 * under its provider by its own name; a long flat list of prefixed names is hard to scan.
 */
function byProvider(name: string): { name: string; group: string | null } {
  const m = /^([^/\s]+)\/(.+)$/.exec(name);
  return m ? { group: m[1]!, name: m[2]! } : { name, group: null };
}

/**
 * The agent's model choice set to the bot's. Null when the session already stands there, and when
 * the agent no longer offers that model: it then keeps its own rather than failing the turn.
 */
export function modelChoice(
  options: SessionConfigOption[],
  want: string,
): { configId: string; value: string } | null {
  const option = modelOption(options);
  if (!option || option.currentValue === want) return null;
  return offeredModels(options)!.models.some((m) => m.value === want)
    ? { configId: option.id, value: want }
    : null;
}

/** How often a tool call waiting on a card tells the agent it is still under way. */
const PROGRESS_MS = 15_000;
/** Longer than the 90 s an agent's HTTP client keeps an idle connection, so the server never closes it first. */
const TOOL_KEEP_ALIVE_MS = 95_000;

/**
 * The app's tools as an MCP server on this computer alone, for one turn: its address carries a
 * secret made for the turn, and every call asks, or is let through, exactly as it would for any
 * other engine before it runs.
 */
export async function serveTools(req: TurnRequest, t: T): Promise<{ url: string; close(): Promise<void> }> {
  const byName = new Map(req.tools.map((tool) => [exposedName(tool), tool]));
  const secret = randomBytes(24).toString('base64url');
  // Each request has a server of its own, so an agent's "I stopped waiting" for a call arrives at
  // another one: the calls still under way are kept here, across them.
  const waiting = new Map<string | number, AbortController>();
  const mcp = () => {
    const server = new Server({ name: 'leafbot', version: '1' }, { capabilities: { tools: {} } });
    server.setNotificationHandler(CancelledNotificationSchema, ({ params }) => {
      if (params.requestId !== undefined) waiting.get(params.requestId)?.abort();
    });
    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [...byName].map(([name, tool]) => ({
        name,
        description: tool.description,
        inputSchema: (tool.jsonSchema ?? z.toJSONSchema(z.object(tool.input))) as {
          type: 'object';
          [k: string]: unknown;
        },
      })),
    }));
    server.setRequestHandler(CallToolRequestSchema, async ({ params }, extra) => {
      const fail = (text: string) => ({ content: [{ type: 'text' as const, text }], isError: true });
      const tool = byName.get(params.name);
      if (!tool) return fail(t('engine.unknownTool', { name: params.name }));
      let input = (params.arguments ?? {}) as Record<string, unknown>;
      if (!tool.jsonSchema) {
        const parsed = z.object(tool.input).safeParse(input);
        if (!parsed.success) return fail(z.prettifyError(parsed.error));
        input = parsed.data as Record<string, unknown>;
      }
      const perm = toolPermName(tool);
      const refused = await req.screen?.({ toolName: perm, input });
      if (refused) return fail(refused);
      if (req.signal.aborted) return fail(t('engine.stopped'));
      // A card may stay open for minutes, past the agent's own limit for a tool call; progress
      // tells an agent that heeds it to keep waiting.
      const token = params._meta?.progressToken;
      let beat = 0;
      const pulse =
        token === undefined
          ? undefined
          : setInterval(() => {
              void extra
                .sendNotification({
                  method: 'notifications/progress',
                  params: { progressToken: token, progress: ++beat },
                })
                .catch(() => {});
            }, PROGRESS_MS);
      const id = randomBytes(6).toString('hex');
      let started = false;
      const gaveUp = new AbortController();
      waiting.set(extra.requestId, gaveUp);
      extra.signal.addEventListener('abort', () => gaveUp.abort());
      try {
        const answer = await req.canUseTool({ toolName: perm, input });
        if (answer.behavior !== 'allow') return fail(answer.message);
        // The agent stopped waiting while the card was open and counts the step as failed: run
        // now, it would act behind the agent's back, and the agent may try it again.
        if (gaveUp.signal.aborted) return fail(t('engine.toolGaveUp'));
        req.onActivity?.({ id, name: perm, running: true });
        started = true;
        const result = await tool.handler(answer.updatedInput ?? input);
        return {
          content: [
            { type: 'text' as const, text: resultText(result) },
            ...resultImages(result).map((i) => ({
              type: 'image' as const,
              data: i.data,
              mimeType: i.mimeType,
            })),
          ],
        };
      } catch (err) {
        return fail((err as Error).message);
      } finally {
        clearInterval(pulse);
        if (waiting.get(extra.requestId) === gaveUp) waiting.delete(extra.requestId);
        if (started) req.onActivity?.({ id, name: perm, running: false });
      }
    });
    return server;
  };
  const http: HttpServer = createServer((request, response) => {
    if (request.url !== `/${secret}/mcp`) {
      response.writeHead(404).end();
      return;
    }
    // Each request on its own, so nothing lingers between them.
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    const server = mcp();
    response.on('close', () => {
      void transport.close();
      void server.close();
    });
    void server.connect(transport).then(() => transport.handleRequest(request, response));
  });
  // Node drops an idle connection after 5 s; an agent that keeps it for 90 s (Antigravity's Go client)
  // and does not send a tool call again would find it closed after a quiet stretch of the turn.
  http.keepAliveTimeout = TOOL_KEEP_ALIVE_MS;
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  const { port } = http.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/${secret}/mcp`,
    close: () =>
      new Promise((resolve) => {
        http.closeAllConnections();
        http.close(() => resolve());
      }),
  };
}

/** An engine that runs nothing and says why: a coding agent bot asked to work where it may not. */
export const refusingEngine = (why: 'engine.acpOff' | 'engine.acpReadOnly'): Engine => ({
  kind: 'acp',
  run: async (req) => ({
    ok: false,
    kind: 'engine',
    message: translator(req.locale)(why),
    text: '',
    sessionId: req.sessionId,
  }),
});

/** How long an agent has to stop after it was told to, before it is ended. */
export const CANCEL_GRACE_MS = 5000;

/**
 * How long an agent has to answer `initialize` and open its session. One that never answers would
 * hold the turn and the bot's queue for good, and Stop has nothing to cancel yet.
 */
export const START_TIMEOUT_MS = 90_000;

/** How long an agent has to start and list its models before the menu says it did not. */
export const MODELS_TIMEOUT_MS = 30_000;
/** How long a listing is kept: an agent's models change with its updates, not from one minute to the next. */
const MODELS_KEEP_MS = 10 * 60_000;
/** How long an agent waiting for a sign-in, or one that did not start, is left before asking again. */
const MODELS_RETRY_MS = 15_000;

const START_TIMEOUT = 'START_TIMEOUT';

/** The agent says it needs its own login (the protocol's "auth required"). */
const AUTH_REQUIRED = -32000;

export class AcpEngine implements Engine {
  readonly kind = 'acp';

  constructor(private opts: AcpEngineOptions) {}

  private command(agent: string, added: AddedCommand | null) {
    if (added) return { command: added.command, args: added.args };
    const own = (c: Partial<Record<string, { command: string; args: string[] }>> | undefined) =>
      c && Object.hasOwn(c, agent) ? c[agent] : undefined;
    return own(this.opts.commands) ?? own(ACP_COMMANDS) ?? { command: agent, args: [] };
  }

  /** An agent by id: one the person added, else a built-in one; none for an id that is neither. */
  private async agentOf(id: string) {
    // Where the server runs for others no agent added from the registry runs, even under a built-in id.
    const added = this.opts.jail ? null : ((await this.opts.added?.(id).catch(() => null)) ?? null);
    const agent = added ? { id, name: added.name } : ACP_AGENTS.find((a) => a.id === id);
    return { agent, added };
  }

  private async startAgent(
    agent: { id: string },
    added: AddedCommand | null,
    cwd: string,
    botId: string | null = null,
    sandbox?: AgentJailOptions['sandbox'],
    onReach?: (host: string) => void,
  ): Promise<AcpProcess> {
    if (this.opts.start) return this.opts.start(agent.id, cwd);
    if (this.opts.jail)
      return this.startJailed(this.opts.jail, agent.id, added, cwd, botId, sandbox, onReach);
    const env = this.opts.env ?? { ...process.env, PATH: await shellPath() };
    const own = added ? {} : ((await this.opts.botEnv?.(agent.id, botId)) ?? {});
    const quiet = added ? undefined : AGENT_TOOLS[agent.id]?.quiet;
    const adapter = added || this.opts.commands?.[agent.id as AcpAgentId] ? undefined : ADAPTERS[agent.id];
    let command = this.command(agent.id, added);
    if (adapter && agent.id === 'pi') {
      await writePiExtension();
      const dir = this.opts.piSessionDir ?? join(tmpdir(), 'leafbot-pi', 'sessions');
      await mkdir(dir, { recursive: true });
      command = { ...command, args: [...command.args, '--session-dir', dir] };
    }
    if (!added && agent.id === 'antigravity') {
      const home = this.opts.antigravityHome ?? join(tmpdir(), 'leafbot-antigravity');
      await mkdir(home, { recursive: true, mode: 0o700 });
      command = { ...command, args: [...command.args, ...antigravityArgs(home)] };
    }
    const procEnv = { ...agentEnv(env, agent.id), ...quiet, ...added?.env, ...own };
    return startProcess(
      command,
      cwd,
      procEnv,
      adapter && ((io) => adapter(io, this.opts.version, false, procEnv)),
    );
  }

  /**
   * An agent where the server runs for others: a built-in one the jail lets run, from its own
   * program, inside the sandbox, with nothing of the server's environment but a few plain variables.
   */
  private async startJailed(
    jail: AcpJail,
    id: string,
    added: AddedCommand | null,
    cwd: string,
    botId: string | null,
    sandbox: AgentJailOptions['sandbox'] | undefined,
    onReach?: (host: string) => void,
  ): Promise<AcpProcess> {
    const adapter = ADAPTERS[id];
    // Codex is turned into the protocol in this process; Antigravity speaks it itself.
    if (added || !jail.agents.includes(id) || (!adapter && id !== 'antigravity'))
      throw new JailRefused('engine.acpOff');
    if (!jail.ready()) throw new JailRefused('engine.agentNoSandbox');
    const { command, args } = this.command(id, null);
    const file = await which(command, await shellPath());
    if (!file) throw new JailRefused('engine.agentNotInstalled');
    const own = (await this.opts.botEnv?.(id, botId)) ?? {};
    const box = sandbox ?? { cwd, additionalDirectories: [], writable: [cwd], internet: false };
    const jailed = await jail.open(
      id,
      { command: file, args },
      box,
      { ...AGENT_TOOLS[id]?.quiet, ...(id === 'antigravity' && ANTIGRAVITY_SET_ENV), ...own },
      onReach,
      botId,
    );
    let proc: AcpProcess;
    try {
      proc = startProcess(
        jailed.command,
        cwd,
        jailed.env,
        adapter && ((io) => adapter(io, this.opts.version, true, jailed.env)),
      );
    } catch (err) {
      jailed.close();
      throw err;
    }
    // The way out and the jail's files go with the agent, however it ends.
    proc.exited.catch(() => jailed.close());
    return { ...proc, tools: (url) => jailed.tools(url) };
  }

  private listings = new Map<
    string,
    { at: number; keep: number; done: boolean; result: Promise<AcpAgentModels> }
  >();

  /**
   * The models an agent offers, for choosing one. Kept for a while, and one listing at a time per
   * agent: each starts the agent's tool and opens a session of its own.
   */
  agentModels(id: string, refresh = false): Promise<AcpAgentModels> {
    const kept = this.listings.get(id);
    if (kept && (!kept.done || (!refresh && Date.now() - kept.at < kept.keep))) return kept.result;
    const entry = {
      at: Date.now(),
      keep: MODELS_RETRY_MS,
      done: false,
      result: null as unknown as Promise<AcpAgentModels>,
    };
    entry.result = this.listModels(id).then((r) => {
      Object.assign(entry, {
        at: Date.now(),
        done: true,
        keep: r.state === 'ok' || r.state === 'none' ? MODELS_KEEP_MS : MODELS_RETRY_MS,
      });
      return r;
    });
    this.listings.set(id, entry);
    return entry.result;
  }

  private async listModels(id: string): Promise<AcpAgentModels> {
    const answer = (state: AcpAgentModels['state'], over: Partial<AcpAgentModels> = {}): AcpAgentModels => ({
      state,
      version: null,
      current: null,
      models: [],
      detail: null,
      ...over,
    });
    const { agent, added } = await this.agentOf(id);
    if (!agent) return answer('failed');
    // A folder of its own, so the session it opens to read the list touches no project.
    const cwd = join(tmpdir(), 'leafbot-agent-models');
    let proc: AcpProcess;
    try {
      await mkdir(cwd, { recursive: true });
      proc = await this.startAgent(agent, added, cwd);
    } catch (err) {
      // A refusal of the server's own has no words for the person here: the menu says it did not start.
      if (err instanceof JailRefused) return answer('failed');
      return answer('failed', { detail: (err as Error).message.slice(0, 300) });
    }
    let version: string | null = null;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('timeout')), this.opts.modelsTimeoutMs ?? MODELS_TIMEOUT_MS);
      timer.unref();
    });
    const app = acpClient({ name: 'leafbot' })
      .onRequest('session/request_permission', () => ({ outcome: { outcome: 'cancelled' } }))
      .onNotification('session/update', () => {});
    try {
      return await Promise.race([
        app.connectWith(proc.target, async (peer) => {
          const init = await peer.request('initialize', {
            protocolVersion: PROTOCOL_VERSION,
            clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
            clientInfo: { name: 'leafbot', version: this.opts.version },
          });
          version = init.agentInfo?.version || null;
          const created = await peer.request('session/new', { cwd, mcpServers: [] });
          const offered = offeredModels(created.configOptions ?? []);
          return offered ? answer('ok', { version, ...offered }) : answer('none', { version });
        }),
        proc.exited,
        timeout,
      ]);
    } catch (err) {
      const e = err as Error & { code?: unknown };
      if (e.code === AUTH_REQUIRED) return answer('login', { version });
      return answer('failed', { version, detail: e.message.slice(0, 300) });
    } finally {
      clearTimeout(timer);
      proc.close();
    }
  }

  async run(req: TurnRequest): Promise<TurnOutcome> {
    const t = translator(req.locale);
    const { agent, added } = await this.agentOf(req.model);
    type Failed = Extract<TurnOutcome, { ok: false }>;
    const fail = (message: string, extra: Partial<Failed> = {}): Failed => ({
      ok: false,
      kind: 'engine',
      message,
      text,
      sessionId,
      ...extra,
    });
    let text = '';
    let sessionId: string | null = req.sessionId;
    if (!agent) return fail(t('engine.acpUnknown', { agent: req.model }));

    const jail = this.opts.jail;
    if (jail && (added || !jail.agents.includes(agent.id))) return fail(t('engine.acpOff'));
    if (jail && !jail.ready()) return fail(t('engine.agentNoSandbox'));
    let proc: AcpProcess;
    try {
      proc = await this.startAgent(agent, added, req.sandbox.cwd, req.botId, req.sandbox, req.onReach);
    } catch (err) {
      if (err instanceof JailRefused) return fail(t(err.key, { agent: agent.name }));
      return fail(t('engine.acpMissing', { agent: agent.name, detail: (err as Error).message }));
    }
    let tools: Awaited<ReturnType<typeof serveTools>> | null = null;
    // Updates count once the session is ours: a loaded session first replays its past.
    let live = false;
    const running = new Set<string>();

    const update = (u: SessionUpdate) => {
      req.onActivity?.();
      if (!live) return;
      switch (u.sessionUpdate) {
        case 'agent_message_chunk':
          if (u.content.type === 'text') {
            text += u.content.text;
            req.onText(u.content.text);
          }
          return;
        case 'tool_call': {
          const { toolName } = stepAsk(u);
          // A step told of only once it is over never gets an update that ends it: counted as open,
          // it would hold the watchdog to the long limit of a running tool.
          const over = u.status === 'completed' || u.status === 'failed';
          if (!over) running.add(u.toolCallId);
          req.onActivity?.({ id: u.toolCallId, name: toolName, running: !over });
          // What a fetch brings back is outside text, as a command reaching a host would be.
          if (u.kind === 'fetch') {
            const host = hostOf(u);
            if (host) req.onReach?.(host);
          }
          return;
        }
        case 'tool_call_update':
          if ((u.status === 'completed' || u.status === 'failed') && running.delete(u.toolCallId))
            req.onActivity?.({ id: u.toolCallId, name: stepAsk(u).toolName, running: false });
          return;
        case 'plan':
          req.onPlan?.(
            u.entries.slice(0, 50).map((e): PlanItem => ({
              text: e.content.slice(0, 300),
              status: e.status === 'in_progress' || e.status === 'completed' ? e.status : 'pending',
            })),
          );
          return;
        default:
          return;
      }
    };

    const exposed = new Set(req.tools.map(exposedName));
    const ask = async (params: RequestPermissionRequest): Promise<RequestPermissionResponse> => {
      if (req.signal.aborted) return { outcome: { outcome: 'cancelled' } };
      // Some agents ask before calling an MCP tool. A call to the app's own tools is asked about,
      // or let through, where it lands (see `serveTools`), so it is not asked about twice.
      if (appToolCall(params.toolCall, exposed)) return pickOption(params.options, true);
      const step = stepAsk(params.toolCall);
      const refused = await req.screen?.(step);
      if (refused) return pickOption(params.options, false);
      const answer = await req.canUseTool(step);
      return pickOption(params.options, answer.behavior === 'allow');
    };

    const app = acpClient({ name: 'leafbot' })
      .onRequest('session/request_permission', ({ params }) => ask(params))
      .onNotification('session/update', ({ params }) => {
        if (params.sessionId === sessionId) update(params.update);
      });

    const work = async (peer: ClientContext): Promise<TurnOutcome> => {
      // Until the session exists there is nothing to cancel, so a stop or a silent agent ends the
      // start itself: the rejection reaches the handler below, which ends the process.
      let startTimer: NodeJS.Timeout | undefined;
      let startAbort: (() => void) | undefined;
      const starting = new Promise<never>((_, reject) => {
        startTimer = setTimeout(
          () => reject(Object.assign(new Error('start timeout'), { code: START_TIMEOUT })),
          this.opts.startTimeoutMs ?? START_TIMEOUT_MS,
        );
        startTimer.unref();
        startAbort = () => reject(new Error('stopped'));
        if (req.signal.aborted) startAbort();
        else req.signal.addEventListener('abort', startAbort, { once: true });
      });
      starting.catch(() => {});
      const early = <T>(p: Promise<T>): Promise<T> => Promise.race([p, starting]);
      const startDone = () => {
        clearTimeout(startTimer);
        if (startAbort) req.signal.removeEventListener('abort', startAbort);
      };
      try {
        return await opened(peer, early, startDone);
      } finally {
        startDone();
      }
    };

    const opened = async (
      peer: ClientContext,
      early: <T>(p: Promise<T>) => Promise<T>,
      startDone: () => void,
    ): Promise<TurnOutcome> => {
      const init = await early(
        peer.request('initialize', {
          protocolVersion: PROTOCOL_VERSION,
          // Files and commands stay the agent's own: the app lends it neither.
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
          clientInfo: { name: 'leafbot', version: this.opts.version },
        }),
      );
      const caps = init.agentCapabilities ?? {};
      // The app's tools reach an agent that takes MCP servers over HTTP; others go without them.
      if (req.tools.length && caps.mcpCapabilities?.http) tools = await serveTools(req, t);
      const mcpServers: McpServer[] = tools
        ? [{ type: 'http', name: 'leafbot', url: proc.tools?.(tools.url) ?? tools.url, headers: [] }]
        : [];
      // An agent that takes the bot's instructions for its system prompt gets them each time the session opens,
      // so changed instructions apply from the next turn; others read them before the first message.
      const ownInstructions = takesInstructions(caps);
      const base = {
        cwd: req.sandbox.cwd,
        mcpServers,
        ...(ownInstructions && req.systemPrompt
          ? { _meta: { codezal: { instructions: req.systemPrompt } } }
          : {}),
      };
      let fresh = false;
      let options: SessionConfigOption[] = [];
      if (sessionId && caps.loadSession) {
        try {
          options = (await early(peer.request('session/load', { ...base, sessionId }))).configOptions ?? [];
        } catch (err) {
          // A missing login is told as such; anything else means the session is gone.
          if ((err as { code?: unknown }).code === AUTH_REQUIRED) throw err;
          return { ok: false, kind: 'lostSession', message: '', text: '', sessionId: null };
        }
      } else {
        // An agent that cannot load a past session starts over: the turn hands the recent exchange
        // over as it does when a session is lost.
        if (sessionId) return { ok: false, kind: 'lostSession', message: '', text: '', sessionId: null };
        const created: NewSessionResponse = await early(peer.request('session/new', base));
        options = created.configOptions ?? [];
        sessionId = created.sessionId;
        req.onSession(created.sessionId);
        fresh = true;
        // Without them the bot cannot take a note, send a message or ask with a card, and would
        // only say it did: the person hears it once, as its conversation with the agent begins.
        if (req.tools.length && !tools) req.onNote?.(t('engine.acpNoTools', { agent: agent.name }));
      }
      live = true;
      startDone();
      const sid = sessionId!;
      // Each time the session opens, since a loaded one starts in the agent's default mode again. A failure
      // ends the turn: going on would run the agent's steps with no card.
      if (asksOnlyInAskMode(caps))
        await peer.request('session/set_mode', { sessionId: sid, modeId: CODEZAL_ASK_MODE });
      // The model first: what thinking levels there are can depend on it.
      const pick = req.agentModel ? modelChoice(options, req.agentModel) : null;
      if (req.agentModel && !pick && offeredModels(options)?.current !== req.agentModel)
        console.warn(`${agent.name} does not offer ${req.agentModel}; it stays on its own model`);
      if (pick) {
        options = await peer
          .request('session/set_config_option', {
            sessionId: sid,
            configId: pick.configId,
            value: pick.value,
          })
          .then((r) => (r.configOptions?.length ? r.configOptions : options))
          .catch((err: unknown) => {
            console.warn(`${agent.name} kept its model: ${String(err)}`);
            return options;
          });
      }
      const level = req.effort && thoughtLevel(options, req.effort);
      if (level) {
        await peer
          .request('session/set_config_option', {
            sessionId: sid,
            configId: level.configId,
            value: level.value,
          })
          .catch((err: unknown) => console.warn(`${agent.name} kept its thinking level: ${String(err)}`));
      }
      // Told to stop; an agent that does not is ended, along with what it started.
      let grace: NodeJS.Timeout | undefined;
      const onAbort = () => {
        void peer.notify('session/cancel', { sessionId: sid }).catch(() => {});
        grace = setTimeout(() => proc.close(), this.opts.cancelGraceMs ?? CANCEL_GRACE_MS);
        grace.unref();
      };
      req.signal.addEventListener('abort', onAbort, { once: true });
      try {
        // The protocol has no place for instructions: a new session reads them before the first message.
        const prompt =
          fresh && !ownInstructions
            ? `<instructions>\n${req.systemPrompt}\n</instructions>\n\n${withContext(req)}`
            : withContext(req);
        const { stopReason } = await peer.request('session/prompt', {
          sessionId: sid,
          prompt: [{ type: 'text', text: prompt }],
        });
        if (stopReason === 'cancelled' || req.signal.aborted)
          return { ok: false, kind: 'interrupted', message: t('engine.stopped'), text, sessionId };
        if (stopReason === 'max_tokens' || stopReason === 'max_turn_requests')
          return fail(t('engine.acpLimit', { agent: agent.name }), { stepLimit: true });
        if (stopReason === 'refusal')
          return fail(t('engine.acpRefused', { agent: agent.name }), { refused: true });
        return { ok: true, text, sessionId, costUsd: null };
      } finally {
        clearTimeout(grace);
        req.signal.removeEventListener('abort', onAbort);
      }
    };

    try {
      return await Promise.race([app.connectWith(proc.target, work), proc.exited]);
    } catch (thrown) {
      let err = thrown as Error & { code?: unknown; exit?: boolean };
      // A tool that dies closes its output before its exit is told: that exit says what went wrong.
      if (!err.exit && err.code !== AUTH_REQUIRED) {
        const exit = await Promise.race([
          proc.exited.catch((x: Error & { exit?: boolean }) => x),
          new Promise<null>((r) => setTimeout(() => r(null), 500).unref()),
        ]);
        if (exit) err = exit;
      }
      const e = err;
      if (e.code === 'ENOENT')
        return fail(
          t('engine.acpMissing', {
            agent: agent.name,
            detail: this.command(agent.id, added ?? null).command,
          }),
        );
      // Not `auth`: that is Claude's own login, which this says nothing about.
      // Only a built-in agent's tool gets a "Sign in" button where its model is picked.
      if (e.code === AUTH_REQUIRED)
        return fail(t(added ? 'engine.acpLoginByHand' : 'engine.acpLogin', { agent: agent.name }));
      if (e.code === OUTDATED) return fail(t('engine.acpOutdated', { agent: agent.name }));
      if (req.signal.aborted)
        return { ok: false, kind: 'interrupted', message: t('engine.stopped'), text, sessionId };
      if (e.code === START_TIMEOUT) return fail(t('engine.acpStartTimeout', { agent: agent.name }));
      return fail(t('engine.acpFailed', { agent: agent.name, detail: e.message.slice(0, 500) }), {
        ...(e.exit && { crashed: true }),
      });
    } finally {
      proc.close();
      await (tools as { close(): Promise<void> } | null)?.close();
    }
  }
}
