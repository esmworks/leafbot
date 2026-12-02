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
import { agentJail, CODEX_HOSTS, TOOLS_HOST, type AgentJail } from '../src/engine/agent-jail';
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
    expect(out).toContain('got:hello');
    expect(out).toContain(`key:none:none:${home}`);
    expect(out).toContain('vault:hidden');
    expect(out).toContain('other:hidden');
    expect(out).toContain('home:written');
    expect(readFileSync(join(home, 'auth.json'), 'utf8')).toBe('signed\n');
    expect(out).toContain('data:unwritable');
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

  it('removes its files once closed', async () => {
    await run(false);
    jail!.close();
    expect(readdirSync(join(data, 'agent-jail'))).toEqual([]);
  });
});
