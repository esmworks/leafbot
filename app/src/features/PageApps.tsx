import { appIconSrc, type PageApp } from '@leafbot/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AppWindow,
  Archive,
  ArchiveRestore,
  ChevronLeft,
  Download,
  ExternalLink,
  Loader2,
  MessageSquare,
  Monitor,
  MoreHorizontal,
  Pencil,
  Search,
  Trash2,
} from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { FindInView } from '@/components/FindInView';
import { ServerFrame } from '@/components/ServerFrame';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { useT } from '@/i18n';
import { api } from '@/lib/api';
import { desktop, type InstalledApp } from '@/lib/desktop';
import { useBots } from '@/lib/queries';
import { useUi } from '@/lib/store';
import { cn } from '@/lib/utils';
import { PageCallQuestion, useAppTheme, usePageBridge } from './PageBridge';
import { usePageFind } from './pageFind';

/*
 * Pages a bot made, saved as apps: they open on their own, from the apps page or, in the desktop
 * app, in a window of their own and from a launcher installed on the computer. Each is the
 * person's own copy of the page, with its own data, and stays when the bot that made it goes. An
 * app put in the archive leaves the grid until it is brought back or deleted for good.
 */

const APPS_KEY = ['page-apps'];
const ARCHIVE_KEY = ['page-apps', 'archived'];
const INSTALLS_KEY = ['app-installs'];

/** The saved apps installed on this computer, by id; null where launchers cannot be made. */
function useInstalls(): Map<string, InstalledApp> | null {
  const { data } = useQuery({
    queryKey: INSTALLS_KEY,
    queryFn: async () => (await desktop?.appInstalls?.()) ?? null,
    enabled: !!desktop?.appInstalls,
  });
  return data ? new Map(data.map((a) => [a.id, a])) : null;
}

/** What can be done with a saved app, each saying how it went. */
function useAppActions() {
  const t = useT();
  const qc = useQueryClient();
  const fail = (e: unknown) => toast.error((e as Error).message);
  const refreshInstalls = () => qc.invalidateQueries({ queryKey: INSTALLS_KEY });
  const refreshApps = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: APPS_KEY }),
      qc.invalidateQueries({ queryKey: ['page-app'] }),
      qc.invalidateQueries({ queryKey: ['page-app-of'] }),
    ]);
  const install = useMutation({
    mutationFn: (app: PageApp) => desktop!.installApp!(app.id, app.name),
    onSuccess: (done, app) => {
      if (done) toast.success(t('pageApp.installedToast', { name: app.name }));
      void refreshInstalls();
    },
    onError: fail,
  });
  const uninstall = useMutation({
    mutationFn: (app: PageApp) => desktop!.uninstallApp!(app.id),
    onSuccess: () => void refreshInstalls(),
    onError: fail,
  });
  const onDesktop = useMutation({
    mutationFn: ({ app, on }: { app: PageApp; on: boolean }) => desktop!.appOnDesktop!(app.id, app.name, on),
    onSuccess: () => void refreshInstalls(),
    onError: fail,
  });
  const rename = useMutation({
    mutationFn: async ({ app, name, installed }: { app: PageApp; name: string; installed: boolean }) => {
      const renamed = await api.renamePageApp(app.id, name);
      // Its launchers take the new name too.
      if (installed) await desktop?.installApp?.(app.id, renamed.name);
      return renamed;
    },
    onSuccess: () => void Promise.all([refreshApps(), refreshInstalls()]),
    onError: fail,
  });
  /** Leaves the app's own view when it was open there, for the grid. */
  const leave = (app: PageApp) => {
    const open = useUi.getState().apps;
    if (open?.pageAppId === app.id) useUi.getState().openApps({ botId: open.botId, tab: 'apps' });
  };
  const restore = useMutation({
    mutationFn: (app: PageApp) => api.restorePageApp(app.id),
    onSuccess: (_r, app) => {
      void refreshApps();
      toast.success(t('pageApp.restoredToast', { name: app.name }));
    },
    onError: fail,
  });
  // The launchers go with it, as they would with the app; bringing it back does not make them again.
  const archive = useMutation({
    mutationFn: async ({ app, installed }: { app: PageApp; installed: boolean }) => {
      if (installed) await desktop?.uninstallApp?.(app.id);
      await api.archivePageApp(app.id);
    },
    onSuccess: (_r, { app }) => {
      leave(app);
      void Promise.all([refreshApps(), refreshInstalls()]);
      toast(t('pageApp.archivedToast', { name: app.name }), {
        action: { label: t('pageApp.undo'), onClick: () => restore.mutate(app) },
      });
    },
    onError: fail,
  });
  const destroy = useMutation({
    mutationFn: async ({ app, installed }: { app: PageApp; installed: boolean }) => {
      if (installed) await desktop?.uninstallApp?.(app.id);
      await api.deletePageApp(app.id);
    },
    onSuccess: (_r, { app }) => {
      leave(app);
      void Promise.all([refreshApps(), refreshInstalls()]);
      toast.success(t('pageApp.deletedToast', { name: app.name }));
    },
    onError: fail,
  });
  return { install, uninstall, onDesktop, rename, archive, restore, destroy };
}

