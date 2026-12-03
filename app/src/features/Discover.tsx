import { Bot as BotIcon, ChevronLeft, Plug, Sparkles } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { useT } from '@/i18n';
import { type AppsTab, useUi } from '@/lib/store';
import { cn } from '@/lib/utils';
import { ConnectionsView } from './Connections';
import { PageAppView, SavedAppsPage } from './PageApps';
import { SkillLibraryPage, StarterBotsPage } from './StarterCatalog';

/*
 * The apps page and discover. The apps page holds what the person uses every day: the pages bots
 * made and the person saved. Discover holds what is set up once and looked after now and then,
 * all of it giving bots more to work with: connected services, starter bots, skills.
 */

type DiscoverTab = Exclude<AppsTab, 'apps'>;

const PARTS: { tab: DiscoverTab; icon: ReactNode }[] = [
  { tab: 'connections', icon: <Plug /> },
  { tab: 'bots', icon: <BotIcon /> },
  { tab: 'skills', icon: <Sparkles /> },
];

/** The apps page, discover, or a saved app, over the main area; what was there stays under it. */
export function AppsPage() {
  const apps = useUi((s) => s.apps);
  const openApps = useUi((s) => s.openApps);
  if (!apps) return null;
  const { botId, fromApps } = apps;
  // A page saved as an app fills the area; back is the apps page it was opened from, or the chat.
  if (apps.pageAppId)
    return (
      <PageAppView
        key={apps.pageAppId}
        id={apps.pageAppId}
        onBack={() => openApps(fromApps ? { botId, tab: 'apps' } : null)}
      />
    );
  if (apps.tab === 'apps')
    return (
      <SavedAppsPage
        onClose={() => openApps(null)}
        onOpen={(id) => openApps({ botId, pageAppId: id, fromApps: true })}
      />
    );
  return (
    <Discover
      tab={apps.tab ?? 'connections'}
      onBack={() => openApps(null)}
      onTab={(tab) => openApps({ botId, tab })}
    />
  );
}

function Discover({
  tab,
  onBack,
  onTab,
}: {
  tab: DiscoverTab;
  onBack(): void;
  onTab(tab: DiscoverTab): void;
}) {
  const t = useT();
  return (
    // Wide, the parts are a column on the start side; narrow, a row over the part shown.
    <section className="@container flex min-h-0 min-w-0 flex-1">
      <div className="flex min-h-0 w-full flex-col @3xl:flex-row">
        <nav className="shrink-0 @3xl:w-56 @3xl:border-e">
          {/* The window's own buttons sit at its top start corner, which Discover has to itself: the
              title goes under them, as in Settings. A browser has none to make room for. */}
          <div className="window-drag h-0 frameless:h-9" />
          <div className="window-drag flex items-center gap-2 px-3 pt-3 pb-2 sm:px-4 @3xl:pb-4">
            <Button
              variant="ghost"
              size="icon"
              className="shrink-0 rounded-full"
              onClick={onBack}
              aria-label={t('common.back')}
            >
              <ChevronLeft className="size-5 rtl:-scale-x-100" />
            </Button>
            <h1 className="truncate text-xl font-semibold">{t('discover.title')}</h1>
          </div>
          <div className="scroll-thin flex gap-1 overflow-x-auto px-4 pb-1 sm:px-6 @3xl:flex-col @3xl:px-3">
            {PARTS.map((p) => (
              <button
                key={p.tab}
                type="button"
                aria-current={tab === p.tab ? 'page' : undefined}
                onClick={() => onTab(p.tab)}
                className={cn(
                  'flex shrink-0 items-center gap-2.5 rounded-xl px-3 py-2 text-sm transition-colors hover:bg-accent [&_svg]:size-4 [&_svg]:text-muted-foreground',
                  tab === p.tab && 'bg-accent font-medium [&_svg]:text-foreground',
                )}
              >
                {p.icon}
                {t(`discover.${p.tab}`)}
              </button>
            ))}
          </div>
        </nav>
        <div key={tab} className="@container flex min-h-0 min-w-0 flex-1 flex-col">
          {tab === 'connections' && <ConnectionsView />}
          {tab === 'bots' && <StarterBotsPage />}
          {tab === 'skills' && <SkillLibraryPage />}
        </div>
      </div>
    </section>
  );
}
