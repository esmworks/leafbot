import type { Bot, BotSummary } from '@leafbot/shared';
import {
  Compass,
  LayoutGrid,
  Sun,
  ListTodo,
  ChartColumnBig,
  Plus,
  Search,
  Settings2,
  Pause,
  ShieldCheck,
  X,
  BellMinus,
  BellOff,
  CircleDot,
  Check,
  ChevronsUpDown,
  UserRound,
  Server,
  Folder,
} from 'lucide-react';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { pageMark } from '@/lib/launchMarks';
import { AppMascot } from '@/components/AppMascot';
import { BotAvatar } from '@/components/BotAvatar';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { BotDragProvider, useBotDrag, useDragItem, useSectionOver } from '@/features/botDrag';
import { RoomRail, RoomsSection } from '@/features/Rooms';
import { BotMenu, GroupMenu, SidebarMenu } from '@/features/SidebarMenus';
import { isRtl } from '@leafbot/shared';
import { useLocale, useT, type MessageKey } from '@/i18n';
import { botState, useBotActivity } from '@/lib/botActivity';
import { PINNED, type SectionKey } from '@/lib/botLayout';
import type { Connection } from '@/lib/connection';
import { useFormat } from '@/lib/format';
import { isSpace, placeSections, SHARED, type PlaceSection } from '@/lib/places';
import {
  useBots,
  useGroups,
  useMyPerson,
  useRooms,
  useSession,
  useSettings,
  useSummaries,
} from '@/lib/queries';
import { PersonAvatar } from '@/components/PersonAvatar';
import { useLayout } from '@/lib/layout';
import { isHushed, isMuted, useNotify } from '@/lib/notify';
import { botShortcut, botStep, sidebarOrder } from '@/lib/botOrder';
import { SIDEBAR, useUi } from '@/lib/store';
import { useDensity } from '@/lib/density';
import { isUnread, useSeen } from '@/lib/unread';
import { usePaused } from '@/lib/paused';
import { cn } from '@/lib/utils';
import { useServerSwitch, type ServerRole } from '@/lib/serverSwitch';

export function Sidebar() {
  const { data: bots = [] } = useBots();
  const [query, setQuery] = useState('');
  const [onlyUnread, setOnlyUnread] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const { phone, sidebar: width } = useLayout();
  const chosen = useUi((s) => s.sidebarWidth);
  const rail = width <= SIDEBAR.rail && !phone;
  // Moving is off while a search or the unread filter hides part of the list.
  return (
    <BotDragProvider enabled={rail || (!query && !onlyUnread)} scroller={scroller}>
      <SidebarPanel
        bots={bots}
        query={rail ? '' : query}
        setQuery={setQuery}
        onlyUnread={!rail && onlyUnread}
        setOnlyUnread={setOnlyUnread}
        scroller={scroller}
        width={width}
        rail={rail}
        // Folded for want of room, dragging could not widen it; it opens again as the window grows.
        resizable={!phone && (chosen <= SIDEBAR.rail || width > SIDEBAR.rail)}
        phone={phone}
      />
    </BotDragProvider>
  );
}

