import { agent as acpAgent, RequestError, type AgentApp, type SessionUpdate } from '@agentclientprotocol/sdk';

/** What the fake agent was asked, and what it heard back. */
export interface Seen {
  prompts: string[];
  loads: string[];
  cancelled: boolean;
  answers: unknown[];
  toolResults: unknown[];
  /** Session settings the client changed, as configId=value. */
  configs: string[];
  /** How many sessions were opened. */
  news: number;
  /** The `_meta` each session/new and session/load came with, in order. */
  metas: unknown[];
  /** Modes the client put the session in, in order. */
  modes: string[];
}

/**
 * A coding agent speaking the protocol, in this process: what it does with a prompt is `onPrompt`.
 */
export function fakeAgent(opts: {
  loadSession?: boolean;
  http?: boolean;
  /** Session settings the agent offers when a session starts. */
  configOptions?: unknown[];
  /** A new session is refused until the person signs in to the agent. */
  signedOut?: boolean;
  /** The agent says it takes instructions for its system prompt in `_meta.codezal.instructions`. */
  instructions?: boolean;
  /** Changing the session's mode fails. */
  refuseMode?: boolean;
  onPrompt?: (
    say: (u: SessionUpdate) => Promise<void>,
    ctx: {
      ask: (u: unknown) => Promise<unknown>;
      mcpUrl: string | null;
      seen: Seen;
      cancelled: Promise<void>;
    },
  ) => Promise<string>;
}) {
  const seen: Seen = {
    prompts: [],
    loads: [],
    cancelled: false,
    answers: [],
    toolResults: [],
    configs: [],
    news: 0,
    metas: [],
    modes: [],
  };
  let mcpUrl: string | null = null;
  let onCancel = () => {};
  const cancelled = new Promise<void>((r) => (onCancel = r));
  const app: AgentApp = acpAgent({ name: 'fake' })
    .onRequest('initialize', () => ({
      protocolVersion: 1,
      agentCapabilities: {
        loadSession: !!opts.loadSession,
        mcpCapabilities: { http: !!opts.http },
        ...(opts.instructions ? { _meta: { codezal: { instructions: true } } } : {}),
      },
      agentInfo: { name: 'fake', version: '1.2.3' },
    }))
    .onRequest('session/new', ({ params }) => {
      seen.news += 1;
      seen.metas.push(params._meta);
      if (opts.signedOut) throw RequestError.authRequired();
      mcpUrl = params.mcpServers.find((s) => 'url' in s)?.url ?? null;
      return {
        sessionId: 's1',
        ...(opts.configOptions ? { configOptions: opts.configOptions as never } : {}),
      };
    })
    .onRequest('session/set_config_option', ({ params }) => {
      seen.configs.push(`${params.configId}=${String(params.value)}`);
      // The settings as they stand after the change, as an agent answers.
      return {
        configOptions: ((opts.configOptions ?? []) as { id: string }[]).map((o) =>
          o.id === params.configId ? { ...o, currentValue: params.value } : o,
        ) as never,
      };
    })
    .onRequest('session/set_mode', ({ params }) => {
      if (opts.refuseMode) throw RequestError.internalError();
      seen.modes.push(params.modeId);
      return {};
    })
    .onRequest('session/load', async ({ params, client }) => {
      seen.loads.push(params.sessionId);
      seen.metas.push(params._meta);
      if (params.sessionId !== 's1') throw new Error('no such session');
      mcpUrl = params.mcpServers.find((s) => 'url' in s)?.url ?? null;
      // A loaded session replays its past first.
      await client.notify('session/update', {
        sessionId: 's1',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'OLD ' } },
      });
      return opts.configOptions ? { configOptions: opts.configOptions as never } : {};
    })
    .onNotification('session/cancel', () => {
      seen.cancelled = true;
      onCancel();
    })
    .onRequest('session/prompt', async ({ params, client }) => {
      const first = params.prompt[0];
      seen.prompts.push(first?.type === 'text' ? first.text : '');
      const say = (update: SessionUpdate) =>
        client.notify('session/update', { sessionId: params.sessionId, update });
      const ask = async (toolCall: unknown) => {
        const answer = await client.request('session/request_permission', {
          sessionId: params.sessionId,
          toolCall: toolCall as never,
          options: [
            { optionId: 'once', name: 'Allow', kind: 'allow_once' },
            { optionId: 'always', name: 'Always', kind: 'allow_always' },
            { optionId: 'no', name: 'Reject', kind: 'reject_once' },
          ],
        });
        seen.answers.push(answer.outcome);
        return answer.outcome;
      };
      const stop = await (
        opts.onPrompt ??
        (async (s) => {
          await s({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Merhaba' } });
          return 'end_turn';
        })
      )(say, { ask, mcpUrl, seen, cancelled });
      return { stopReason: stop as 'end_turn' };
    });
  return { app, seen };
}