/** Opens the conversation the page was shown in, or says it is gone. */
function goToChat(app: PageApp, t: ReturnType<typeof useT>) {
  if (!app.threadId) {
    if (app.botId) useUi.getState().openChat(app.botId);
    return;
  }
  api
    .thread(app.threadId)
    .then((th) => {
      useUi.getState().openChat(th.botId);
      useUi.getState().selectThread(th.id);
    })
    .catch(() => toast.error(t('pageApp.chatGone')));
}

/**
 * The app's menu: open it elsewhere, put it on this computer, rename, find its chat, archive or
 * delete it; in the archive, bring it back or delete it.
 */
function AppMenu({
  app,
  installs,
  standalone,
  onRename,
  onDelete,
  className,
}: {
  app: PageApp;
  installs: Map<string, InstalledApp> | null;
  /** In the app's own window, which has no chat to go to and is the window already. */
  standalone?: boolean;
  onRename(): void;
  /** Asks before the app is deleted for good. */
  onDelete(): void;
  className?: string;
}) {
  const t = useT();
  const { install, uninstall, onDesktop, archive, restore } = useAppActions();
  const installed = installs?.get(app.id);
  if (app.archivedAt)
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className={cn('shrink-0 rounded-full', className)}
            aria-label={t('pageApp.more')}
            title={t('pageApp.more')}
          >
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-56">
          <DropdownMenuItem onSelect={() => restore.mutate(app)}>
            <ArchiveRestore /> {t('pageApp.restore')}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={onDelete}>
            <Trash2 /> {t('pageApp.delete')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    );
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className={cn('shrink-0 rounded-full', className)}
          aria-label={t('pageApp.more')}
          title={t('pageApp.more')}
        >
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-56">
        {!standalone && desktop?.openApp && (
          <DropdownMenuItem onSelect={() => void desktop?.openApp?.(app.id)}>
            <ExternalLink /> {t('pageApp.openWindow')}
          </DropdownMenuItem>
        )}
        {installs &&
          (installed ? (
            <>
              <DropdownMenuItem onSelect={() => onDesktop.mutate({ app, on: !installed.desktop })}>
                <Monitor /> {t(installed.desktop ? 'pageApp.removeDesktop' : 'pageApp.addDesktop')}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => uninstall.mutate(app)}>
                <Download className="rotate-180" /> {t('pageApp.uninstall')}
              </DropdownMenuItem>
            </>
          ) : (
            <>
              <DropdownMenuItem onSelect={() => install.mutate(app)}>
                <Download /> {t('pageApp.install')}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => onDesktop.mutate({ app, on: true })}>
                <Monitor /> {t('pageApp.addDesktop')}
              </DropdownMenuItem>
            </>
          ))}
        {(installs || (!standalone && desktop?.openApp)) && <DropdownMenuSeparator />}
        <DropdownMenuItem onSelect={onRename}>
          <Pencil /> {t('pageApp.rename')}
        </DropdownMenuItem>
        {!standalone && (app.threadId || app.botId) && (
          <DropdownMenuItem onSelect={() => goToChat(app, t)}>
            <MessageSquare /> {t('pageApp.goToChat')}
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => archive.mutate({ app, installed: !!installed })}>
          <Archive /> {t('pageApp.archive')}
        </DropdownMenuItem>
        <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={onDelete}>
          <Trash2 /> {t('pageApp.delete')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Asks before an app is deleted for good, saying what goes with it. */
function DeleteDialog({
  app,
  installed,
  onClose,
}: {
  app: PageApp | null;
  installed: boolean;
  onClose(): void;
}) {
  const t = useT();
  const { destroy } = useAppActions();
  // The app asked about, kept while the dialog closes so its title does not empty as it fades.
  const [last, setLast] = useState(app);
  if (app && app !== last) setLast(app);
  return (
    <Dialog open={!!app} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="rounded-2xl sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{last ? t('pageApp.deleteTitle', { name: last.name }) : ''}</DialogTitle>
          <DialogDescription>{t('pageApp.deleteBody')}</DialogDescription>
        </DialogHeader>
        <DialogFooter className="mt-2">
          <Button type="button" variant="ghost" className="rounded-xl" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            type="button"
            variant="destructive"
            className="rounded-xl"
            disabled={destroy.isPending}
            onClick={() => {
              if (app) destroy.mutate({ app, installed }, { onSettled: onClose });
            }}
          >
            {t('pageApp.delete')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RenameDialog({
  app,
  installed,
  onClose,
}: {
  app: PageApp | null;
  installed: boolean;
  onClose(): void;
}) {
  const t = useT();
  return (
    <Dialog open={!!app} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="rounded-2xl sm:max-w-sm" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>{t('pageApp.renameTitle')}</DialogTitle>
        </DialogHeader>
        {app && <RenameForm key={app.id} app={app} installed={installed} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  );
}

function RenameForm({ app, installed, onClose }: { app: PageApp; installed: boolean; onClose(): void }) {
  const t = useT();
  const { rename } = useAppActions();
  const [name, setName] = useState(app.name);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const next = name.trim();
        if (!next) return;
        if (next !== app.name) rename.mutate({ app, name: next, installed });
        onClose();
      }}
    >
      <Input
        autoFocus
        aria-label={t('pageApp.name')}
        value={name}
        maxLength={120}
        onChange={(e) => setName(e.target.value)}
        className="rounded-xl"
      />
      <DialogFooter className="mt-4">
        <Button type="button" variant="ghost" className="rounded-xl" onClick={onClose}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" className="rounded-xl" disabled={!name.trim()}>
          {t('common.save')}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** The page card's button: saves the page as an app, then opens it. */
export function SaveAsApp({
  botId,
  path,
  name,
  icon,
  threadId,
}: {
  botId: string;
  path: string;
  name: string;
  icon?: string;
  threadId?: string;
}) {
  const t = useT();
  const qc = useQueryClient();
  const key = ['page-app-of', botId, path];
  const { data } = useQuery({ queryKey: key, queryFn: () => api.pageAppOf(botId, path) });
  const saved = data?.app ?? null;
  const save = useMutation({
    mutationFn: () =>
      api.savePageApp(botId, { path, name, ...(icon && { icon }), ...(threadId && { threadId }) }),
    onSuccess: (app) => {
      qc.setQueryData(key, { app });
      void qc.invalidateQueries({ queryKey: APPS_KEY });
      toast.success(t('pageApp.savedToast', { name: app.name }));
    },
    onError: (e) => toast.error((e as Error).message),
  });
  return (
    <button
      type="button"
      className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground disabled:opacity-60"
      title={saved ? undefined : t('pageApp.saveHint')}
      disabled={save.isPending}
      onClick={() => (saved ? useUi.getState().openApps({ botId, pageAppId: saved.id }) : save.mutate())}
    >
      <AppWindow className="size-3.5" /> {t(saved ? 'pageApp.saved' : 'pageApp.save')}
    </button>
  );
}

/**
 * The app's icon: the one its bot drew, shown as an image (where its markup runs nothing), or else
 * a square with the app's first letter in its bot's colour.
 */
function AppMark({
  name,
  icon,
  color,
  className,
}: {
  name: string;
  icon?: string | null;
  color?: string;
  className?: string;
}) {
  if (icon)
    return (
      <img
        src={appIconSrc(icon)}
        alt=""
        draggable={false}
        className={cn('shrink-0 object-contain', className)}
      />
    );
  const letter = [...name.trim()][0]?.toLocaleUpperCase() ?? '?';
  const base = color ?? 'var(--brand)';
  return (
    <span
      aria-hidden
      className={cn(
        'flex shrink-0 items-center justify-center rounded-2xl text-lg font-semibold text-white shadow-sm ring-1 ring-black/5 ring-inset',
        className,
      )}
      // Lighter at the top left, as a lit tile, in the bot's own colour.
      style={{ background: `linear-gradient(145deg, color-mix(in oklab, ${base} 62%, white), ${base} 70%)` }}
    >
      {letter}
    </span>
  );
}

type AppsFilter =
  { kind: 'all' } | { kind: 'installed' } | { kind: 'archive' } | { kind: 'bot'; botId: string };

/** The apps page: the pages the person saved as apps, as a grid of icons to open, by bot or all. */
export function SavedAppsPage({
  onClose,
  onOpen,
}: {
  /** Leaves the page for what was under it. */
  onClose(): void;
  onOpen(id: string): void;
}) {
  const t = useT();
  const { data: active = [], isPending } = useQuery({ queryKey: APPS_KEY, queryFn: api.pageApps });
  const { data: archived = [] } = useQuery({ queryKey: ARCHIVE_KEY, queryFn: api.archivedPageApps });
  const { data: bots = [] } = useBots();
  const installs = useInstalls();
  const [renaming, setRenaming] = useState<PageApp | null>(null);
  const [deleting, setDeleting] = useState<PageApp | null>(null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<AppsFilter>({ kind: 'all' });
  const inArchive = filter.kind === 'archive';
  const apps = inArchive ? archived : active;
  // Only the bots that made one of the apps, in the order the person keeps their bots.
  const makers = bots.filter((b) => active.some((a) => a.botId === b.id));
  const anyInstalled = !!installs && active.some((a) => installs.has(a.id));
  const shown = apps
    .filter((a) =>
      filter.kind === 'bot'
        ? a.botId === filter.botId
        : filter.kind === 'installed'
          ? !!installs?.has(a.id)
          : true,
    )
    .filter((a) => !query.trim() || a.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
    .sort((a, b) => a.name.localeCompare(b.name));
  const chips: { key: string; label: string; on: boolean; pick(): void; color?: string }[] = [
    {
      key: 'all',
      label: t('apps.filter.all'),
      on: filter.kind === 'all',
      pick: () => setFilter({ kind: 'all' }),
    },
    ...(anyInstalled
      ? [
          {
            key: 'installed',
            label: t('pageApp.installed'),
            on: filter.kind === 'installed',
            pick: () => setFilter({ kind: 'installed' }),
          },
        ]
      : []),
    ...(makers.length > 1
      ? makers.map((b) => ({
          key: b.id,
          label: b.name,
          color: b.color,
          on: filter.kind === 'bot' && filter.botId === b.id,
          pick: () => setFilter({ kind: 'bot', botId: b.id }),
        }))
      : []),
    // The archive, once there is something in it.
    ...(archived.length || inArchive
      ? [
          {
            key: 'archive',
            label: `${t('apps.filter.archive')} (${archived.length})`,
            on: inArchive,
            pick: () => setFilter({ kind: 'archive' }),
          },
        ]
      : []),
  ];
  return (
    <section className="@container flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="window-drag flex flex-wrap items-center gap-2 px-3 pt-3 pb-1 sm:px-6">
        <Button
          variant="ghost"
          size="icon"
          className="shrink-0 rounded-full"
          onClick={onClose}
          aria-label={t('common.back')}
        >
          <ChevronLeft className="size-5 rtl:-scale-x-100" />
        </Button>
        <h1 className="min-w-0 flex-1 truncate text-xl font-semibold">{t('apps.open')}</h1>
        {active.length + archived.length > 0 && (
          <div className="relative w-full @lg:w-64">
            <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('apps.search')}
              aria-label={t('apps.search')}
              className="h-9 ps-9"
            />
          </div>
        )}
      </div>
      <p className="px-5 pb-3 text-sm text-muted-foreground sm:px-8 sm:ps-[4.25rem]">
        {t('pageApp.sectionHint')}
      </p>
      {chips.length > 1 && (
        <div className="scroll-thin flex shrink-0 gap-2 overflow-x-auto border-b px-5 pb-3 sm:px-8">
          {chips.map((c) => (
            <button
              key={c.key}
              type="button"
              onClick={c.pick}
              aria-pressed={c.on}
              className={cn(
                'flex shrink-0 items-center gap-2 rounded-sm border px-3.5 py-1.5 text-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
                c.on
                  ? 'border-transparent bg-foreground text-background'
                  : 'bg-card/50 text-muted-foreground hover:bg-accent hover:text-foreground',
              )}
            >
              {c.color && <span className="size-2 rounded-full" style={{ background: c.color }} />}
              {c.label}
            </button>
          ))}
        </div>
      )}
      <div className="scroll-thin relative flex-1 overflow-y-auto px-3 pt-5 pb-8 sm:px-6">
        {isPending ? (
          <div className="flex justify-center py-16">
            <Loader2 className="size-5 animate-spin text-muted-foreground" />
          </div>
        ) : inArchive && apps.length === 0 ? (
          <p className="mx-auto max-w-md py-16 text-center text-sm text-muted-foreground">
            {t('pageApp.archiveEmpty')}
          </p>
        ) : apps.length === 0 ? (
          <div className="mx-auto mt-10 flex max-w-md flex-col items-center gap-3 rounded-2xl border border-dashed p-8 text-center">
            <AppWindow className="size-8 text-muted-foreground" />
            <h2 className="text-base font-semibold">{t('pageApp.emptyTitle')}</h2>
            <p className="text-sm text-muted-foreground">{t('pageApp.empty')}</p>
          </div>
        ) : shown.length === 0 ? (
          <p className="py-16 text-center text-sm text-muted-foreground">{t('pageApp.noMatch')}</p>
        ) : (
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(6.5rem,1fr))] gap-x-1 gap-y-5 @xl:grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))] @xl:gap-x-2">
            {shown.map((app) => {
              const bot = bots.find((b) => b.id === app.botId);
              const installed = !!installs?.has(app.id);
              const note = [
                bot ? t('pageApp.by', { bot: bot.name }) : '',
                installed ? t('pageApp.installed') : '',
              ]
                .filter(Boolean)
                .join(' · ');
              return (
                <li key={app.id} className="group relative">
                  <button
                    type="button"
                    className="flex w-full flex-col items-center gap-2.5 rounded-2xl px-1 py-3 text-center outline-none transition-colors hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={() => onOpen(app.id)}
                    title={note ? `${app.name}\n${note}` : app.name}
                  >
                    <span className="relative">
                      <AppMark
                        name={app.name}
                        icon={app.icon}
                        color={bot?.color}
                        className="size-20 rounded-[1.4rem] text-3xl transition-transform group-hover:scale-[1.04]"
                      />
                      {installed && (
                        <span className="absolute -end-0.5 -bottom-0.5 size-3.5 rounded-full border-2 border-background bg-emerald-500" />
                      )}
                    </span>
                    <span className="line-clamp-2 w-full text-sm leading-tight break-words">{app.name}</span>
                    {note && <span className="sr-only">{note}</span>}
                  </button>
                  <AppMenu
                    app={app}
                    installs={installs}
                    onRename={() => setRenaming(app)}
                    onDelete={() => setDeleting(app)}
                    className="absolute end-1 top-1 size-7 bg-background/80 opacity-0 shadow-sm backdrop-blur group-focus-within:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100 [@media(pointer:coarse)]:opacity-100"
                  />
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <RenameDialog
        app={renaming}
        installed={!!(renaming && installs?.has(renaming.id))}
        onClose={() => setRenaming(null)}
      />
      <DeleteDialog
        app={deleting}
        installed={!!(deleting && installs?.has(deleting.id))}
        onClose={() => setDeleting(null)}
      />
    </section>
  );
}

/**
 * A saved app filling the main area, or its own window (`standalone`). Its page runs as in the
 * conversation: sandboxed, with an opaque origin, loading only the usual libraries.
 */
export function PageAppView({
  id,
  onBack,
  standalone,
}: {
  id: string;
  onBack?(): void;
  standalone?: boolean;
}) {
  const t = useT();
  const installs = useInstalls();
  const { data: bots = [] } = useBots();
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const {
    data: app,
    isPending,
    isError,
  } = useQuery({
    queryKey: ['page-app', id],
    queryFn: () => api.pageApp(id),
    retry: false,
  });
  const bot = app && bots.find((b) => b.id === app.botId);
  useEffect(() => {
    if (standalone && app) document.title = app.name;
  }, [standalone, app]);
  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="window-drag flex items-center gap-2 px-3 py-2.5 sm:px-4">
        {onBack && (
          <Button
            variant="ghost"
            size="icon"
            className="shrink-0 rounded-full"
            onClick={onBack}
            aria-label={t('common.back')}
          >
            <ChevronLeft className="size-5 rtl:-scale-x-100" />
          </Button>
        )}
        {app && (
          <AppMark
            name={app.name}
            icon={app.icon}
            color={bot?.color}
            className="size-7 rounded-[0.5rem] text-sm"
          />
        )}
        <h1 className="min-w-0 flex-1 truncate text-base font-semibold">{app?.name ?? ''}</h1>
        {app && (
          <AppMenu
            app={app}
            installs={installs}
            standalone={standalone}
            onRename={() => setRenaming(true)}
            onDelete={() => setDeleting(true)}
          />
        )}
      </div>
      {isPending ? (
        <div className="flex flex-1 items-center justify-center">
          <Loader2 className="size-5 animate-spin text-muted-foreground" />
        </div>
      ) : isError || !app ? (
        <Notice text={t('pageApp.missing')} />
      ) : !app.available ? (
        <Notice text={t('pageApp.gone')} />
      ) : (
        <AppFrame id={app.id} name={app.name} elsewhere={<Notice text={t('bots.savedAppElsewhere')} />} />
      )}
      <RenameDialog
        app={renaming ? (app ?? null) : null}
        installed={!!(app && installs?.has(app.id))}
        onClose={() => setRenaming(false)}
      />
      <DeleteDialog
        app={deleting ? (app ?? null) : null}
        installed={!!(app && installs?.has(app.id))}
        onClose={() => setDeleting(false)}
      />
    </section>
  );
}

/** The app's page filling the view, answering its `window.leafbot` calls. */
function AppFrame({ id, name, elsewhere }: { id: string; name: string; elsewhere: ReactNode }) {
  const theme = useAppTheme();
  const onRequest = usePageBridge({ kind: 'app', id }, name);
  const find = usePageFind();
  return (
    <div data-find-scope onKeyDown={find.onKeyDown} className="relative flex min-h-0 w-full flex-1 flex-col">
      <ServerFrame
        key={`${id}:${theme}`}
        title={name}
        path={api.pageAppUrl(id, theme)}
        elsewhere={elsewhere}
        onRequest={onRequest}
        onNotify={find.onNotify}
        postRef={find.postRef}
        fill
        className="min-h-0 w-full flex-1 border-0 border-t bg-background"
      />
      {find.open && (
        <FindInView
          finder={find.finder}
          onClose={() => find.setOpen(false)}
          className="absolute top-3 end-3"
        />
      )}
    </div>
  );
}

function Notice({ text }: { text: string }) {
  return (
    <div className="flex flex-1 items-center justify-center px-6">
      <p className="max-w-sm text-center text-sm text-muted-foreground">{text}</p>
    </div>
  );
}

/** The desktop app's window for one saved app (`?app=<id>`): the app alone, without the chat. */
export function PageAppWindow({ id }: { id: string }) {
  return (
    <div className="flex h-full bg-background">
      <PageAppView id={id} standalone />
      <PageCallQuestion />
    </div>
  );
}
