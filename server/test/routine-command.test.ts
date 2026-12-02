import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Message, Routine, RoutineRun, Thread } from '@leafbot/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { testServer, type TestServer } from './helpers';

/**
 * A stand-in for the sandbox's program: it notes the command text it was given and runs it with the
 * plain shell, so these tests check what the step hands to the sandbox without needing one.
 */
const STAND_IN = `
const { spawnSync } = require('node:child_process');
const { appendFileSync } = require('node:fs');
const { join } = require('node:path');
const args = process.argv.slice(2);
const command = args[args.indexOf('-c') + 1];
appendFileSync(join(__dirname, 'seen.txt'), command + '\\n----\\n');
const settings = args[args.indexOf('--settings') + 1];
appendFileSync(join(__dirname, 'settings.txt'), require('node:fs').readFileSync(settings, 'utf8') + '\\n----\\n');
const r = spawnSync('/bin/sh', ['-c', command], { stdio: 'inherit' });
process.exit(r.status ?? 1);
`;

describe('command steps of a routine', () => {
  let t: TestServer;
  let dir: string;
  beforeEach(async () => {
    t = await testServer();
    dir = mkdtempSync(join(tmpdir(), 'leafbot-cmd-'));
    writeFileSync(join(dir, 'cli.cjs'), STAND_IN);
  });
  afterEach(async () => {
    await t.dispose();
    rmSync(dir, { recursive: true, force: true });
  });

  const sandboxOn = () => {
    t.services.ctx.commandShell = { ready: () => true, cli: join(dir, 'cli.cjs') };
  };
  const seen = () => (existsSync(join(dir, 'seen.txt')) ? readFileSync(join(dir, 'seen.txt'), 'utf8') : '');
  const make = async (botId: string, steps: unknown[], extra: Record<string, unknown> = {}) => {
    const r = await t.api<Routine>('POST', '/api/routines', {
      botId,
      name: 'Komut',
      prompt: 'ilk iş',
      steps,
      schedule: { type: 'interval', minutes: 30 },
      inMain: false,
      ...extra,
    });
    expect(r.status).toBe(200);
    return r.body;
  };
  const runOnce = async (r: Routine) => {
    await t.api('POST', `/api/routines/${r.id}/run`);
    for (let i = 0; i < 6; i++) {
      await t.services.turns.idle();
      await t.services.routines.settled();
    }
    return (await t.api<RoutineRun[]>('GET', `/api/routines/${r.id}/runs`)).body[0]!;
  };
  const reports = async (botId: string): Promise<Message[]> => {
    const main = (await t.api<Thread>('GET', `/api/bots/${botId}/main-thread`)).body;
    return (await t.messages(main.id)).filter((m) => (m.props as { routineReport?: boolean }).routineReport);
  };

  it('hands what the command prints to the next step, with no AI', async () => {
    sandboxOn();
    const bot = await t.bot();
    const r = await make(bot.id, [
      { id: 'hesap', kind: 'command', command: 'echo $((6 * 7))' },
      { id: 'bildir', kind: 'notify', text: 'sonuç:', withBefore: true },
    ]);
    const run = await runOnce(r);
    expect(run.status).toBe('done');
    expect(run.steps?.map((s) => [s.kind, s.status])).toEqual([
      ['prompt', 'done'],
      ['command', 'done'],
      ['notify', 'done'],
    ]);
    expect(run.steps?.[1]?.output).toBe('42');
    expect((await reports(bot.id)).at(-1)!.text).toBe('sonuç:\n\n42');
    // Only the routine's own instruction asked the bot.
    expect(t.engine.requests).toHaveLength(1);
  });

  it('gives the text of the step before on its input', async () => {
    sandboxOn();
    const bot = await t.bot();
    const r = await make(bot.id, [
      { id: 'say', kind: 'command', command: 'wc -c | tr -d " "' },
      { id: 'bildir', kind: 'notify', text: '', withBefore: true },
    ]);
    const run = await runOnce(r);
    const before = run.steps?.[0]?.output ?? '';
    expect(before.length).toBeGreaterThan(0);
    expect(run.steps?.[1]?.output).toBe(String(Buffer.byteLength(before)));
  });

  it('goes on along its failure way with the last lines of what it complained about', async () => {
    sandboxOn();
    const bot = await t.bot();
    const r = await make(bot.id, [
      { id: 'k', kind: 'command', command: 'echo bozuk dosya >&2; exit 3', onError: 'haber' },
      { id: 'normal', kind: 'notify', text: 'sorun yok', withBefore: false },
      { id: 'haber', kind: 'notify', text: '', withBefore: true },
    ]);
    const run = await runOnce(r);
    expect(run.status).toBe('done');
    expect(run.steps?.map((s) => s.status)).toEqual(['done', 'error', 'skipped', 'done']);
    expect(run.steps?.[1]?.reason).toContain('3 koduyla');
    expect(run.steps?.[1]?.reason).toContain('bozuk dosya');
    const text = (await reports(bot.id)).at(-1)!.text;
    expect(text).toContain('bozuk dosya');
    expect(text).not.toContain('sorun yok');
  });

  it('stops a command that runs past its time', async () => {
    sandboxOn();
    const bot = await t.bot();
    const r = await make(bot.id, [{ id: 'uzun', kind: 'command', command: 'sleep 20', timeoutSeconds: 1 }]);
    const run = await runOnce(r);
    expect(run.status).toBe('error');
    expect(run.reason).toContain('1 saniyede');
  });

  it('puts run values in variables, never in the command text', async () => {
    sandboxOn();
    const bot = await t.bot();
    const hostile = `x'; echo ele-gecirildi #`;
    const r = await make(bot.id, [{ id: 'oku', kind: 'command', command: 'printf %s "{{sehir}}"' }], {
      inputs: { sehir: hostile },
    });
    const run = await runOnce(r);
    expect(run.status).toBe('done');
    // The value came through as one word of data, not as shell code.
    expect(run.steps?.[1]?.output).toBe(hostile);
    const text = seen();
    expect(text).toContain('LEAFBOT_INPUT_SEHIR');
    expect(text).not.toContain('ele-gecirildi');
  });

  it('may write in no folder of the bot when the routine only looks and reports', async () => {
    sandboxOn();
    const bot = await t.bot();
    const files = join(t.dataDir, 'workspaces', 'bots', bot.id, 'files');
    const r = await make(bot.id, [{ id: 'k', kind: 'command', command: 'echo bakti' }], { reportOnly: true });
    const run = await runOnce(r);
    expect(run.status).toBe('done');
    const said = JSON.parse(readFileSync(join(dir, 'settings.txt'), 'utf8').split('\n----\n')[0]!) as {
      filesystem: { allowRead: string[]; allowWrite: string[] };
    };
    expect(said.filesystem.allowRead).toContain(files);
    expect(said.filesystem.allowWrite).not.toContain(files);
  });

  it('takes an empty value as a value, not as one that is missing', async () => {
    sandboxOn();
    const bot = await t.bot();
    const r = await make(bot.id, [{ id: 'k', kind: 'command', command: 'printf "[%s]" "{{filtre}}"' }], {
      inputs: { filtre: '' },
    });
    const run = await runOnce(r);
    expect(run.status).toBe('done');
    expect(run.steps?.[1]?.output).toBe('[]');
  });

  it('does not run where the sandbox cannot start', async () => {
    const bot = await t.bot();
    const r = await make(bot.id, [{ id: 'k', kind: 'command', command: 'echo merhaba' }]);
    const run = await runOnce(r);
    expect(run.status).toBe('error');
    expect(run.reason).toContain('korumalı ortam');
    expect(seen()).toBe('');
  });

  it('is not part of a routine that reports to a Slack team', async () => {
    const bot = await t.bot();
    const step = { id: 'k', kind: 'command', command: 'echo merhaba' };
    const team = await t.api('POST', '/api/routines', {
      botId: bot.id,
      name: 'Takım',
      prompt: 'iş',
      steps: [step],
      schedule: { type: 'interval', minutes: 30 },
      slackChannel: 'C0GENEL01',
    });
    expect(team.status).toBe(400);
    expect(JSON.stringify(team.body)).toContain('Slack');
    const made = await make(bot.id, [step]);
    const moved = await t.api('PATCH', `/api/routines/${made.id}`, { slackChannel: 'C0GENEL01' });
    expect(moved.status).toBe(400);
  });
});
