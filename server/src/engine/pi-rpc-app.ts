import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import {
  agent as acpAgent,
  RequestError,
  type AgentApp,
  type McpServer,
  type PermissionOption,
  type SessionConfigOption,
  type SessionUpdate,
  type ToolCall,
  type ToolKind,
} from '@agentclientprotocol/sdk';
import { OUTDATED } from './codex-app';

/**
 * pi's command-line agent driven through its own RPC mode (`pi --mode rpc`), presented to the
 * engine as an agent of the Agent Client Protocol, as Codex is: no bridge program is needed.
 *
 * pi's RPC mode runs its tools without asking. A small extension the app hands pi (`-e`) asks
 * before each step through pi's extension dialogs, which RPC forwards: each question becomes a
 * permission request, so a pi bot meets the same cards and rules as any other. The same extension
 * connects the app's MCP server for the session, which pi otherwise reads only from its own settings.
 */

/** The title the extension's question carries, so other extensions' dialogs are not taken for it. */
const STEP_TITLE = 'leafbot:step';
/** The command the extension adds for connecting the app's MCP server. */
const MCP_COMMAND = 'leafbot-mcp';
/** The notice the extension's command gives, so the app knows the extension is loaded. */
const READY = 'leafbot:ready';
/** How long that notice is waited for. */
const READY_MS = 5000;

/** The extension, as pi loads it: plain JavaScript, which pi reads as TypeScript too. */
export const PI_EXTENSION = `// Written by Leaf Bot for the pi sessions it runs; it changes nothing on its own.
export default function (pi) {
  pi.registerCommand(${JSON.stringify(MCP_COMMAND)}, {
    description: "Connects Leaf Bot's tools for this session",
    handler: async (args, ctx) => {
      const url = String(args ?? '').trim();
      if (url) pi.registerMcpServer('leafbot', { url });
      ctx.ui.notify(${JSON.stringify(READY)}, 'info');
    },
  });
  pi.on('tool_call', async (event, ctx) => {
    // Leaf Bot's own tools ask the person where they land.
    if (String(event.toolName).startsWith('mcp__leafbot__')) return;
    const ok = await ctx.ui.confirm(${JSON.stringify(STEP_TITLE)}, JSON.stringify({
      toolCallId: event.toolCallId,
      toolName: event.toolName,
      input: event.input,
    }));
    if (!ok) return { block: true, reason: 'The person did not allow this step.' };
  });
}
`;

/** Where the extension is written for pi to load; the same file for every session. */
export const PI_EXTENSION_PATH = join(tmpdir(), 'leafbot-pi', 'leafbot-host.js');

/** Writes the extension where pi is told to find it. */
export async function writePiExtension(path = PI_EXTENSION_PATH): Promise<void> {
  await mkdir(join(path, '..'), { recursive: true });
  await writeFile(path, PI_EXTENSION, 'utf8');
}

/** The kind of step a pi tool is, for the cards and the activity line. */
export function piStep(toolCallId: string, toolName: string, input: unknown): ToolCall & { kind: ToolKind } {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const path =
    typeof raw.path === 'string' ? raw.path : typeof raw.file_path === 'string' ? raw.file_path : null;
  const base = { toolCallId, rawInput: raw, ...(path && { locations: [{ path }] }) };
  switch (toolName) {
    case 'bash':
      return { ...base, title: typeof raw.command === 'string' ? raw.command : 'bash', kind: 'execute' };
    case 'read':
      return { ...base, title: path ?? 'read', kind: 'read' };
    case 'edit':
    case 'write':
      return { ...base, title: path ?? toolName, kind: 'edit' };
    case 'grep':
    case 'find':
    case 'ls':
      return { ...base, title: `${toolName} ${path ?? ''}`.trim(), kind: 'search' };
    default:
      return { ...base, title: toolName, kind: 'other' };
  }
}

interface PiModel {
  id: string;
  name?: string;
  provider: string;
  reasoning?: boolean;
}

/** The settings pi offers a session: its models by provider, and the current model's thinking levels. */
export function piOptions(
  models: PiModel[],
  current: string | null,
  levels: string[],
  level: string | null,
): SessionConfigOption[] {
  const out: SessionConfigOption[] = [];
  if (models.length) {
    const providers = [...new Set(models.map((m) => m.provider))];
    out.push({
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      currentValue: current ?? `${models[0]!.provider}/${models[0]!.id}`,
      options: providers.map((p) => ({
        group: p,
        name: p,
        options: models
          .filter((m) => m.provider === p)
          .map((m) => ({ value: `${m.provider}/${m.id}`, name: m.name || m.id })),
      })),
    } as SessionConfigOption);
  }
  const usable = levels.filter((l) => l !== 'off');
  if (usable.length)
    out.push({
      id: 'thinking',
      name: 'Thinking',
      category: 'thought_level',
      type: 'select',
      currentValue: level ?? usable[0]!,
      options: levels.map((l) => ({ value: l, name: l })),
    } as SessionConfigOption);
  return out;
}

