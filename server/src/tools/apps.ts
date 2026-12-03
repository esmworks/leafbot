import { createHash, randomBytes } from 'node:crypto';
import { realpathSync, statSync } from 'node:fs';
import { copyFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, extname, join, resolve, sep } from 'node:path';
import type { Bot, PageApp, Thread } from '@leafbot/shared';
import { z } from 'zod';
import type { AppTool } from '../engine/types';
import type { T } from '../i18n';
import { isPageFile } from '../page-kit';
import type { Services } from '../services';
import { findLinkedFile, workspacePaths } from '../workspace';
import { botFile, storedText } from './files';
import type { Define } from './index';

type ThreadRef = Pick<Thread, 'id' | 'kind' | 'botId'> & { userId?: string | null };

/** The largest page a bot may write over an app, as for one it shows. */
const MAX_PAGE = 2 * 1024 * 1024;

/** Where the bot's working copy of an app lies, in the conversation it works in. */
const EDITS = 'app-edits';

/** What the working copy's folder remembers of the app when it was opened. */
const OPENED = '.opened.json';

const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return null;
  }
};
const inside = (path: string, root: string) => path.startsWith(root + sep);
const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex');

/**
 * Apps are the person's own, whichever of their bots made them. These tools let any bot that
 * works for the person in their own conversation find one of them, read it with what the person
 * keeps in it, and write it back where it is, so the person's data stays with it. Writing changes
 * the page for everyone who saved it, and reading hands the maker's page to this bot, so both
 * need the person's right to change the bot that made it, and to change this one.
 */