function SidebarPanel({
  bots,
  query,
  setQuery,
  onlyUnread,
  setOnlyUnread,
  scroller,
  width,
  rail,
  resizable,
  phone,
}: {
  bots: Bot[];
  query: string;
  setQuery(q: string): void;
  /** Only bots with replies not seen yet, or waiting on the person, so a long list can be caught up on. */
  onlyUnread: boolean;
  setOnlyUnread(on: boolean): void;
  scroller: React.RefObject<HTMLDivElement | null>;
  /** The width it takes, after giving way to the chat in a narrow window. */
  width: number;
  rail: boolean;
  resizable: boolean;
  /** On a phone the list fills the screen and keeps no width of its own. */
  phone: boolean;
}) {
  const t = useT();
  const intl = useLocale((s) => s.intl);
  const { data: groups = [] } = useGroups();
  const { data: summaries = [] } = useSummaries();
  const { data: settings } = useSettings();
  const me = useSession().data?.user?.id;
  const [searching, setSearching] = useState(false);
  const openBotPage = useUi((s) => s.openBotPage);
  const openApps = useUi((s) => s.openApps);
  const boardOpen = useUi((s) => s.boardOpen);
  // The apps page or a saved app opened from it; discover is not the apps page.
  const appsOpen = useUi((s) => s.apps?.tab === 'apps' || (!!s.apps?.pageAppId && !!s.apps.fromApps));
  const discoverOpen = useUi((s) => !!s.apps && s.apps.tab !== 'apps' && !s.apps.pageAppId);
  const connection = useUi((s) => s.connection);
  // While a bot is dragged, empty sections show up so it can be dropped into them.
  const dragging = !!useBotDrag().drag;

  const byBot = useMemo(() => new Map(summaries.map((s) => [s.botId, s])), [summaries]);
  const seen = useSeen((s) => s.seen);
  const unseen = (b: Bot) => {
    const summary = byBot.get(b.id);
    return !!summary && (summary.waiting || isUnread(summary, seen));
  };
  const visible = bots.filter(
    (b) =>
      (!query || b.name.toLocaleLowerCase(intl).includes(query.toLocaleLowerCase(intl))) &&
      (!onlyUnread || unseen(b)),
  );
  // Bots waiting on the person come first, in their own section, until they are answered.
  const needsYou = visible.filter((b) => byBot.get(b.id)?.waiting);
  const waitingIds = new Set(needsYou.map((b) => b.id));
  const pinned = visible.filter((b) => b.pinned && !waitingIds.has(b.id));
  const hasFolders = groups.some((g) => !isSpace(g));
  const sections = placeSections(
    visible.filter((b) => !b.pinned && !waitingIds.has(b.id)),
    groups,
    me,
  ).filter((s) => {
    if (s.bots.length) return true;
    // Nothing is dropped among the bots shared with the person.
    if (s.kind === 'shared') return false;
    // Private heads its folders, so it stays while they are there.
    if (s.kind === 'private') return dragging || (hasFolders && !query && !onlyUnread);
    // A space or folder stays in view while empty, so it can be found to drag bots into; not while searching.
    return dragging || (!query && !onlyUnread);
  });
  /** The space or folder shown above or below, of the same kind; groups move among their own. */
  const neighbour = (i: number, step: 1 | -1) => {
    const kind = sections[i]!.kind;
    for (let j = i + step; j >= 0 && j < sections.length; j += step) {
      if (sections[j]!.kind === kind) return sections[j]!.group?.id ?? null;
    }
    return null;
  };
  const userName = settings?.userName || t('sidebar.defaultUser');
  // ⌘1…⌘9 / Ctrl+1…Ctrl+9 opens the bot at that place in the list.
  const order = sidebarOrder(
    bots,
    groups,
    new Set(bots.filter((b) => byBot.get(b.id)?.waiting).map((b) => b.id)),
    me,
  );
  const orderRef = useRef(order);
  useEffect(() => {
    orderRef.current = order;
  });
  // The bots are listed: a stage of the start the desktop app times.
  useEffect(() => {
    if (bots.length) pageMark('sidebar');
  }, [bots.length]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const list = orderRef.current;
      const step = botStep(e);
      const current = list.findIndex((b) => b.id === useUi.getState().botId);
      const at =
        step === null ? botShortcut(e) : list.length ? (current + step + list.length) % list.length : null;
      const target = at === null ? undefined : list[at];
      if (!target) return;
      e.preventDefault();
      useUi.getState().selectBot(target.id);
      // The person asked for this bot's chat, so it takes the board's place.
      useUi.getState().setBoardOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (rail) {
    return (
      <aside
        className="safe-pane relative flex h-full shrink-0 flex-col wallpaper-glass bg-sidebar shadow-[inset_-1px_0_0_var(--color-border)]"
        style={{ width }}
      >
        {/* Room for the window buttons; empty in a browser. */}
        <div className="window-drag h-12 shrink-0" />
        <div
          ref={scroller}
          // No scrollbar in a column this narrow; the faded edge tells that the list goes on.
          className="scroll-fade-end flex [scrollbar-width:none] flex-1 flex-col items-center overflow-x-hidden overflow-y-auto pb-4"
        >
          {(pinned.length > 0 || dragging) && (
            <SectionBox section={PINNED} className="flex flex-col items-center gap-1 p-0.5">
              {pinned.map((b) => (
                <RailItem key={b.id} bot={b} summary={byBot.get(b.id)} />
              ))}
              {!pinned.length && <RailHint label={t('sidebar.dropToPin')} />}
            </SectionBox>
          )}
          {sections.map((section, i) => (
            <div key={section.key} className="flex flex-col items-center">
              {(i > 0 || pinned.length > 0 || dragging) && <div className="my-2 h-px w-10 bg-border" />}
              <SectionBox section={section.key} className="flex flex-col items-center gap-1 p-0.5">
                {section.bots.map((b) => (
                  <RailItem key={b.id} bot={b} summary={byBot.get(b.id)} section={section.key} />
                ))}
                {!section.bots.length && <RailHint label={sectionName(section, t)} />}
              </SectionBox>
            </div>
          ))}
          <RoomRail />
        </div>
        {/* The line marks where the list scrolls under, so a half-hidden icon reads as more list.
            The same buttons as the wide sidebar's footer, so folding it hides nothing; two to a row,
            so they take half the height a single column would and leave the bots most of it. */}
        <div className="grid grid-cols-2 place-items-center gap-1 border-t px-1.5 py-2.5">
          <RoundButton
            label={t('sidebar.newBot')}
            onClick={() => openBotPage({ mode: 'create' })}
            variant="ghost"
            side="right"
          >
            <Plus />
          </RoundButton>
          <RoundButton
            label={t('today.title')}
            onClick={() => useUi.getState().setTodayOpen(true)}
            variant="ghost"
            side="right"
          >
            <Sun />
          </RoundButton>
          <RoundButton
            label={t('board.title')}
            onClick={() => useUi.getState().setBoardOpen(true)}
            variant="ghost"
            side="right"
          >
            <ListTodo />
          </RoundButton>
          <RoundButton
            label={t('dashboards.title')}
            onClick={() => useUi.getState().setDashboardsOpen(true)}
            variant="ghost"
            side="right"
          >
            <ChartColumnBig />
          </RoundButton>
          <RoundButton
            label={t('apps.open')}
            onClick={() => openApps({ botId: null, tab: 'apps' })}
            variant="ghost"
            side="right"
          >
            <LayoutGrid />
          </RoundButton>
          <RoundButton
            label={t('discover.title')}
            onClick={() => openApps({ botId: null, tab: 'connections' })}
            variant="ghost"
            side="right"
          >
            <Compass />
          </RoundButton>
          <AccountMenu connection={connection} userName={userName} compact />
        </div>
        {resizable && <ResizeHandle width={width} />}
      </aside>
    );
  }

  return (
    <aside
      className={cn(
        'safe-pane relative flex h-full shrink-0 flex-col wallpaper-glass bg-sidebar',
        // A line drawn inside, since the border holds the clear room the screen edges need.
        phone ? 'w-full' : 'shadow-[inset_-1px_0_0_var(--color-border)]',
      )}
      style={phone ? undefined : { width }}
    >
      <div className="window-drag @container flex items-center gap-2 px-4 pt-1 pb-1 frameless:ps-[88px] phone:pt-2">
        {searching ? (
          <div className="relative flex-1">
            <Search className="absolute top-1/2 start-3.5 size-4 -translate-y-1/2 text-muted-foreground" />
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => e.key === 'Escape' && (setQuery(''), setSearching(false))}
              placeholder={t('sidebar.searchPlaceholder')}
              className="h-10 w-full rounded-full bg-secondary pe-10 ps-10 text-base outline-none md:text-sm placeholder:text-muted-foreground"
            />
            <button
              className="absolute top-1/2 end-3 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              onClick={() => (setQuery(''), setSearching(false))}
              aria-label={t('sidebar.closeSearch')}
            >
              <X className="size-4" />
            </button>
          </div>
        ) : (
          <>
            {phone ? (
              <h1 className="flex-1 ps-1 text-xl font-semibold">Leaf Bot</h1>
            ) : (
              // In a browser the corner the desktop app gives to the window buttons names the app; where
              // the name would be cut short beside the buttons, the logo stands alone.
              <div className="flex min-w-0 flex-1 items-center gap-2 ps-1 frameless:invisible">
                <AppMascot className="size-6 shrink-0" />
                <span className="text-[15px] font-semibold whitespace-nowrap @max-[15.75rem]:hidden">
                  Leaf Bot
                </span>
              </div>
            )}
            <RoundButton label={t('sidebar.search')} variant="ghost" onClick={() => setSearching(true)}>
              <Search />
            </RoundButton>
            <RoundButton
              label={t(onlyUnread ? 'sidebar.showAll' : 'sidebar.onlyUnread')}
              variant="ghost"
              pressed={onlyUnread}
              onClick={() => setOnlyUnread(!onlyUnread)}
            >
              <CircleDot />
            </RoundButton>
            <RoundButton
              label={t('sidebar.newBot')}
              variant="ghost"
              onClick={() => openBotPage({ mode: 'create' })}
            >
              <Plus />
            </RoundButton>
          </>
        )}
      </div>
      <SidebarMenu>
        <div ref={scroller} className="scroll-thin flex-1 overflow-y-auto px-2 pb-4">
          {query.trim().length >= 2 && (
            <button
              type="button"
              onClick={() => useUi.getState().openSearch(true, query.trim())}
              className="mx-1 mb-2 flex w-[calc(100%-0.5rem)] items-center gap-2 rounded-xl px-3 py-2 text-start text-sm text-muted-foreground hover:bg-accent/60 hover:text-foreground"
            >
              <Search className="size-4 shrink-0" />
              <span className="truncate">{t('search.inMessages', { query: query.trim() })}</span>
              <kbd className="ms-auto shrink-0 rounded border px-1 text-[10px]">{SEARCH_KEYS}</kbd>
            </button>
          )}
          {needsYou.length > 0 && (
            <section className="mb-1" aria-label={t('sidebar.needsYou')}>
              <h3 className={cn(heading, 'flex items-center gap-2')}>
                {t('sidebar.needsYou')}
                <span className="rounded-full bg-amber-500 px-1.5 text-[10px] leading-4 font-bold text-black">
                  {needsYou.length}
                </span>
              </h3>
              {needsYou.map((b) => (
                <BotRow key={b.id} bot={b} summary={byBot.get(b.id)} />
              ))}
            </section>
          )}
          {(pinned.length > 0 || dragging) && (
            <SectionBox section={PINNED} className="py-1">
              {pinned.length ? (
                // Fixed-width columns that collapse when unused: a lone tile sits in the middle,
                // a full row spans the width and the next row starts from the left.
                <div className="grid grid-cols-[repeat(auto-fit,6rem)] justify-center gap-1 px-2">
                  {pinned.map((b) => (
                    <PinnedTile key={b.id} bot={b} summary={byBot.get(b.id)} />
                  ))}
                </div>
              ) : (
                <DropHint>{t('sidebar.dropToPin')}</DropHint>
              )}
            </SectionBox>
          )}
          {sections.map((section, i) => (
            <SectionBox key={section.key} section={section.key} className="mt-1">
              {section.group ? (
                <GroupMenu group={section.group} prevId={neighbour(i, -1)} nextId={neighbour(i, 1)}>
                  {section.kind === 'folder' ? (
                    <h3 className={cn(heading, 'flex items-center gap-1.5 ps-6')}>
                      <Folder className="size-3.5 shrink-0" />
                      <span className="min-w-0 truncate">{section.group.name}</span>
                    </h3>
                  ) : (
                    <h3 className={heading}>{section.group.name}</h3>
                  )}
                </GroupMenu>
              ) : (
                // With nothing but Private, it needs no heading.
                sections.some((s) => s.kind !== 'private') && (
                  <h3 className={heading}>{sectionName(section, t)}</h3>
                )
              )}
              {section.bots.map((b) => (
                <BotRow key={b.id} bot={b} summary={byBot.get(b.id)} section={section.key} />
              ))}
              {!section.bots.length && (section.kind !== 'private' || dragging) && (
                <DropHint>{t(dragging ? 'sidebar.dropHere' : 'sidebar.emptyGroup')}</DropHint>
              )}
            </SectionBox>
          ))}
          {onlyUnread && !visible.length && (
            <p className="mx-3 mt-4 text-sm text-muted-foreground">{t('sidebar.noUnread')}</p>
          )}
          <RoomsSection query={query} />
          {bots.length === 0 && (
            <div className="mx-2 mt-6 flex flex-col items-center gap-3 rounded-2xl border border-dashed p-6 text-center text-sm text-muted-foreground">
              {t('sidebar.noBots')}
              <Button
                variant="secondary"
                className="rounded-full"
                onClick={() => openBotPage({ mode: 'create' })}
              >
                <Plus /> {t('sidebar.createFirst')}
              </Button>
            </div>
          )}
        </div>
      </SidebarMenu>

      {/* The views across all bots on a row of their own, and under them who and where: the person
          and the server this window shows, whose menu holds the other servers, the profile and
          Settings. */}
      <div className="border-t px-2 pt-1.5 pb-2">
        <div className="grid grid-cols-5 gap-0.5 pb-1">
          <NavTile label={t('today.title')} onClick={() => useUi.getState().setTodayOpen(true)}>
            <Sun />
          </NavTile>
          <NavTile
            label={t('board.title')}
            active={boardOpen}
            onClick={() => useUi.getState().setBoardOpen(true)}
          >
            <ListTodo />
          </NavTile>
          <NavTile label={t('dashboards.title')} onClick={() => useUi.getState().setDashboardsOpen(true)}>
            <ChartColumnBig />
          </NavTile>
          <NavTile
            label={t('apps.open')}
            active={appsOpen}
            onClick={() => openApps({ botId: null, tab: 'apps' })}
          >
            <LayoutGrid />
          </NavTile>
          <NavTile
            label={t('discover.title')}
            active={discoverOpen}
            onClick={() => openApps({ botId: null, tab: 'connections' })}
          >
            <Compass />
          </NavTile>
        </div>
        <AccountMenu connection={connection} userName={userName} />
      </div>
      {resizable && <ResizeHandle width={width} />}
    </aside>
  );
}

