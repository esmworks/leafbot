import { createHash } from 'node:crypto';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import {
  agent as acpAgent,
  RequestError,
  type AgentApp,
  type McpServer,
  type PermissionOption,
  type RequestPermissionResponse,
  type SessionConfigOption,
  type SessionUpdate,
  type ToolCall,
  type ToolCallStatus,
  type ToolCallUpdate,
  type ToolKind,
} from '@agentclientprotocol/sdk';
import { parseVersion } from './agent-tools';
import { JsonLines, RpcError } from './json-lines';

/**
 * Codex driven through its own app server (`codex app-server`), the JSON-RPC interface Codex keeps
 * for programs that run it, presented to the engine as an agent of the Agent Client Protocol. The
 * engine then runs it as it runs any coding agent: the same permission cards, the app's tools over
 * MCP, the same model and effort choices. Codex needs no bridge program to be installed for this.
 *
 * Codex asks before what its rules do not trust (`untrusted`) and writes only in its folder
 * (`workspace-write`, or the app's own sandbox where the server runs for others); each question
 * becomes a permission request. Every request Codex makes is
 * answered, the ones the app has no use for with a refusal, so a turn never waits on an unanswered one.
 */

/** Codex's description of a model, as `model/list` gives it. */
interface CodexModel {
  id: string;
  model: string;
  displayName?: string;
  description?: string;
  hidden?: boolean;
  isDefault?: boolean;
  supportedReasoningEfforts?: { reasoningEffort: string; description?: string }[];
  defaultReasoningEffort?: string;
}

interface Item {
  type: string;
  id: string;
  command?: string;
  cwd?: string;
  server?: string;
  tool?: string;
  arguments?: unknown;
  changes?: { path: string; kind?: unknown }[];
  status?: string;
  action?: { type?: string; url?: string | null; query?: string | null };
  query?: string;
}

/** A session's settings, sent with each turn. */
interface Settings {
  model: string | null;
  effort: string | null;
}

/**
 * The error code an agent's tool answers with when it is older than what the app asks of it; the
 * engine tells the person to update it, in their language.
 */
export const OUTDATED = -32042;

const ASK: PermissionOption[] = [
  { optionId: 'once', name: 'Allow', kind: 'allow_once' },
  { optionId: 'session', name: 'Allow for this session', kind: 'allow_always' },
  { optionId: 'no', name: 'Reject', kind: 'reject_once' },
];

/** How a permission answer reads to Codex. */
function decision(r: RequestPermissionResponse): 'accept' | 'acceptForSession' | 'decline' | 'cancel' {
  if (r.outcome.outcome !== 'selected') return 'cancel';
  const kind = ASK.find((o) => o.optionId === (r.outcome as { optionId: string }).optionId)?.kind;
  return kind === 'allow_once' ? 'accept' : kind === 'allow_always' ? 'acceptForSession' : 'decline';
}

/** The ACP step a Codex item is, for the cards and the activity line; null for items that are no step. */
export function stepOf(item: Item): (ToolCall & { kind: ToolKind; status: ToolCallStatus }) | null {
  const status: ToolCallStatus =
    item.status === 'completed'
      ? 'completed'
      : item.status === 'failed' || item.status === 'declined'
        ? 'failed'
        : 'in_progress';
  switch (item.type) {
    case 'commandExecution':
      return {
        toolCallId: item.id,
        title: item.command ?? 'command',
        kind: 'execute',
        status,
        rawInput: { command: item.command ?? '', ...(item.cwd && { cwd: item.cwd }) },
      };
    case 'fileChange': {
      const paths = (item.changes ?? []).map((c) => c.path);
      return {
        toolCallId: item.id,
        title: paths.join(', ') || 'edit',
        kind: 'edit',
        status,
        locations: paths.map((path) => ({ path })),
        rawInput: { files: paths },
      };
    }
    case 'mcpToolCall':
      return {
        toolCallId: item.id,
        title: `${item.tool ?? 'tool'} (${item.server ?? 'mcp'} MCP Server)`,
        kind: 'other',
        status,
        rawInput: (item.arguments && typeof item.arguments === 'object' ? item.arguments : {}) as never,
      };
    case 'webSearch': {
      const url = item.action?.type === 'openPage' ? item.action.url : null;
      return url
        ? { toolCallId: item.id, title: url, kind: 'fetch', status, rawInput: { url } }
        : {
            toolCallId: item.id,
            title: item.action?.query ?? item.query ?? 'search',
            kind: 'search',
            status,
            rawInput: { query: item.action?.query ?? item.query ?? '' },
          };
    }
    default:
      return null;
  }
}

