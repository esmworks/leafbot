import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import { connect as netConnect, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AcpEngine } from '../src/engine/acp';
import { agentJail, CODEX_HOSTS, TOOLS_HOST, type AgentJail } from '../src/engine/agent-jail';
import type { AppTool, TurnRequest } from '../src/engine/types';
import { probeShellSandbox } from '../src/shell-sandbox';

const sandboxed = (await probeShellSandbox()).status === 'ok';

/**
 * A stand-in for Codex: answers a line on its input as the app server would, then says what it can
 * see, write and reach from inside the jail, one finding per line.
 */
const AGENT = `
read line
echo "got:$line"
echo "key:\${OPENAI_API_KEY:-none}:\${LEAFBOT_TEST_SECRET:-none}:$CODEX_HOME"
cat "$1/vault.key" 2>/dev/null || echo "vault:hidden"
cat "$2/auth.json" 2>/dev/null || echo "other:hidden"
echo signed > "$CODEX_HOME/auth.json" && echo "home:written"
echo x > "$1/planted" 2>/dev/null || echo "data:unwritable"
echo "tools:$(curl -sS -m 5 "$3" 2>/dev/null)"
echo "wrongport:$(curl -sS -m 5 "http://${TOOLS_HOST}:1/" 2>/dev/null)"
echo "site:$(curl -sS -m 5 "http://ornek.test:$4/" 2>/dev/null)"
echo "service:$(curl -sS -m 5 "http://chatgpt.com:$4/" 2>/dev/null)"
`;

/**
 * A stand-in for `codex app-server`: answers the app server's requests, keeps what it was asked in
 * its home, and for a turn lists the app's tools at the address it was given, as Codex's MCP client
 * would, through the way out its environment names.
 */
const CODEX = `
const http = require('node:http');
const fs = require('node:fs');
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
let mcp = null;
const listTools = () => new Promise((resolve) => {
  const proxy = new URL(process.env.HTTP_PROXY);
  const target = new URL(mcp);
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
  const req = http.request({
    host: proxy.hostname, port: proxy.port, method: 'POST', path: mcp,
    headers: { host: target.host, 'content-type': 'application/json',
      accept: 'application/json, text/event-stream', 'content-length': Buffer.byteLength(body) },
  }, (res) => { let t = ''; res.on('data', (d) => (t += d)); res.on('end', () => resolve(t)); });
  req.on('error', (e) => resolve('error:' + e.message));
  req.end(body);
});
let buf = '';
process.stdin.on('data', async (chunk) => {
  buf += chunk;
  let at;
  while ((at = buf.indexOf('\\n')) >= 0) {
    const m = JSON.parse(buf.slice(0, at));
    buf = buf.slice(at + 1);
    fs.appendFileSync(process.env.CODEX_HOME + '/seen.jsonl', JSON.stringify(m) + '\\n');
    const reply = (result) => send({ id: m.id, result });
    const p = m.params || {};
    if (m.method === 'initialize') reply({ userAgent: 'leafbot/0.172.0' });
    else if (m.method === 'account/read') reply({ account: { type: 'chatgpt' }, requiresOpenaiAuth: true });
    else if (m.method === 'model/list') reply({ data: [], nextCursor: null });
    else if (m.method === 'thread/start') {
      mcp = p.config && p.config.mcp_servers.leafbot.url;
      reply({ thread: { id: 'th-1' }, model: 'gpt-a', reasoningEffort: null });
    } else if (m.method === 'turn/start') {
      reply({ turn: { id: 'turn-1' } });
      const listed = await listTools();
      const say = (method, params) => send({ method, params: { threadId: p.threadId, turnId: 'turn-1', ...params } });
      say('item/agentMessage/delta', { delta: /note_take/.test(listed) ? 'tools:note_take' : 'tools:none ' + listed });
      say('turn/completed', { turn: { id: 'turn-1', status: 'completed', error: null } });
    } else if (m.id !== undefined && m.method) send({ id: m.id, error: { code: -32601, message: 'no' } });
  }
});
`;