export function appTools(opts: {
  def: Define;
  services: Services;
  dataDir: string;
  bot: Bot;
  thread: ThreadRef;
  person: string;
  t: T;
}): AppTool[] {
  const { def, services: s, dataDir, bot, thread, person, t } = opts;
  const workspaces = () => real(resolve(dataDir, 'workspaces'))!;

  /** Refused outside the person's own conversation: others read a room or a team conversation. */
  const ownConversation = () => thread.kind === 'user' && (thread.userId ?? null) === person;

  /** The app the bot names, by id or by its name as the person sees it. */
  async function findApp(want: string): Promise<PageApp | string> {
    const apps = await s.pageApps.list(person);
    const name = want.trim().toLocaleLowerCase('tr');
    const hits = apps.filter((a) => a.id === want.trim() || a.name.trim().toLocaleLowerCase('tr') === name);
    if (hits.length === 1) return hits[0]!;
    if (hits.length > 1) return t('tool.appAmbiguous', { app: want });
    return t('tool.appNotFound', { app: want });
  }

  /** May this conversation touch the app: whose bot made it, and the page file it opens. */
  async function reachApp(app: PageApp): Promise<{ maker: Bot; full: string } | string> {
    if (!ownConversation()) return t('tool.appsOwnOnly');
    const viewer = await s.access.viewerOf(person);
    if ((await s.access.level(viewer, bot.id)) !== 'edit') return t('tool.appsThisBotEdit');
    let maker: Bot;
    try {
      maker = await s.bots.get(app.botId);
    } catch {
      return t('tool.appGone', { name: app.name });
    }
    if ((await s.access.level(viewer, maker.id)) !== 'edit')
      return t('tool.appMakerEdit', { name: app.name, bot: maker.name });
    const root = workspaces();
    const found = findLinkedFile(root, app.path, maker);
    const full = found && real(found);
    const roots = [
      join(root, 'bots', maker.id),
      ...(maker.groupId ? [join(root, 'groups', maker.groupId, 'files')] : []),
    ]
      .map(real)
      .filter((r): r is string => !!r);
    if (!full || !roots.some((r) => inside(full, r)) || !isPageFile(full) || !statSync(full).isFile())
      return t('tool.appGone', { name: app.name });
    return { maker, full };
  }

  /** The folder of this conversation where the bot edits its copy of an app. */
  const workDir = (app: PageApp) =>
    join(workspacePaths(dataDir, bot.id, thread.id, bot.groupId).threadDir, EDITS, app.id);

  return [
    def(
      'apps_list',
      {},
      async () => {
        if (!ownConversation()) return t('tool.appsOwnOnly');
        const apps = await s.pageApps.list(person);
        if (!apps.length) return t('tool.appsNone');
        const names = new Map((await s.bots.list({ includeArchived: true })).map((b) => [b.id, b.name]));
        const lines = apps.map((a) =>
          t('tool.appsLine', {
            id: a.id,
            name: a.name,
            bot: names.get(a.botId) ?? '?',
            file: basename(a.path),
            mine: a.botId === bot.id ? t('tool.appsYours') : '',
          }),
        );
        return `${t('tool.appsListed')}\n${lines.join('\n')}`;
      },
      'read',
    ),
    def(
      'app_open',
      { app: z.string().min(1).max(200) },
      async ({ app: want }) => {
        const app = await findApp(want);
        if (typeof app === 'string') return app;
        const reach = await reachApp(app);
        if (typeof reach === 'string') return reach;
        const data = await readFile(reach.full);
        if (data.length > MAX_PAGE) return t('tool.pageTooLarge');
        const dir = workDir(app);
        await mkdir(dir, { recursive: true, mode: 0o700 });
        const copy = join(dir, basename(reach.full));
        await writeFile(copy, data, { mode: 0o600 });
        // What it was when the bot took it: written back only over the same page, not a newer one.
        await writeFile(join(dir, OPENED), JSON.stringify({ sha: digest(data) }), { mode: 0o600 });
        const kept = await s.pageApps.stored(person, app.botId, app.path);
        return t('tool.appCopyOpened', {
          name: app.name,
          bot: reach.maker.name,
          copy,
          keys: kept.length ? kept.map((k) => k.key).join(', ') : t('tool.appNoData'),
        });
      },
      'internal',
    ),
    def(
      'app_data',
      { app: z.string().min(1).max(200), key: z.string().max(200).optional() },
      async ({ app: want, key }) => {
        const app = await findApp(want);
        if (typeof app === 'string') return app;
        const reach = await reachApp(app);
        if (typeof reach === 'string') return reach;
        const values = await s.pageApps.stored(person, app.botId, app.path);
        if (!values.length) return t('tool.appNoDataYet', { name: app.name });
        return `${app.name}\n${storedText(values, key, t)}`;
      },
      'read',
    ),
    def(
      'app_update',
      { app: z.string().min(1).max(200), path: z.string().max(2000) },
      async ({ app: want, path }) => {
        const app = await findApp(want);
        if (typeof app === 'string') return app;
        const reach = await reachApp(app);
        if (typeof reach === 'string') return reach;
        const edited = botFile(dataDir, bot, thread.id, path, t);
        // The app keeps its file name, so its kind stays: a React page stays one.
        if (extname(edited.full).toLowerCase() !== extname(reach.full).toLowerCase())
          return t('tool.appUpdateKind', { ext: extname(reach.full) });
        if (edited.size > MAX_PAGE) return t('tool.pageTooLarge');
        const dir = workDir(app);
        let opened: string | null = null;
        try {
          opened = (JSON.parse(await readFile(join(dir, OPENED), 'utf8')) as { sha?: string }).sha ?? null;
        } catch {
          // Never opened here.
        }
        if (!opened) return t('tool.appUpdateOpenFirst', { name: app.name });
        const now = await readFile(reach.full);
        if (digest(now) !== opened) return t('tool.appUpdateChanged', { name: app.name });
        const next = await readFile(edited.full);
        // The page as it was, beside the working copy, to go back to.
        const before = join(
          dir,
          `before-${new Date().toISOString().replace(/[:.]/g, '-')}${extname(reach.full)}`,
        );
        await copyFile(reach.full, before);
        // Written beside the page, then put in its place in one step: an open app never reads half.
        const temp = `${reach.full}.${randomBytes(6).toString('hex')}.tmp`;
        try {
          await writeFile(temp, next, { mode: 0o644 });
          await rename(temp, reach.full);
        } catch (err) {
          await rm(temp, { force: true });
          throw err;
        }
        await writeFile(join(dir, OPENED), JSON.stringify({ sha: digest(next) }), { mode: 0o600 });
        return t('tool.appUpdated', { name: app.name, before });
      },
      'internal',
    ),
  ];
}
