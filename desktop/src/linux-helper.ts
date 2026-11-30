/**
 * The helper of a Linux computer for bots: a Node program that speaks the line-by-line protocol of
 * the macOS and Windows helpers on its input and output, and turns each request into calls of the
 * cua-driver (see `linux-computer.ts`). The app runs it with its own Node (Electron with
 * ELECTRON_RUN_AS_NODE); the driver sits next to it in the app's resources, or is named by
 * LEAFBOT_CUA_DRIVER.
 */
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { cuaClient, spawnCua } from './cua-client';
import { createLinuxComputer, type LinuxRequest } from './linux-computer';

const driver =
  process.env.LEAFBOT_CUA_DRIVER || join(dirname(process.argv[1] ?? ''), 'cua-driver', 'cua-driver');

/** The processes this one runs under, up to the first ones: Leaf Bot's own windows are theirs. */
function ancestors(): number[] {
  const found: number[] = [];
  let pid = process.ppid;
  for (let i = 0; i < 12 && pid > 1 && !found.includes(pid); i++) {
    found.push(pid);
    try {
      // The fourth field of /proc/<pid>/stat is the parent, after the name in parentheses.
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      pid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
    } catch {
      break;
    }
  }
  return found;
}

/** The driver reports usage to its makers unless told not to: this computer's use stays private. */
let quiet: Promise<void> | null = null;
const telemetryOff = () =>
  (quiet ??= new Promise<void>((resolve) => {
    execFile(driver, ['telemetry', 'disable'], { timeout: 10_000 }, () => resolve());
  }));

const client = cuaClient({
  start: () => spawnCua(driver),
});
const computer = createLinuxComputer({
  cua: {
    async call(tool, args) {
      await telemetryOff();
      return client.call(tool, args);
    },
  },
  session: process.env.XDG_SESSION_TYPE || (process.env.WAYLAND_DISPLAY ? 'wayland' : undefined),
  ancestors: ancestors(),
});

const lines = createInterface({ input: process.stdin });
// One request at a time, in order: the server sends them that way, and one mouse has one place.
let chain: Promise<void> = Promise.resolve();
lines.on('line', (line) => {
  chain = chain.then(async () => {
    let id: unknown = null;
    let answer: Record<string, unknown>;
    try {
      const req = JSON.parse(line) as Record<string, unknown>;
      id = req.id;
      // The app has checked the request against `MacRequest` before it gets here.
      answer = await computer.handle(req as unknown as LinuxRequest);
    } catch {
      answer = { ok: false, error: 'failed' };
    }
    process.stdout.write(`${JSON.stringify({ ...answer, id })}\n`);
  });
});
lines.on('close', () => {
  client.close();
  process.exit(0);
});