describe.skipIf(!sandboxed)('a coding agent in the sandbox, on a server for others', () => {
  let dir: string;
  let cwd: string;
  let data: string;
  let home: string;
  let other: string;
  let script: string;
  let site: Server;
  let tools: Server;
  let sitePort: number;
  let toolsPort: number;
  let jail: AgentJail | null = null;

  beforeAll(async () => {
    site = createServer((_req, res) => res.end('outside'));
    tools = createServer((req, res) => res.end(req.url === '/secret/mcp' ? 'tools-ok' : 'wrong'));
    await Promise.all([site, tools].map((s) => new Promise<void>((r) => s.listen(0, '127.0.0.1', r))));
    sitePort = (site.address() as AddressInfo).port;
    toolsPort = (tools.address() as AddressInfo).port;
  });
  afterAll(() => {
    site.close();
    tools.close();
  });

  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'leafbot-jail-')));
    cwd = join(dir, 'thread');
    data = join(dir, 'data');
    home = join(data, 'codex', 'accounts', 'one');
    other = join(data, 'codex', 'accounts', 'two');
    const program = join(data, 'agent-tools');
    for (const d of [cwd, home, other, program]) mkdirSync(d, { recursive: true });
    writeFileSync(join(data, 'vault.key'), 'vault-secret');
    writeFileSync(join(other, 'auth.json'), 'other-plan');
    script = join(program, 'agent.sh');
    writeFileSync(script, AGENT);
    process.env.LEAFBOT_TEST_SECRET = 'server-secret';
    process.env.OPENAI_API_KEY = 'sk-server';
  });
  afterEach(() => {
    jail?.close();
    jail = null;
    delete process.env.LEAFBOT_TEST_SECRET;
    delete process.env.OPENAI_API_KEY;
    rmSync(dir, { recursive: true, force: true });
  });

  /** Runs the stand-in in the jail, hands it a line and reads back its findings. */
  const run = async (internet: boolean, reached: string[] = []) => {
    const tools = `http://${TOOLS_HOST}:${toolsPort}/secret/mcp`;
    jail = await agentJail(
      { command: '/bin/sh', args: [script, data, other, tools, String(sitePort)] },
      {
        dir: join(data, 'agent-jail'),
        hidden: [data],
        sandbox: { cwd, additionalDirectories: [], writable: [cwd], internet },
        read: [join(data, 'agent-tools')],
        write: [home],
        env: { CODEX_HOME: home },
        service: CODEX_HOSTS,
        onReach: (h) => reached.push(h),
        // Every public name answers from the local site, as a host on the internet would.
        dial: {
          lookup: async () => [{ address: '93.184.216.34' }],
          connect: (_address, p) => netConnect({ host: '127.0.0.1', port: p, allowHalfOpen: true }),
          ports: null,
        },
      },
    );
    const url = jail.tools(`http://127.0.0.1:${toolsPort}/secret/mcp`);
    expect(url).toBe(tools);
    const child = spawn(jail.command.command, jail.command.args, {
      cwd,
      env: { ...jail.env, TOOLS_HOST },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (d: Buffer) => (out += d.toString()));
    child.stdin.end('hello\n');
    await new Promise((r) => child.on('close', r));
    return { out };
  };

  it('passes its input and output through, and sees only its folders, its own login and no server secret', async () => {
    const { out } = await run(false);
    // Its output is the protocol's own stream: nothing of the sandbox's program comes before it.
    expect(out.startsWith('got:hello\n')).toBe(true);
    expect(out).toContain(`key:none:none:${home}`);
    expect(out).toContain('vault:hidden');
    expect(out).toContain('other:hidden');
    expect(out).toContain('home:written');
    expect(readFileSync(join(home, 'auth.json'), 'utf8')).toBe('signed\n');
    // macOS refuses the write. Linux hides the folder under an empty tmpfs that takes it and is
    // thrown away with the sandbox; either way nothing reaches the server's own folder.
    if (process.platform === 'darwin') expect(out).toContain('data:unwritable');
    expect(existsSync(join(data, 'planted'))).toBe(false);
  });

  it('reaches the app’s tools by their own name, on their port alone', async () => {
    const { out } = await run(false);
    expect(out).toContain('tools:tools-ok');
    expect(out).toContain('wrongport:\n');
  });

  it('with the internet off reaches its own service and nothing else', async () => {
    const reached: string[] = [];
    const { out } = await run(false, reached);
    expect(out).toContain('service:outside');
    expect(out).toContain('site:\n');
    expect(reached).toEqual([]);
  });

  it('with the internet on reaches public hosts, and tells which besides its own service', async () => {
    const reached: string[] = [];
    const { out } = await run(true, reached);
    expect(out).toContain('site:outside');
    expect(out).toContain('service:outside');
    expect(reached).toEqual(['ornek.test']);
  });

  it('runs Codex for a bot inside it, without its own sandbox, with the app’s tools through the way out', async () => {
    const fake = join(data, 'agent-tools', 'codex.js');
    writeFileSync(fake, CODEX);
    const opened: string[] = [];
    const engine = new AcpEngine({
      version: 'test',
      commands: { codex: { command: process.execPath, args: [fake] } },
      botEnv: async () => ({ CODEX_HOME: home }),
      jail: {
        agents: ['codex'],
        ready: () => true,
        open: (agent, command, sandbox, env, onReach) => {
          opened.push(agent);
          return agentJail(command, {
            dir: join(data, 'agent-jail'),
            hidden: [data],
            sandbox,
            read: [join(data, 'agent-tools')],
            write: env.CODEX_HOME ? [env.CODEX_HOME] : [],
            env,
            service: CODEX_HOSTS,
            onReach,
          });
        },
      },
    });
    const tool: AppTool = {
      name: 'note_take',
      description: 'Takes a note',
      input: {},
      readOnly: true,
      internal: true,
      handler: async () => 'ok',
    };
    const req: TurnRequest = {
      turnId: 't1',
      threadId: 'th1',
      botId: 'b1',
      model: 'codex',
      prompt: 'Hi',
      sessionId: null,
      systemPrompt: '',
      permissionMode: 'ask',
      sandbox: { cwd, additionalDirectories: [], writable: [cwd], internet: false, readOnly: false },
      tools: [tool],
      locale: 'en',
      onText: () => {},
      onSession: () => {},
      canUseTool: async () => ({ behavior: 'allow' }),
      signal: new AbortController().signal,
    } as unknown as TurnRequest;
    const out = await engine.run(req);
    expect(out).toMatchObject({ ok: true, text: 'tools:note_take' });
    expect(opened).toEqual(['codex']);
    const seen = readFileSync(join(home, 'seen.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { method?: string; params?: Record<string, unknown> });
    const start = seen.find((m) => m.method === 'thread/start')!.params!;
    expect(start).toMatchObject({ approvalPolicy: 'untrusted', sandbox: 'danger-full-access' });
    expect(JSON.stringify(start)).toContain(`http://${TOOLS_HOST}:`);
  });

  it('removes its files once closed', async () => {
    await run(false);
    jail!.close();
    expect(readdirSync(join(data, 'agent-jail'))).toEqual([]);
  });
});