/**
 * The settings Codex offers for a session: its models, and the thinking levels of the one in use.
 * Hidden models stay out of the list unless the session already uses one.
 */
export function codexOptions(models: CodexModel[], s: Settings): SessionConfigOption[] {
  const shown = models.filter((m) => !m.hidden || m.model === s.model || m.id === s.model);
  const current =
    shown.find((m) => m.model === s.model || m.id === s.model) ?? shown.find((m) => m.isDefault);
  const options: SessionConfigOption[] = [];
  if (shown.length)
    options.push({
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      currentValue: current?.model ?? s.model ?? shown[0]!.model,
      options: shown.map((m) => ({
        value: m.model,
        name: m.displayName || m.model,
        ...(m.description && { description: m.description }),
      })),
    } as SessionConfigOption);
  const efforts = current?.supportedReasoningEfforts ?? [];
  if (efforts.length)
    options.push({
      id: 'effort',
      name: 'Reasoning',
      category: 'thought_level',
      type: 'select',
      currentValue: s.effort ?? current?.defaultReasoningEffort ?? efforts[0]!.reasoningEffort,
      options: efforts.map((e) => ({
        value: e.reasoningEffort,
        name: e.reasoningEffort,
        ...(e.description && { description: e.description }),
      })),
    } as SessionConfigOption);
  return options;
}

/** The app's MCP servers as Codex's settings name them, for the thread they are given to. */
export function mcpConfig(servers: McpServer[]): Record<string, unknown> | null {
  const http = servers.filter(
    (s): s is Extract<McpServer, { type: 'http' }> => 'type' in s && s.type === 'http',
  );
  if (!http.length) return null;
  return {
    mcp_servers: Object.fromEntries(
      http.map((s) => [
        s.name,
        {
          url: s.url,
          ...(s.headers.length && {
            http_headers: Object.fromEntries(s.headers.map((h) => [h.name, h.value])),
          }),
        },
      ]),
    ),
  };
}

/**
 * Whether Codex refused a request it does not know: its app server is newer than the version
 * installed, so the person is told to update Codex rather than shown the protocol's words.
 */
export function tooOld(err: unknown): boolean {
  return err instanceof RpcError && err.code === -32600 && /unknown variant/i.test(err.message);
}

/** Codex's error kinds that mean the person must sign in again. */
const SIGNED_OUT = new Set(['unauthorized']);

/**
 * How long the next turns' Codex processes reuse a model list one of them read: each turn starts
 * Codex anew, and the list changes with the account it runs on, and only now and then besides.
 */
export const MODELS_TTL_MS = 10 * 60_000;
const modelLists = new Map<string, { at: number; models: CodexModel[] }>();

/** When Codex's sign-in was last written, so signing in to another account reads the list again. */
function signedInAt(env: NodeJS.ProcessEnv): string {
  const home = env.CODEX_HOME || (env.HOME ? join(env.HOME, '.codex') : '');
  if (!home) return '';
  try {
    return String(statSync(join(home, 'auth.json')).mtimeMs);
  } catch {
    return '';
  }
}

/**
 * What a model list is kept by: the app's version and the account it was read with (home folders,
 * key, when it signed in). The list is also kept apart by Codex's own version, known once it starts.
 */
export function modelsKey(version: string, env: NodeJS.ProcessEnv): string {
  const key = env.OPENAI_API_KEY ? createHash('sha256').update(env.OPENAI_API_KEY).digest('hex') : '';
  return [version, env.HOME ?? '', env.CODEX_HOME ?? '', key, signedInAt(env)].join('\0');
}

/**
 * An agent of the protocol that runs a Codex app server over the given streams of its process.
 * `version` is the app's own, told to Codex as its client.
 */
