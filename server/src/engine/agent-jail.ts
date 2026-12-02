import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DialOptions } from '@leafbot/shared/egress';
import { KEPT_ENV, quoted, sandboxCli, sandboxHelpers } from './pi-shell';
import { hostIn, startSandboxProxy, type SandboxProxy } from './sandbox-proxy';
import type { Sandbox } from './types';

/**
 * The hosts Codex itself talks to for a ChatGPT plan: its sign-in, the plan's service and OpenAI's
 * API. A bot with the internet off reaches these and nothing else. Not checked against a running
 * Codex yet: a host missing here shows as Codex failing to reach its service with the internet off.
 */
export const CODEX_HOSTS = ['chatgpt.com', 'openai.com'] as const;

/**
 * The name the app's tools are reached by from inside the sandbox. It ends in `.invalid`, which no
 * resolver answers, so only the sandbox's own way out knows where it goes.
 */
export const TOOLS_HOST = 'leafbot-tools.invalid';

export interface AgentJailOptions {
  /** Where the jail keeps its settings, home and temporary files; inside the server's data. */
  dir: string;
  /** Folders the agent may not read (the server's data, its home); the ones below reopen. */
  hidden: string[];
  /** The bot's folders, and whether it may reach the internet. */
  sandbox: Pick<Sandbox, 'cwd' | 'additionalDirectories' | 'writable' | 'internet'>;
  /** More folders it reads but never writes: the agent's own program. */
  read: string[];
  /** More folders it writes: the folder its login and sessions are kept in. */
  write: string[];
  /** Variables of its own, over the few it keeps from the server's. */
  env: Record<string, string>;
  /** Hosts it reaches when the bot's internet is off; with it on, any public host. */
  service: readonly string[];
  /** A host on the internet was reached: what comes back is outside text. */
  onReach?: (host: string) => void;
  /** Tests run a stand-in for the sandbox's program. */
  cli?: string;
  dial?: DialOptions;
}

export interface AgentJail {
  /** How to start the agent's command inside the sandbox, and the variables it starts with. */
  command: { command: string; args: string[] };
  env: Record<string, string>;
  /** The address the agent reaches the app's tools by, for the tools served at this one. */
  tools(url: string): string;
  /** Ends the way out and removes the jail's files; called once the agent is gone. */
  close(): void;
}

/**
 * A coding agent run in the OS sandbox the API-key bots' commands run in, for a server where it
 * runs for others rather than on its owner's computer: it sees the bot's own folders, the folders
 * it is given, and nothing else of the server's data; it starts with an environment built from
 * scratch; it reaches the network only through a way out of its own, which with the bot's internet
 * off lets through the agent's own service alone. The app's tools are served on this computer,
 * which the sandbox's network cannot reach: that way out carries them under a name of its own.
 */
export async function agentJail(
  agent: { command: string; args: string[] },
  o: AgentJailOptions,
): Promise<AgentJail> {
  mkdirSync(o.dir, { recursive: true, mode: 0o700 });
  const own = mkdtempSync(join(o.dir, 'agent-'));
  let proxy: SandboxProxy | null = null;
  try {
    const home = join(own, 'home');
    const temp = join(own, 'tmp');
    mkdirSync(home, { mode: 0o700 });
    mkdirSync(temp, { mode: 0o700 });
    let toolsPort: number | null = null;
    proxy = await startSandboxProxy({
      onReach: (host) => {
        // Its own service and the app's tools are not outside text; anything else is.
        if (host !== TOOLS_HOST && !hostIn(host, o.service)) o.onReach?.(host);
      },
      dial: o.dial,
      ...(!o.sandbox.internet && { only: o.service }),
      inside: { host: TOOLS_HOST, port: () => toolsPort },
    });
    const settings = join(own, 'settings.json');
    writeFileSync(
      settings,
      JSON.stringify({
        network: {
          allowedDomains: [],
          deniedDomains: [],
          httpProxyPort: proxy.httpPort,
          socksProxyPort: proxy.socksPort,
        },
        filesystem: {
          denyRead: [...new Set(o.hidden)],
          allowRead: [
            o.sandbox.cwd,
            ...o.sandbox.additionalDirectories,
            ...o.read,
            ...o.write,
            own,
            ...sandboxHelpers(),
          ],
          allowWrite: [...o.sandbox.writable, ...o.write, home, temp],
          denyWrite: [],
        },
      }),
      { mode: 0o600 },
    );
    const env: Record<string, string> = {};
    for (const k of KEPT_ENV) {
      const v = process.env[k];
      if (v) env[k] = v;
    }
    Object.assign(env, { HOME: home, NO_COLOR: '1' }, o.env);
    // `exec`, so the agent itself is what the sandbox's program waits on and signals.
    const line = [agent.command, ...agent.args].map(quoted).join(' ');
    const p = proxy;
    let closed = false;
    return {
      command: {
        command: process.execPath,
        args: [
          o.cli ?? sandboxCli(),
          '--settings',
          settings,
          '-c',
          `export TMPDIR=${quoted(temp)}\nexec ${line}`,
        ],
      },
      env,
      tools(url) {
        const u = new URL(url);
        toolsPort = Number(u.port);
        u.hostname = TOOLS_HOST;
        return u.toString();
      },
      close() {
        if (closed) return;
        closed = true;
        p.close();
        rmSync(own, { recursive: true, force: true });
      },
    };
  } catch (err) {
    proxy?.close();
    rmSync(own, { recursive: true, force: true });
    throw err;
  }
}
