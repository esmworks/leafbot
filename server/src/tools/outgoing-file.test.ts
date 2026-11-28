import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { translator } from '../i18n';
import { outgoingFile } from './files';

const dataDir = mkdtempSync(join(tmpdir(), 'outgoing-'));
afterAll(() => rmSync(dataDir, { recursive: true, force: true }));
const t = translator('en');

const project = join(dataDir, 'project');
const bot = { id: 'b1', groupId: 'g1', projectDir: null };
const thread = join(dataDir, 'workspaces', 'bots', 'b1', 'threads', 'th1');
const group = join(dataDir, 'workspaces', 'groups', 'g1', 'files');
for (const d of [thread, group, project]) mkdirSync(d, { recursive: true });
writeFileSync(join(thread, 'clip.mp4'), 'v');
writeFileSync(join(group, 'logo.png'), 'p');
writeFileSync(join(project, 'secret.txt'), 's');
writeFileSync(join(dataDir, 'outside.png'), 'o');
symlinkSync(join(dataDir, 'outside.png'), join(thread, 'link.png'));
// Another bot's folder.
mkdirSync(join(dataDir, 'workspaces', 'bots', 'b2', 'files'), { recursive: true });
writeFileSync(join(dataDir, 'workspaces', 'bots', 'b2', 'files', 'theirs.png'), 'x');

const get = (path: string, b: typeof bot | { id: string; groupId: string; projectDir: string } = bot) =>
  outgoingFile(dataDir, b, 'th1', path, t);

describe('outgoingFile', () => {
  it("finds a file in the conversation folder and in the group's", () => {
    expect(get('clip.mp4').size).toBe(1);
    expect(get(join(group, 'logo.png')).full).toMatch(/logo\.png$/);
  });

  it('refuses a path that leaves the bot folders', () => {
    expect(() => get('../../../../outside.png')).toThrow(/outside the working folders/);
    expect(() => get(join(dataDir, 'outside.png'))).toThrow(/outside the working folders/);
    expect(() => get('link.png')).toThrow(/outside the working folders/);
    expect(() => get(join(dataDir, 'workspaces', 'bots', 'b2', 'files', 'theirs.png'))).toThrow(
      /outside the working folders/,
    );
  });

  it('refuses a file in the project folder, which the bot may read but not send out', () => {
    expect(() => get(join(project, 'secret.txt'), { ...bot, projectDir: project })).toThrow(
      /outside the working folders/,
    );
  });
});