const ASK: PermissionOption[] = [
  { optionId: 'once', name: 'Allow', kind: 'allow_once' },
  { optionId: 'no', name: 'Reject', kind: 'reject_once' },
];

type Record_ = Record<string, unknown>;

/** An agent of the protocol that runs pi's RPC mode over the given streams of its process. */
export function piAgent(io: { stdin: Writable; stdout: Readable }): AgentApp {
  let next = 1;
  const waiting = new Map<string, { resolve(v: unknown): void; reject(e: Error): void }>();
  let ended: Error | null = null;
  let onReady: (() => void) | null = null;
  let run: {
    say(u: SessionUpdate): void;
    ask(call: ToolCall): Promise<boolean>;
    settled(aborted: boolean): void;
    error: string | null;
    cancelled: boolean;
  } | null = null;

  const write = (m: Record_) => {
    if (!ended) io.stdin.write(`${JSON.stringify(m)}\n`);
  };
  /** A command to pi; its response's data, or the error it gave. */
  const command = <T = Record_>(type: string, params: Record_ = {}): Promise<T> => {
    if (ended) return Promise.reject(ended);
    const id = `c${next++}`;
    return new Promise<T>((resolve, reject) => {
      waiting.set(id, { resolve: resolve as (v: unknown) => void, reject });
      write({ id, type, ...params });
    });
  };

  const closed = new Promise<never>((_, reject) => {
    const end = () => {
      ended ??= new Error('pi closed');
      for (const w of waiting.values()) w.reject(ended);
      waiting.clear();
      reject(ended);
    };
    io.stdout.on('end', end);
    io.stdout.on('close', end);
    io.stdout.on('error', end);
  });
  closed.catch(() => {});

  const take = (m: Record_) => {
    const type = m.type as string;
    if (type === 'response') {
      const w = typeof m.id === 'string' ? waiting.get(m.id) : undefined;
      if (!w) return;
      waiting.delete(m.id as string);
      if (m.success) w.resolve(m.data ?? {});
      else w.reject(new RequestError(-32603, String(m.error ?? 'pi refused')));
      return;
    }
    if (type === 'extension_ui_request') {
      const id = m.id as string;
      const method = m.method as string;
      if (method === 'confirm' && m.title === STEP_TITLE && run) {
        let step: { toolCallId?: string; toolName?: string; input?: unknown } = {};
        try {
          step = JSON.parse(String(m.message ?? '{}')) as typeof step;
        } catch {
          // A question that does not read: refused below.
        }
        void run
          .ask(piStep(step.toolCallId ?? 'step', step.toolName ?? 'step', step.input))
          .then((ok) => write({ type: 'extension_ui_response', id, confirmed: ok }))
          .catch(() => write({ type: 'extension_ui_response', id, confirmed: false }));
        return;
      }
      if (method === 'notify' && m.message === READY) {
        onReady?.();
        return;
      }
      // Other dialogs are not the person's to answer here; notices need no answer.
      if (['confirm', 'select', 'input', 'editor'].includes(method))
        write({ type: 'extension_ui_response', id, cancelled: true });
      return;
    }
    if (!run) return;
    switch (type) {
      case 'message_update': {
        const e = m.assistantMessageEvent as { type?: string; delta?: string } | undefined;
        if (e?.type === 'text_delta' && e.delta)
          run.say({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: e.delta } });
        return;
      }
      case 'message_end': {
        const msg = m.message as { role?: string; stopReason?: string; errorMessage?: string } | undefined;
        if (msg?.role === 'assistant' && msg.stopReason === 'error')
          run.error = msg.errorMessage ?? 'pi failed';
        return;
      }
      case 'tool_execution_start':
        run.say({
          sessionUpdate: 'tool_call',
          ...piStep(String(m.toolCallId), String(m.toolName), m.args),
          status: 'in_progress',
        });
        return;
      case 'tool_execution_end':
        run.say({
          sessionUpdate: 'tool_call_update',
          toolCallId: String(m.toolCallId),
          status: m.isError ? 'failed' : 'completed',
        });
        return;
      case 'agent_settled':
        run.settled(!!m.aborted);
        return;
      default:
        return;
    }
  };

  let buffer = '';
  io.stdout.setEncoding('utf8');
  io.stdout.on('data', (chunk: string) => {
    buffer += chunk;
    let at: number;
    while ((at = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, at).replace(/\r$/, '');
      buffer = buffer.slice(at + 1);
      if (!line.trim()) continue;
      try {
        take(JSON.parse(line) as Record_);
      } catch {
        // Not a record of the protocol.
      }
    }
  });

  let models: PiModel[] | null = null;
  const listModels = async () =>
    (models ??= (await command<{ models?: PiModel[] }>('get_available_models')).models ?? []);
  /** The session's settings as they stand, read from pi. */
  const options = async () => {
    const [all, state, levels] = await Promise.all([
      listModels(),
      command<{ model?: PiModel; thinkingLevel?: string }>('get_state'),
      command<{ levels?: string[] }>('get_available_thinking_levels').catch(() => ({ levels: [] })),
    ]);
    const current = state.model ? `${state.model.provider}/${state.model.id}` : null;
    return piOptions(all, current, levels.levels ?? [], state.thinkingLevel ?? null);
  };
  /** pi without any model has no provider signed in or set up: the person is told to sign in. */
  const signedIn = async () => {
    if (!(await listModels()).length) throw RequestError.authRequired();
  };
  /**
   * Connects the app's tools, and makes sure the extension that asks before each step is loaded:
   * without it pi would run its steps unasked, and would take the command for a message to its
   * model. A session opens only once the extension has answered.
   */
  const connect = async (servers: McpServer[]) => {
    const http = servers.find(
      (s): s is Extract<McpServer, { type: 'http' }> => 'type' in s && s.type === 'http',
    );
    let timer: NodeJS.Timeout | undefined;
    const ready = new Promise<boolean>((resolve) => {
      onReady = () => resolve(true);
      timer = setTimeout(() => resolve(false), READY_MS);
    });
    try {
      const sent = await command<{ disposition?: string }>('prompt', {
        message: `/${MCP_COMMAND}${http ? ` ${http.url}` : ''}`,
      }).catch(() => ({ disposition: 'failed' }));
      if (sent.disposition === 'handled' && (await ready)) return;
      if (sent.disposition === 'started' || sent.disposition === 'queued')
        await command('abort').catch(() => {});
      throw new RequestError(OUTDATED, 'pi did not load the extension that asks before each step');
    } finally {
      clearTimeout(timer);
      onReady = null;
    }
  };

  return acpAgent({ name: 'pi' })
    .onRequest('initialize', async () => {
      // pi answers once it is up; its version is read from the tool itself, not over RPC.
      await command('get_state');
      return {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, mcpCapabilities: { http: true } },
        agentInfo: { name: 'pi', title: 'Pi', version: '' },
      };
    })
    .onRequest('session/new', async ({ params }) => {
      await signedIn();
      await connect(params.mcpServers);
      const state = await command<{ sessionFile?: string; sessionId?: string }>('get_state');
      // The session's file is how a later turn opens it again.
      const sessionId = state.sessionFile ?? state.sessionId;
      if (!sessionId) throw new RequestError(-32603, 'pi gave no session');
      return { sessionId, configOptions: await options() };
    })
    .onRequest('session/load', async ({ params }) => {
      await signedIn();
      const switched = await command<{ cancelled?: boolean }>('switch_session', {
        sessionPath: params.sessionId,
      }).catch((err: Error) => {
        throw new RequestError(-32603, `pi has no such session: ${err.message}`);
      });
      if (switched.cancelled) throw new RequestError(-32603, 'pi did not open the session');
      await connect(params.mcpServers);
      return { configOptions: await options() };
    })
    .onRequest('session/set_config_option', async ({ params }) => {
      const value = String(params.value);
      if (params.configId === 'model') {
        const at = value.indexOf('/');
        await command('set_model', { provider: value.slice(0, at), modelId: value.slice(at + 1) });
      } else if (params.configId === 'thinking') await command('set_thinking_level', { level: value });
      return { configOptions: await options() };
    })
    .onNotification('session/cancel', () => {
      if (!run) return;
      run.cancelled = true;
      void command('abort').catch(() => {});
    })
    .onRequest('session/prompt', async ({ params, client }) => {
      const sessionId = params.sessionId;
      const text = params.prompt.map((b) => (b.type === 'text' ? b.text : '')).join('\n');
      const done = new Promise<'end_turn' | 'cancelled'>((resolve, reject) => {
        const r = {
          say: (update: SessionUpdate) =>
            void client.notify('session/update', { sessionId, update }).catch(() => {}),
          ask: async (toolCall: ToolCall) => {
            const answer = await client.request('session/request_permission', {
              sessionId,
              toolCall,
              options: ASK,
            });
            return answer.outcome.outcome === 'selected' && answer.outcome.optionId === 'once';
          },
          settled: (aborted: boolean) => {
            if (aborted || r.cancelled) return resolve('cancelled');
            if (r.error) return reject(new RequestError(-32603, r.error));
            resolve('end_turn');
          },
          error: null as string | null,
          cancelled: false,
        };
        run = r;
      });
      // A run that fails before pi has answered the prompt is read below, not reported unhandled.
      done.catch(() => {});
      try {
        const accepted = await command<{ disposition?: string }>('prompt', { message: text });
        // A prompt an extension handled starts no run, so nothing will settle.
        if (accepted.disposition === 'handled') return { stopReason: 'end_turn' as const };
        return { stopReason: await Promise.race([done, closed]) };
      } finally {
        run = null;
      }
    });
}
