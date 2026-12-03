import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import type { Bot, PageApp, Thread } from '@leafbot/shared';
import { z } from 'zod';
import type { AppTool } from '../engine/types';
import type { T } from '../i18n';
import type { Services } from '../services';
import { workspacePaths } from '../workspace';
import { botFile, storedText } from './files';
import type { Define } from './index';

type ThreadRef = Pick<Thread, 'id' | 'kind' | 'botId'> & { userId?: string | null };

/** The largest page a bot may write over an app, as for one it shows. */
const MAX_PAGE = 2 * 1024 * 1024;

/** Where the bot's working copy of an app lies, in the conversation it works in. */
const EDITS = 'app-edits';

/** What the working copy's folder remembers of the app when it was opened. */
const OPENED = '.opened.json';

const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex');

/**
 * Apps are the person's own, whichever of their bots made them: each is the person's copy of the
 * page, with its own data. These tools let any bot that works for the person in their own
 * conversation find one, read it with what it keeps, and write it back in place, so its data
 * stays. A change reaches only the person's own copy. The page goes into this bot's conversation
 * folder while it works, so the person must be able to change this bot.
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

  /** Refused outside the person's own conversation: others read a room or a team conversation. */
  const ownConversation = () => thread.kind === 'user' && (thread.userId ?? null) === person;

  /** The app the bot names, by id or by its name as the person sees it, on the Apps screen. */
  async function findApp(want: string): Promise<PageApp | string> {
    const apps = await s.pageApps.list(person);
    const name = want.trim().toLocaleLowerCase('tr');
    const hits = apps.filter((a) => a.id === want.trim() || a.name.trim().toLocaleLowerCase('tr') === name);
    if (hits.length === 1) return hits[0]!;
    if (hits.length > 1) return t('tool.appAmbiguous', { app: want });
    return t('tool.appNotFound', { app: want });
  }

  /** May this conversation touch the app, and the app's own page on disk. */
  async function reachApp(app: PageApp): Promise<string | { full: string }> {
    if (!ownConversation()) return t('tool.appsOwnOnly');
    const viewer = await s.access.viewerOf(person);
    if ((await s.access.level(viewer, bot.id)) !== 'edit') return t('tool.appsThisBotEdit');
    const full = await s.pageApps.page(person, app.id);
    if (!full) return t('tool.appGone', { name: app.name });
    return { full };
  }

  /** The folder of this conversation where the bot edits its copy of an app. */
  const workDir = (app: PageApp) =>
    join(workspacePaths(dataDir, bot.id, thread.id, bot.groupId).threadDir, EDITS, app.id);

  /** The name of the bot that made an app, or that it was deleted. */
  const makers = async () =>
    new Map((await s.bots.list({ includeArchived: true })).map((b) => [b.id, b.name]));
  const makerOf = (names: Map<string, string>, app: PageApp) =>
    (app.botId && names.get(app.botId)) || t('tool.appsMakerGone');

  return [
    def(
      'apps_list',
      {},
      async () => {
        if (!ownConversation()) return t('tool.appsOwnOnly');
        const apps = await s.pageApps.list(person);
        if (!apps.length) return t('tool.appsNone');
        const names = await makers();
        const lines = apps.map((a) =>
          t('tool.appsLine', {
            id: a.id,
            name: a.name,
            bot: makerOf(names, a),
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
        const kept = await s.pageApps.appStored(app.id);
        return t('tool.appCopyOpened', {
          name: app.name,
          bot: makerOf(await makers(), app),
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
        const values = await s.pageApps.appStored(app.id);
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
        if (digest(await readFile(reach.full)) !== opened)
          return t('tool.appUpdateChanged', { name: app.name });
        const next = await readFile(edited.full);
        // The page as it was, beside the working copy, to go back to.
        const before = join(
          dir,
          `before-${new Date().toISOString().replace(/[:.]/g, '-')}${extname(reach.full)}`,
        );
        await copyFile(reach.full, before);
        if (!(await s.pageApps.write(person, app.id, next))) return t('tool.appGone', { name: app.name });
        await writeFile(join(dir, OPENED), JSON.stringify({ sha: digest(next) }), { mode: 0o600 });
        return t('tool.appUpdated', { name: app.name, before });
      },
      'internal',
    ),
  ];
}