/** The search's shortcut as this computer's keyboard writes it. */
const SEARCH_KEYS = /mac|iphone|ipad/i.test(navigator.userAgent) ? '⌘K' : 'Ctrl K';

/** A section's name: its group's, or Private's or Shared with me's. */
const sectionName = (s: PlaceSection, t: ReturnType<typeof useT>) =>
  s.group?.name ?? t(s.key === SHARED ? 'sidebar.shared' : 'sidebar.private');

const heading = 'px-4 pt-3 pb-1 text-[13px] font-semibold text-muted-foreground';

/** Highlights a bot while its menu is open. */
const menuOpen = 'data-[state=open]:[&>button]:bg-accent/60';

/** A sidebar section as a drop area; lit while a bot hovers its empty part. */
function SectionBox({
  section,
  className,
  children,
}: {
  section: SectionKey;
  className?: string;
  children: React.ReactNode;
}) {
  const over = useSectionOver(section);
  return (
    <div
      data-section={section}
      className={cn('rounded-2xl transition-colors', over && 'bg-accent/50', className)}
    >
      {children}
    </div>
  );
}

function DropHint({ children }: { children: React.ReactNode }) {
  return (
    <div className="mx-2 my-1 rounded-xl border border-dashed px-3 py-3 text-center text-xs text-muted-foreground">
      {children}
    </div>
  );
}