export function codexAgent(
  io: { stdin: Writable; stdout: Readable },
  o: {
    version: string;
    /**
     * Codex's own sandbox: `workspace-write` on the owner's computer; none (`danger-full-access`)
     * only where the app runs Codex inside its own sandbox, which then holds it to the bot's folders.
     */
    sandbox?: 'workspace-write' | 'danger-full-access';
    /** Shares the model list with the processes of the next turns, by {@link modelsKey}. */
    modelsKey?: string;
  },
): AgentApp {
  let models: CodexModel[] | null = null;
  const settings = new Map<string, Settings>();
  /** The turn under way, with how to reach the client and end the prompt it answers. */
  let turn: {
    threadId: string;
    turnId: string | null;
    say(u: SessionUpdate): Promise<void>;
    ask(call: ToolCallUpdate): Promise<RequestPermissionResponse>;
    done(stop: 'end_turn' | 'cancelled'): void;
    fail(e: Error): void;
    items: Map<string, Item>;
    cancelled: boolean;
  } | null = null;

  const ofTurn = (p: { threadId?: string }) => (turn && p.threadId === turn.threadId ? turn : null);

  const rpc: JsonLines = new JsonLines(io.stdout, io.stdin, {
    async request(method, raw) {
      const p = (raw ?? {}) as Record<string, unknown>;
      const now = ofTurn(p as { threadId?: string });
      switch (method) {
        case 'item/commandExecution/requestApproval': {
          if (!now) return { decision: 'decline' };
          const item = now.items.get(p.itemId as string);
          const command = (p.command as string | undefined) ?? item?.command ?? '';
          const answer = await now.ask({
            toolCallId: p.itemId as string,
            title: command || ((p.reason as string | undefined) ?? 'command'),
            kind: 'execute',
            rawInput: { command, ...(p.cwd ? { cwd: p.cwd } : {}) },
          });
          return { decision: decision(answer) };
        }
        case 'item/fileChange/requestApproval': {
          if (!now) return { decision: 'decline' };
          const item = now.items.get(p.itemId as string);
          const step = item ? stepOf(item) : null;
          const answer = await now.ask(
            step ?? { toolCallId: p.itemId as string, title: 'edit', kind: 'edit', rawInput: {} },
          );
          return { decision: decision(answer) };
        }
        case 'item/permissions/requestApproval': {
          // More room than the sandbox gives (the network, folders outside): granted only on a yes.
          if (!now) return { permissions: {}, scope: 'turn' };
          const answer = await now.ask({
            toolCallId: p.itemId as string,
            title: (p.reason as string | undefined) ?? 'permissions',
            kind: 'other',
            rawInput: { permissions: p.permissions },
          });
          return decision(answer).startsWith('accept')
            ? { permissions: p.permissions, scope: 'turn' }
            : { permissions: {}, scope: 'turn' };
        }
        case 'execCommandApproval':
        case 'applyPatchApproval': {
          if (!turn) return { decision: 'denied' };
          const command = Array.isArray(p.command) ? (p.command as string[]).join(' ') : '';
          const files = Object.keys((p.fileChanges as Record<string, unknown> | undefined) ?? {});
          const answer = await turn.ask(
            method === 'execCommandApproval'
              ? { toolCallId: p.callId as string, title: command, kind: 'execute', rawInput: { command } }
              : {
                  toolCallId: p.callId as string,
                  title: files.join(', ') || 'edit',
                  kind: 'edit',
                  locations: files.map((path) => ({ path })),
                  rawInput: { files },
                },
          );
          const d = decision(answer);
          return {
            decision:
              d === 'accept'
                ? 'approved'
                : d === 'acceptForSession'
                  ? 'approved_for_session'
                  : d === 'cancel'
                    ? 'abort'
                    : 'denied',
          };
        }
        case 'mcpServer/elicitation/request': {
          // The app's own tools ask the person where they land; another server's question is asked here.
          if (p.serverName === 'leafbot') return { action: 'accept', content: {}, _meta: null };
          if (!now) return { action: 'decline', content: null, _meta: null };
          const answer = await now.ask({
            toolCallId: `elicitation-${String(p.serverName)}`,
            title: `${String(p.message ?? '')} (${String(p.serverName)} MCP Server)`,
            kind: 'other',
            rawInput: {},
          });
          return decision(answer).startsWith('accept')
            ? { action: 'accept', content: {}, _meta: null }
            : { action: 'decline', content: null, _meta: null };
        }
        case 'item/tool/requestUserInput':
          // The person answers in the conversation, not in a form Codex shows.
          return { answers: {} };
        case 'item/tool/call':
          return { contentItems: [], success: false };
        default:
          throw new RpcError(`${method} is not supported`, -32601);
      }
    },
    notification(method, raw) {
      const p = (raw ?? {}) as Record<string, unknown>;
      const now = ofTurn(p as { threadId?: string });
      if (!now) return;
      switch (method) {
        case 'turn/started':
          now.turnId = ((p.turn as { id?: string } | undefined)?.id ?? now.turnId) || null;
          return;
        case 'item/agentMessage/delta':
          void now.say({
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: String(p.delta ?? '') },
          });
          return;
        case 'item/started':
        case 'item/completed': {
          const item = p.item as Item | undefined;
          if (!item?.id) return;
          if (method === 'item/started') now.items.set(item.id, item);
          const step = stepOf(item);
          if (!step) return;
          void now.say(
            method === 'item/started'
              ? { sessionUpdate: 'tool_call', ...step }
              : {
                  sessionUpdate: 'tool_call_update',
                  toolCallId: step.toolCallId,
                  status: step.status,
                  kind: step.kind,
                  title: step.title,
                },
          );
          return;
        }
        case 'turn/plan/updated': {
          const plan = (p.plan as { step: string; status: string }[] | undefined) ?? [];
          void now.say({
            sessionUpdate: 'plan',
            entries: plan.map((s) => ({
              content: s.step,
              priority: 'medium',
              status:
                s.status === 'inProgress'
                  ? 'in_progress'
                  : s.status === 'completed'
                    ? 'completed'
                    : 'pending',
            })),
          });
          return;
        }
        case 'turn/completed': {
          const done = p.turn as {
            status?: string;
            error?: { message?: string; codexErrorInfo?: unknown } | null;
          };
          if (done.status === 'interrupted' || now.cancelled) return now.done('cancelled');
          if (done.status === 'failed') {
            const info = done.error?.codexErrorInfo;
            if (typeof info === 'string' && SIGNED_OUT.has(info))
              return now.fail(RequestError.authRequired());
            // Its own words reach the person: an error the protocol carries keeps its message.
            return now.fail(new RequestError(-32603, done.error?.message ?? 'Codex turn failed'));
          }
          return now.done('end_turn');
        }
        default:
          return;
      }
    },
  });

  /** A request to Codex; one an older Codex does not know asks for an update. */
  const call = <T>(method: string, params?: unknown): Promise<T> =>
    rpc.request<T>(method, params).catch((err: unknown) => {
      if (tooOld(err)) throw new RequestError(OUTDATED, `Codex does not know ${method}`);
      throw err;
    });

  let ready: Promise<string | null> | null = null;
  const start = () =>
    (ready ??= call<{ userAgent?: string }>('initialize', {
      clientInfo: { name: 'leafbot', title: 'Leaf Bot', version: o.version },
      capabilities: { experimentalApi: false, requestAttestation: false },
    }).then((r) => {
      rpc.notify('initialized');
      // The user agent names the client, then Codex's own version.
      return parseVersion((r.userAgent ?? '').split('/').slice(1).join('/'));
    }));

  /** Codex's models, read once per process and kept a while for the next: the same for every session. */
  const listModels = async () => {
    if (models) return models;
    // A Codex updated since then may offer other models.
    const keptBy = o.modelsKey && `${o.modelsKey}\0${(await start()) ?? ''}`;
    const kept = keptBy ? modelLists.get(keptBy) : undefined;
    if (kept && Date.now() - kept.at < MODELS_TTL_MS) return (models = kept.models);
    const all: CodexModel[] = [];
    let cursor: string | null = null;
    do {
      const page: { data: CodexModel[]; nextCursor: string | null } = await call('model/list', {
        ...(cursor && { cursor }),
      });
      all.push(...page.data);
      cursor = page.nextCursor;
    } while (cursor && all.length < 500);
    models = all;
    // An empty answer is not kept: it would hide every model from the next turns.
    if (keptBy && all.length) modelLists.set(keptBy, { at: Date.now(), models: all });
    return all;
  };

  /** Codex runs only once signed in, with ChatGPT or a key; without, the engine tells the person. */
  const signedIn = async () => {
    const r = await call<{ account: unknown; requiresOpenaiAuth?: boolean }>('account/read', {});
    if (!r.account && r.requiresOpenaiAuth !== false) throw RequestError.authRequired();
  };

  const threadParams = (cwd: string, mcpServers: McpServer[]) => {
    const config = mcpConfig(mcpServers);
    return {
      cwd,
      approvalPolicy: 'untrusted',
      sandbox: o.sandbox ?? 'workspace-write',
      ...(config && { config }),
    };
  };

  return acpAgent({ name: 'codex' })
    .onRequest('initialize', async () => {
      const version = await start();
      return {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, mcpCapabilities: { http: true } },
        agentInfo: { name: 'codex', title: 'Codex', version: version ?? '' },
      };
    })
    .onRequest('session/new', async ({ params }) => {
      await start();
      await signedIn();
      const r = await call<{ thread: { id: string }; model?: string; reasoningEffort?: string | null }>(
        'thread/start',
        threadParams(params.cwd, params.mcpServers),
      );
      const s: Settings = { model: r.model ?? null, effort: r.reasoningEffort ?? null };
      settings.set(r.thread.id, s);
      return { sessionId: r.thread.id, configOptions: codexOptions(await listModels(), s) };
    })
    .onRequest('session/load', async ({ params }) => {
      await start();
      await signedIn();
      let r: { model?: string; reasoningEffort?: string | null };
      try {
        r = await rpc.request('thread/resume', {
          threadId: params.sessionId,
          ...threadParams(params.cwd, params.mcpServers),
          excludeTurns: true,
        });
      } catch (err) {
        // A thread Codex no longer has: the engine starts a new one with the recent exchange.
        throw new RequestError(-32603, `Codex has no such thread: ${(err as Error).message}`);
      }
      const s: Settings = { model: r.model ?? null, effort: r.reasoningEffort ?? null };
      settings.set(params.sessionId, s);
      return { configOptions: codexOptions(await listModels(), s) };
    })
    .onRequest('session/set_config_option', async ({ params }) => {
      const s = settings.get(params.sessionId) ?? { model: null, effort: null };
      const value = String(params.value);
      const all = await listModels();
      if (params.configId === 'model') {
        s.model = value;
        // A level the new model does not take goes back to the model's own.
        const m = all.find((x) => x.model === value || x.id === value);
        if (s.effort && !m?.supportedReasoningEfforts?.some((e) => e.reasoningEffort === s.effort))
          s.effort = null;
      } else if (params.configId === 'effort') s.effort = value;
      settings.set(params.sessionId, s);
      return { configOptions: codexOptions(all, s) };
    })
    .onNotification('session/cancel', ({ params }) => {
      if (!turn || turn.threadId !== params.sessionId) return;
      turn.cancelled = true;
      if (turn.turnId)
        void rpc.request('turn/interrupt', { threadId: turn.threadId, turnId: turn.turnId }).catch(() => {});
    })
    .onRequest('session/prompt', async ({ params, client }) => {
      const s = settings.get(params.sessionId) ?? { model: null, effort: null };
      const text = params.prompt.map((b) => (b.type === 'text' ? b.text : '')).join('\n');
      const sessionId = params.sessionId;
      const result = new Promise<'end_turn' | 'cancelled'>((resolve, reject) => {
        turn = {
          threadId: sessionId,
          turnId: null,
          say: (update) => client.notify('session/update', { sessionId, update }).catch(() => {}),
          ask: (toolCall) =>
            client.request('session/request_permission', { sessionId, toolCall, options: ASK }),
          done: resolve,
          fail: reject,
          items: new Map(),
          cancelled: false,
        };
      });
      try {
        const started = await call<{ turn: { id: string } }>('turn/start', {
          threadId: sessionId,
          input: [{ type: 'text', text, text_elements: [] }],
          ...(s.model && { model: s.model }),
          ...(s.effort && { effort: s.effort }),
        });
        const now = turn as { turnId: string | null; cancelled: boolean; threadId: string } | null;
        if (now) {
          now.turnId = started.turn.id;
          // A stop that came before Codex named the turn is sent now that it has one.
          if (now.cancelled)
            void rpc
              .request('turn/interrupt', { threadId: now.threadId, turnId: started.turn.id })
              .catch(() => {});
        }
        return { stopReason: await Promise.race([result, rpc.closed]) };
      } finally {
        turn = null;
      }
    });
}
