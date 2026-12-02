import { Bot as BotIcon, ChevronLeft, MessageSquare, Plug, Plus, Sparkles } from 'lucide-react';
import type { ReactNode } from 'react';
import { BotAvatar } from '@/components/BotAvatar';
import { Button } from '@/components/ui/button';
import { useT } from '@/i18n';
import { useBots } from '@/lib/queries';
import { type AppsTab, type BotPreset, useUi } from '@/lib/store';
import { cn } from '@/lib/utils';
import { ConnectionsView } from './Connections';
import { STARTERS, starterBot, starterKitParts, type StarterId } from './onboarding/profile';
import { PageAppView, SavedAppsPage } from './PageApps';
import { SkillsTab } from './SkillsTab';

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
          {/* The window's own buttons sit at its top start corner, which Discover has to itself. */}
          <div className="window-drag flex items-center gap-2 px-3 pt-3 pb-2 frameless:ps-[88px] sm:px-4 sm:frameless:ps-[88px] @3xl:pb-4">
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
          {tab === 'bots' && <StarterBots />}
          {tab === 'skills' && <Skills />}
        </div>
      </div>
    </section>
  );
}

/** A part's title and one line on what it is for, with what it adds beside them. */
function PartHeader({ title, sub, action }: { title: string; sub: string; action?: ReactNode }) {
  return (
    <div className="window-drag flex items-start gap-3 px-5 pt-4 pb-4 sm:px-8 @3xl:pt-6">
      <div className="min-w-0 flex-1">
        <h2 className="text-xl font-semibold">{title}</h2>
        <p className="mt-0.5 text-sm text-muted-foreground">{sub}</p>
      </div>
      {action}
    </div>
  );
}

/**
 * Bots ready to start from, each made from the form filled in with it, so the person sees and may
 * change it before it is made. One the person already has (by name) opens its chat instead.
 */
function StarterBots() {
  const t = useT();
  const { data: bots = [] } = useBots();
  const byName = new Map(bots.map((b) => [b.name.trim().toLocaleLowerCase(), b]));
  const create = (preset?: BotPreset) => useUi.getState().openBotPage({ mode: 'create', preset });
  return (
    <>
      <PartHeader
        title={t('discover.bots')}
        sub={t('discover.botsHint')}
        action={
          <Button variant="outline" className="h-10 shrink-0 rounded-full" onClick={() => create()}>
            <Plus /> {t('sidebar.newBot')}
          </Button>
        }
      />
      <div className="scroll-thin flex-1 overflow-y-auto px-5 pb-8 sm:px-8">
        <div className="grid grid-cols-1 gap-3 @xl:grid-cols-2 @5xl:grid-cols-3">
          {STARTERS.map((id) => {
            const s = starterBot(id, t);
            const have = byName.get(s.name.trim().toLocaleLowerCase());
            return (
              <div key={id} className="flex flex-col gap-3 rounded-2xl border bg-card/50 p-4">
                <div className="flex items-start justify-between gap-3">
                  <BotAvatar avatar={s.avatar} color={s.color} seed={id} size={40} />
                  {have ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      className="rounded-full"
                      onClick={() => useUi.getState().openChat(have.id)}
                    >
                      <MessageSquare /> {t('discover.openChat')}
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      variant="secondary"
                      className="rounded-full"
                      onClick={() =>
                        create({
                          name: s.name,
                          description: s.description,
                          instructions: s.instructions,
                          avatar: s.avatar,
                          color: s.color,
                          starter: id,
                        })
                      }
                    >
                      <Plus /> {t('discover.create')}
                    </Button>
                  )}
                </div>
                <div className="min-w-0">
                  <div className="truncate text-sm font-medium">{s.name}</div>
                  <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{s.description}</p>
                </div>
                <StarterKitLine id={id} />
                {have && (
                  <span className="flex items-center gap-1.5 text-xs text-emerald-600 dark:text-emerald-400">
                    <span className="size-1.5 rounded-full bg-current" />
                    {t('discover.botHave')}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </>
  );
}

/** What a starter brings: its skills and routines, then the apps it works best with. */
function StarterKitLine({ id }: { id: StarterId }) {
  const t = useT();
  const { parts, apps } = starterKitParts(id, t);
  if (!parts.length && !apps.length) return null;
  return (
    <div className="mt-auto space-y-1 text-xs text-muted-foreground">
      {parts.length > 0 && <p>{parts.join(' · ')}</p>}
      {apps.length > 0 && <p className="line-clamp-1">{t('discover.kitApps', { apps: apps.join(', ') })}</p>}
    </div>
  );
}

/** The skill library, as settings showed it before. */
function Skills() {
  const t = useT();
  return (
    <>
      <PartHeader title={t('discover.skills')} sub={t('skills.intro')} />
      <div className="scroll-thin flex-1 overflow-y-auto px-5 pb-8 sm:px-8">
        <div className="max-w-3xl">
          <SkillsTab intro={false} />
        </div>
      </div>
    </>
  );
}
