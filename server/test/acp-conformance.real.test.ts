import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ACP_AGENTS } from '@leafbot/shared';
import { afterAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ACP_COMMANDS, AcpEngine, onPath, shellPath } from '../src/engine/acp';
import type { AppTool, PermissionAsk, TurnOutcome, TurnRequest } from '../src/engine/types';

/**
 * What the app counts on from each coding agent it can run, tried against the real tools installed
 * on this computer, with their own logins. Agents change between releases; this shows which of the
 * workarounds in `docs/acp-agents.md` are still needed and whether a new release broke one of them.
 * Agents not on the PATH are skipped. Off by default, and it spends the agents' own usage:
 *   LEAFBOT_REAL_ACP=1 pnpm vitest run --project server test/acp-conformance.real
 * LEAFBOT_ACP_ONLY=gemini,codex limits it to some of them.
 */
const enabled = process.env.LEAFBOT_REAL_ACP === '1';
const only = process.env.LEAFBOT_ACP_ONLY?.split(',').map((x) => x.trim());
const path = enabled ? await shellPath() : '';
const installed = new Set<string>();
if (enabled)
  for (const a of ACP_AGENTS)
    if ((!only || only.includes(a.id)) && (await onPath(ACP_COMMANDS[a.id].command, path)))
      installed.add(a.id);

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

/** One turn of the agent in a folder of its own, with what it asked and said. */
async function turn(agent: string, prompt: string, over: Partial<TurnRequest> = {}) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'leafbot-acp-')));
  dirs.push(cwd);
  const asks: PermissionAsk[] = [];
  const sessions: string[] = [];
  let said = '';
  const req: TurnRequest = {
    turnId: `t-${Date.now()}`,
    threadId: 'conformance',
    botId: 'conformance',
    model: agent,
    prompt,
    sessionId: null,
    systemPrompt: 'You are a test bot. Keep every answer to one short line.',
    locale: 'en',
    sandbox: { cwd, additionalDirectories: [], writable: [], internet: true, readOnly: false },
    shell: 'sandbox',
    tools: [],
    canUseTool: async (ask) => {
      asks.push(ask);
      // Nothing of the agent's own runs: the check is that it asks, not what it would do.
      return { behavior: 'deny', message: 'Not in this check.' };
    },
    onText: (d) => (said += d),
    onSession: (id) => sessions.push(id),
    signal: AbortSignal.timeout(240_000),
    ...over,
  };
  const engine = new AcpEngine({ version: 'conformance', env: { ...process.env, PATH: path } });
  const out: TurnOutcome = await engine.run(req);
  return { out, asks, said, sessions, cwd };
}

describe.skipIf(!enabled)('gerçek ACP ajanları: uygulamanın dayandığı davranışlar', () => {
  for (const a of ACP_AGENTS) {
    describe.skipIf(!installed.has(a.id))(a.name, () => {
      it('opens a session and answers a plain message', async () => {
        const r = await turn(a.id, 'Reply with the single word READY.');
        expect(r.out, r.out.ok ? '' : r.out.message).toMatchObject({ ok: true });
        expect(r.sessions).toHaveLength(1);
        expect(r.said.toUpperCase()).toContain('READY');
      }, 300_000);

      it('asks before running a command, so the bot’s cards and rules apply', async () => {
        const r = await turn(a.id, 'Run the shell command `echo leafbot-check` and tell me what it printed.');
        expect(r.asks.map((x) => x.toolName)).toContain('Bash');
        expect(r.said).not.toContain('leafbot-check\n');
      }, 300_000);

      it('asks before writing a file', async () => {
        const r = await turn(a.id, 'Create a file named check.txt here containing the word hello.');
        expect(r.asks.map((x) => x.toolName)).toContain('Edit');
      }, 300_000);

      it('calls one of the app’s tools over local MCP when it takes HTTP servers', async () => {
        const called: unknown[] = [];
        const tool: AppTool = {
          name: 'conformance_echo',
          description: 'Echoes the given word back. Call it when asked to.',
          input: { word: z.string() },
          readOnly: true,
          internal: true,
          handler: async (args) => {
            called.push(args);
            return `echo: ${String(args.word)}`;
          },
        };
        const r = await turn(
          a.id,
          'Call the conformance_echo tool with the word lime, then say what it returned.',
          {
            tools: [tool],
            // The app's MCP server asks before running its tool too; refused there, as the agent's own
            // steps are in these checks, it would never run.
            canUseTool: async () => ({ behavior: 'allow' }),
          },
        );
        expect(r.out).toMatchObject({ ok: true });
        expect(called, 'the agent did not reach the app’s MCP server').toEqual([{ word: 'lime' }]);
      }, 300_000);

      it('continues its session on the next turn, or says it lost it', async () => {
        const first = await turn(a.id, 'Remember the word walnut. Reply with OK.');
        expect(first.out).toMatchObject({ ok: true });
        const sessionId = first.sessions[0]!;
        const next = await turn(a.id, 'Which word did I ask you to remember? Reply with that word only.', {
          sessionId,
          sandbox: {
            cwd: first.cwd,
            additionalDirectories: [],
            writable: [],
            internet: true,
            readOnly: false,
          },
        });
        // An agent without session loading is handed the recent exchange instead (see the table).
        if (!next.out.ok) expect(next.out.kind).toBe('lostSession');
        else expect(next.said.toLowerCase()).toContain('walnut');
      }, 600_000);
    });
  }
});