function RailHint({ label }: { label: string }) {
  return <div title={label} aria-label={label} className="size-14 rounded-2xl border border-dashed" />;
}

/**
 * The sidebar's right edge. Dragging sets the width between the limits; dragging
 * far enough left folds it into the rail. Double-click restores the default width.
 */
function ResizeHandle({ width }: { width: number }) {
  const t = useT();
  const resize = useUi((s) => s.resizeSidebar);
  const rtl = useLocale((s) => isRtl(s.locale));

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget;
    const startX = e.clientX;
    el.setPointerCapture(e.pointerId);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    // The panel sits at the end side, so dragging left widens it in a right-to-left language.
    const move = (ev: PointerEvent) => resize(width + (rtl ? startX - ev.clientX : ev.clientX - startX));
    const end = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', end);
      el.removeEventListener('pointercancel', end);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const step = e.key === 'ArrowLeft' ? -16 : e.key === 'ArrowRight' ? 16 : 0;
    if (!step) return;
    e.preventDefault();
    // Arrow keys move across the gap between the rail and the narrowest width too.
    if (width <= SIDEBAR.rail) return step > 0 && resize(SIDEBAR.min);
    if (width <= SIDEBAR.min && step < 0) return resize(SIDEBAR.rail);
    resize(width + step);
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={t('sidebar.resize')}
      aria-valuenow={width}
      aria-valuemin={SIDEBAR.rail}
      aria-valuemax={SIDEBAR.max}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onDoubleClick={() => resize(SIDEBAR.default)}
      onKeyDown={onKeyDown}
      className="absolute inset-y-0 -end-1.5 z-20 w-3 cursor-col-resize outline-none [-webkit-app-region:no-drag] after:absolute after:inset-y-0 after:start-1/2 after:w-px after:bg-ring after:opacity-0 after:transition-opacity hover:after:opacity-60 focus-visible:after:opacity-100 active:after:opacity-100"
    />
  );
}

const STATUS: Record<Connection['kind'], MessageKey> = {
  connecting: 'sidebar.connecting',
  live: 'sidebar.connected',
  reconnecting: 'sidebar.reconnecting',
};

const ROLE: Record<ServerRole, MessageKey> = {
  owner: 'bots.role.owner',
  admin: 'bots.role.admin',
  member: 'bots.role.member',
};

/**
 * Who and where in one place: the person, and the server this window shows with their role there.
 * Its menu moves to another server where this page may list them, or asks the desktop app for its
 * own menu of them, and holds the profile and Settings.
 */
function AccountMenu({
  connection,
  userName,
  compact = false,
}: {
  connection: Connection;
  userName: string;
  compact?: boolean;
}) {
  const t = useT();
  const openSettings = useUi((s) => s.openSettings);
  const mine = useMyPerson();
  const sw = useServerSwitch();
  const connected = connection.kind === 'live';
  const status = t(STATUS[connection.kind]);
  const where = sw.role ? `${sw.name} · ${t(ROLE[sw.role])}` : sw.name;
  const avatar = (
    <span className="relative flex size-9 shrink-0 items-center justify-center rounded-full bg-secondary text-sm font-semibold">
      <PersonAvatar name={userName} avatar={mine?.avatar} size={36} />
      <span
        className={cn(
          'absolute -end-0.5 -bottom-0.5 size-2.5 rounded-full ring-2 ring-sidebar',
          connected ? 'bg-emerald-500' : 'bg-amber-500',
        )}
      />
    </span>
  );
  const trigger = compact ? (
    <button
      type="button"
      aria-label={t('sidebar.account')}
      className="flex size-9 items-center justify-center rounded-full"
    >
      {avatar}
    </button>
  ) : (
    <button
      type="button"
      aria-label={t('sidebar.account')}
      className="flex w-full min-w-0 items-center gap-2.5 rounded-2xl px-1.5 py-1.5 text-start transition-colors hover:bg-accent data-[state=open]:bg-accent"
    >
      {avatar}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">{userName}</span>
        <span className="block truncate text-[13px] text-muted-foreground">{connected ? where : status}</span>
      </span>
      <ChevronsUpDown className="size-4 shrink-0 text-muted-foreground" />
    </button>
  );
  const servers = sw.servers && (sw.servers.length > 1 || sw.add) ? sw.servers : null;
  return (
    // Opening the menu reads the servers again, so one linked since the page started is in it.
    <DropdownMenu onOpenChange={(open) => open && sw.refresh?.()}>
      {compact ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent side="right">
            {userName} · {connected ? where : status}
          </TooltipContent>
        </Tooltip>
      ) : (
        <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      )}
      <DropdownMenuContent
        side={compact ? 'right' : 'top'}
        align={compact ? 'end' : 'start'}
        className={compact ? 'min-w-56' : 'w-(--radix-dropdown-menu-trigger-width) min-w-56'}
      >
        {servers ? (
          <>
            <DropdownMenuLabel className="text-xs text-muted-foreground">
              {t('sidebar.servers')}
            </DropdownMenuLabel>
            {servers.map((s) => (
              <DropdownMenuItem key={s.id} onSelect={() => !s.current && sw.choose?.(s.id)} className="gap-2">
                <Server className="text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate">{s.name}</span>
                {s.role && <span className="text-xs text-muted-foreground">{t(ROLE[s.role])}</span>}
                {s.current && <Check aria-label={t('connection.shownHere')} />}
              </DropdownMenuItem>
            ))}
            {sw.add && (
              <DropdownMenuItem onSelect={sw.add} className="gap-2">
                <Plus className="text-muted-foreground" />
                {t('connection.addServer')}
              </DropdownMenuItem>
            )}
          </>
        ) : (
          <DropdownMenuLabel className="flex items-center gap-2 font-normal text-muted-foreground">
            <Server className="size-4" />
            <span className="min-w-0 truncate">{sw.name}</span>
          </DropdownMenuLabel>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => openSettings('profile')} className="gap-2">
          <UserRound className="text-muted-foreground" />
          {t('profile.open')}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => openSettings('general', true)} className="gap-2">
          <Settings2 className="text-muted-foreground" />
          {t('settings.title')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** A view across all bots, named under its icon so the row reads without hovering. */
function NavTile({
  label,
  active = false,
  onClick,
  children,
}: {
  label: string;
  /** The view this opens is the one in the main area now. */
  active?: boolean;
  onClick(): void;
  children: React.ReactNode;
}) {
  // The icon alone keeps the row to one line; its name shows on hover and is read out.
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={onClick}
          aria-label={label}
          aria-current={active ? 'page' : undefined}
          className={cn(
            'flex h-10 min-w-0 items-center justify-center rounded-xl text-muted-foreground transition-colors hover:bg-accent hover:text-foreground [&_svg]:size-5',
            active && 'bg-accent text-foreground',
          )}
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent side="top">{label}</TooltipContent>
    </Tooltip>
  );
}

function RoundButton({
  label,
  onClick,
  children,
  variant = 'secondary',
  side,
  pressed,
}: {
  label: string;
  onClick(): void;
  children: React.ReactNode;
  variant?: 'secondary' | 'ghost';
  side?: 'right';
  /** A switch-like button: shown filled while on. */
  pressed?: boolean;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant={pressed ? 'default' : variant}
          size="icon"
          className="size-10 rounded-full [&_svg:not([class*='size-'])]:size-5"
          onClick={onClick}
          aria-label={label}
          aria-pressed={pressed}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side={side}>{label}</TooltipContent>
    </Tooltip>
  );
}

function StateDot({ summary }: { summary?: BotSummary }) {
  const t = useT();
  const live = useUi((s) => (summary?.threadId ? s.states[summary.threadId] : undefined));
  const state = botState(live, summary?.state);
  if (summary?.pendingApprovals) {
    return (
      <span className="absolute -end-0.5 -bottom-0.5 flex size-4 items-center justify-center rounded-full bg-amber-500 text-[10px] font-bold text-black ring-2 ring-sidebar">
        {summary.pendingApprovals}
      </span>
    );
  }
  if (state === 'idle') {
    if (!summary?.failedRoutine) return null;
    const label = t('sidebar.routineFailed', { name: summary.failedRoutine });
    // Servers older than the field send no ids; the mark then only tells.
    const routineId = summary.failedRoutines?.[0];
    // The mark sits on the bot's button: a click opens the failed routine instead of only the chat.
    const open = (e: React.SyntheticEvent) => {
      if (!routineId) return;
      e.stopPropagation();
      useUi.getState().openRoutine({ botId: summary.botId, routineId, showRuns: true });
    };
    return (
      <span
        role="img"
        aria-label={label}
        title={label}
        onClick={open}
        onPointerDown={(e) => routineId && e.stopPropagation()}
        className={cn(
          'absolute -end-0.5 -bottom-0.5 flex size-4 items-center justify-center rounded-full bg-destructive text-[10px] font-bold text-white ring-2 ring-sidebar',
          routineId && 'cursor-pointer',
        )}
      >
        !
      </span>
    );
  }
  return (
    <span className="absolute -end-0.5 -bottom-0.5 size-3 rounded-full bg-emerald-500 ring-2 ring-sidebar">
      <span className="absolute inset-0 animate-ping rounded-full bg-emerald-500/60" />
    </span>
  );
}

/**
 * A dot for a bot that wrote since the person last looked at its chat. A muted bot's is grey: still
 * there for someone looking at the list, without calling them over.
 */
function UnreadDot({ summary, className }: { summary?: BotSummary; className?: string }) {
  const t = useT();
  const unread = useSeen((s) => !!summary && isUnread(summary, s.seen));
  const muted = useNotify((s) => !!summary && isHushed(s, summary.botId));
  if (!unread) return null;
  return (
    <span
      role="img"
      aria-label={t('sidebar.unread')}
      className={cn(
        'block size-2.5 shrink-0 rounded-full',
        muted ? 'bg-muted-foreground/60' : 'bg-sky-500',
        className,
      )}
    />
  );
}

/**
 * A manager's shield and the live state, drawn on the avatar. A list row writes the unread dot beside the name, so it
 * leaves it off the avatar; a small avatar gets smaller marks so they do not cover its face.
 */
function Badges({
  bot,
  summary,
  unread = true,
  small = false,
}: {
  bot: Bot;
  summary?: BotSummary;
  unread?: boolean;
  small?: boolean;
}) {
  return (
    <>
      {unread && <UnreadDot summary={summary} className="absolute -top-0.5 -start-0.5 ring-2 ring-sidebar" />}
      {bot.isManager && (
        <span
          className={cn(
            'absolute -top-1 -end-1 flex items-center justify-center rounded-full bg-background ring-1 ring-border',
            small ? 'size-4' : 'size-5',
          )}
        >
          <ShieldCheck className={small ? 'size-2.5' : 'size-3'} style={{ color: bot.color }} />
        </span>
      )}
      <StateDot summary={summary} />
      <PausedBadge bot={bot} small={small} />
    </>
  );
}

/** A pause mark on a bot that starts no work now, itself or with its group. */
function PausedBadge({ bot, small = false }: { bot: Bot; small?: boolean }) {
  const t = useT();
  const { paused } = usePaused(bot);
  if (!paused) return null;
  return (
    <span
      role="img"
      aria-label={t('pause.badge')}
      title={t('pause.badge')}
      className={cn(
        'absolute -bottom-1 -start-1 flex items-center justify-center rounded-full bg-background ring-1 ring-border',
        small ? 'size-4' : 'size-5',
      )}
    >
      <Pause className={cn('fill-current text-muted-foreground', small ? 'size-2.5' : 'size-3')} />
    </span>
  );
}

/** A bot in the folded sidebar: the avatar alone, the name in a tooltip. */
const RailItem = memo(function RailItem({
  bot,
  summary,
  section,
}: {
  bot: Bot;
  summary?: BotSummary;
  section?: SectionKey;
}) {
  const activity = useBotActivity(bot.id, summary);
  const selected = useUi((s) => s.botId === bot.id && !s.roomId && !s.boardOpen);
  const select = useUi((s) => s.openChat);
  const d = useDragItem(bot, 'y', section);
  return (
    <BotMenu bot={bot}>
      <div {...d.item} className={cn('relative', menuOpen, d.dragging && 'opacity-40')}>
        {d.indicator}
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              onClick={() => select(bot.id)}
              onPointerDown={d.onGrab}
              aria-label={bot.name}
              className={cn(
                'flex size-14 shrink-0 items-center justify-center rounded-2xl transition-colors hover:bg-accent/60',
                selected && 'bg-accent',
              )}
            >
              <BotAvatar
                avatar={bot.avatar}
                material={bot.material}
                color={bot.color}
                seed={bot.id}
                size={42}
                activity={activity}
                motion={selected ? 'always' : 'hover'}
                badge={<Badges bot={bot} summary={summary} />}
              />
            </button>
          </TooltipTrigger>
          <TooltipContent side="right">{bot.name}</TooltipContent>
        </Tooltip>
      </div>
    </BotMenu>
  );
});

/** A pinned bot at the top of the sidebar: a large avatar with the name below. */
const PinnedTile = memo(function PinnedTile({ bot, summary }: { bot: Bot; summary?: BotSummary }) {
  const activity = useBotActivity(bot.id, summary);
  const selected = useUi((s) => s.botId === bot.id && !s.roomId && !s.boardOpen);
  const select = useUi((s) => s.openChat);
  const d = useDragItem(bot, 'x');
  return (
    <BotMenu bot={bot}>
      <div {...d.item} className={cn('relative', menuOpen, d.dragging && 'opacity-40')}>
        {d.indicator}
        <button
          onClick={() => select(bot.id)}
          onPointerDown={d.onGrab}
          title={bot.name}
          className={cn(
            'flex w-24 flex-col items-center rounded-2xl px-1.5 pt-2 pb-1.5 transition-colors select-none hover:bg-accent/60',
            selected && 'bg-accent',
          )}
        >
          <BotAvatar
            avatar={bot.avatar}
            material={bot.material}
            color={bot.color}
            seed={bot.id}
            size={68}
            activity={activity}
            motion={selected ? 'always' : 'hover'}
            badge={<Badges bot={bot} summary={summary} />}
          />
          <span className="-mt-1 w-full truncate text-center text-sm font-medium">{bot.name}</span>
        </button>
      </div>
    </BotMenu>
  );
});

const BotRow = memo(function BotRow({
  bot,
  summary,
  section,
}: {
  bot: Bot;
  summary?: BotSummary;
  section?: SectionKey;
}) {
  const activity = useBotActivity(bot.id, summary);
  const { data: rooms } = useRooms();
  const t = useT();
  const { shortTime } = useFormat();
  const selected = useUi((s) => s.botId === bot.id && !s.roomId && !s.boardOpen);
  const select = useUi((s) => s.openChat);
  const selectThread = useUi((s) => s.selectThread);
  const muted = useNotify((s) => isMuted(s.mutes, bot.id));
  const quiet = useNotify((s) => isMuted(s.quiet, bot.id));
  const unread = useSeen((s) => !!summary && isUnread(summary, s.seen));
  // A muted bot's unread reply shows as quietly as a read one, but for its grey dot.
  const loud = unread && !muted;
  const compact = useDensity((s) => s.density === 'compact');
  const d = useDragItem(bot, 'y', section);
  return (
    <BotMenu bot={bot}>
      <div {...d.item} className={cn('relative', menuOpen, d.dragging && 'opacity-40')}>
        {d.indicator}
        <button
          onClick={() => {
            const waitsIn = summary?.waiting?.threadId;
            // A card waiting in a room is answered there.
            if (waitsIn && rooms?.some((r) => r.id === waitsIn)) return useUi.getState().openRoom(waitsIn);
            select(bot.id);
            // Straight to the conversation where the card waits.
            if (waitsIn) selectThread(waitsIn);
          }}
          onPointerDown={d.onGrab}
          className={cn(
            // A row out of view is not laid out or painted, so a long list costs what shows of it; its
            // badges reach a little past the edge, so only where the browser lets them (not Safari).
            'flex w-full items-center gap-3 rounded-2xl px-3 text-start transition-colors select-none hover:bg-accent/60 supports-[overflow-clip-margin:6px]:[content-visibility:auto] supports-[overflow-clip-margin:6px]:[overflow-clip-margin:6px]',
            compact
              ? 'py-1 [contain-intrinsic-height:auto_40px]'
              : 'py-1.5 [contain-intrinsic-height:auto_56px]',
            selected && 'bg-accent',
          )}
        >
          <span className="shrink-0">
            <BotAvatar
              avatar={bot.avatar}
              material={bot.material}
              color={bot.color}
              seed={bot.id}
              size={compact ? 26 : 38}
              activity={activity}
              motion={selected ? 'always' : 'hover'}
              badge={<Badges bot={bot} summary={summary} unread={false} small />}
            />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline gap-2">
              <span className="truncate text-[15px] leading-5 font-semibold">{bot.name}</span>
              {muted && (
                <BellOff
                  className="size-3.5 shrink-0 self-center text-muted-foreground"
                  aria-label={t('sidebar.muted')}
                />
              )}
              {quiet && !muted && (
                <BellMinus
                  className="size-3.5 shrink-0 self-center text-muted-foreground"
                  aria-label={t('sidebar.quiet')}
                />
              )}
              {summary?.previewAt && (
                <span
                  className={cn(
                    'ms-auto shrink-0 text-[13px] text-muted-foreground',
                    loud && 'font-semibold text-foreground',
                  )}
                >
                  {shortTime(summary.previewAt)}
                </span>
              )}
              {compact && <UnreadDot summary={summary} className="self-center" />}
            </div>
            {compact ? null : summary?.waiting ? (
              <div className="truncate text-sm leading-5" title={summary.waiting.summary}>
                <span className="font-medium text-amber-600 dark:text-amber-400">
                  {t(`sidebar.waitingFor.${summary.waiting.kind}`)}
                </span>{' '}
                <span className="text-muted-foreground">{summary.waiting.summary}</span>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <div
                  className={cn(
                    'min-w-0 flex-1 truncate text-sm leading-5 text-muted-foreground',
                    loud && 'font-medium text-foreground',
                  )}
                >
                  {summary?.preview || bot.description || t('sidebar.noMessages')}
                </div>
                <UnreadDot summary={summary} />
              </div>
            )}
          </div>
        </button>
      </div>
    </BotMenu>
  );
});
