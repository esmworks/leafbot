import {
  catalogEntry,
  describeSchedule,
  FEATURED_STARTERS,
  parseSkillFile,
  skillWarnings,
  STARTER_GROUPS,
  STARTER_IDS,
  STARTER_KITS,
  STARTER_SKILL_GROUPS,
  type Bot,
  type CatalogSkill,
  type Skill,
  type StarterId,
  type StarterSkill,
  type StarterSkillGroup,
} from '@leafbot/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BookOpen,
  Calendar,
  Check,
  ChevronLeft,
  Code2,
  FileUp,
  Globe,
  GraduationCap,
  Import,
  Link2,
  MessageSquare,
  MoreHorizontal,
  PenLine,
  Plus,
  Puzzle,
  Search,
  ShieldAlert,
  Sparkles,
  Table2,
  Users,
  type LucideIcon,
} from 'lucide-react';
import { useMemo, useRef, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { BotAvatar } from '@/components/BotAvatar';
import { Markdown } from '@/components/Markdown';
import { Button } from '@/components/ui/button';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Switch } from '@/components/ui/switch';
import { useLocale, useT } from '@/i18n';
import { api } from '@/lib/api';
import { newBotEngine } from '@/lib/new-bot';
import { useBots, useConnections, useSettings, useSkills } from '@/lib/queries';
import { useUi } from '@/lib/store';
import { cn } from '@/lib/utils';
import { AppLogo } from './Connections';
import { starterBot, starterKitParts } from './onboarding/profile';
import { PluginDialog } from './PluginDialog';
import { BringInDialog, MAX_FILE, SkillChanges, SkillDialog } from './SkillsTab';

/*
 * The ready-made bots and the skill catalog in Discover. A ready-made bot is added in a click, with
 * the skills and routines it brings, or opened in the form to change first. A skill is read whole
 * before it is added, and added for the bots the person picks.
 */

const useStarterCatalog = () =>
  useQuery({ queryKey: ['starter-catalog'], queryFn: api.starterCatalog, staleTime: 5 * 60_000 });

/** Each catalog group's mark: an icon on a tinted tile. */
const GROUP_LOOK: Record<StarterSkillGroup, { icon: LucideIcon; tint: string }> = {
  research: { icon: Search, tint: 'bg-cyan-500/15 text-cyan-600 dark:text-cyan-300' },
  writing: { icon: PenLine, tint: 'bg-indigo-500/15 text-indigo-600 dark:text-indigo-300' },
  data: { icon: Table2, tint: 'bg-teal-500/15 text-teal-600 dark:text-teal-300' },
  planning: { icon: Calendar, tint: 'bg-orange-500/15 text-orange-600 dark:text-orange-300' },
  code: { icon: Code2, tint: 'bg-slate-500/15 text-slate-600 dark:text-slate-300' },
  learning: { icon: GraduationCap, tint: 'bg-amber-500/15 text-amber-600 dark:text-amber-300' },
  customers: { icon: Users, tint: 'bg-rose-500/15 text-rose-600 dark:text-rose-300' },
  everyday: { icon: Globe, tint: 'bg-violet-500/15 text-violet-600 dark:text-violet-300' },
};
const SKILL_GROUP = new Map<string, StarterSkillGroup>(
  (Object.entries(STARTER_SKILL_GROUPS) as [StarterSkillGroup, readonly StarterSkill[]][]).flatMap(
    ([group, names]) => names.map((n) => [n, group] as const),
  ),
);

function SkillMark({ name, size = 40 }: { name: string; size?: number }) {
  const group = SKILL_GROUP.get(name);
  const { icon: Icon, tint } = group
    ? GROUP_LOOK[group]
    : { icon: Sparkles, tint: 'bg-[var(--brand)]/15 text-[var(--brand)]' };
  return (
    <span
      className={cn('flex shrink-0 items-center justify-center rounded-xl', tint)}
      style={{ width: size, height: size }}
    >
      <Icon className="size-[45%]" />
    </span>
  );
}

/** A skill's name as a person reads it: the catalog's title, else its name with spaces. */
function skillTitle(name: string, catalog: CatalogSkill[] | undefined): string {
  const known = catalog?.find((k) => k.name === name)?.title;
  if (known) return known;
  const spaced = name.replace(/[-_]+/g, ' ').trim();
  return spaced.charAt(0).toLocaleUpperCase() + spaced.slice(1);
}

const matches = (q: string, ...texts: string[]) => {
  const needle = q.trim().toLocaleLowerCase();
  return !needle || texts.some((x) => x.toLocaleLowerCase().includes(needle));
};

/** A part's title, its one line, and what sits beside them; a back button when it is a page within. */
function Header({
  title,
  sub,
  action,
  onBack,
}: {
  title: string;
  sub?: string;
  action?: ReactNode;
  onBack?: () => void;
}) {
  const t = useT();
  return (
    <div className="window-drag flex items-start gap-3 px-5 pt-4 pb-4 sm:px-8 @3xl:pt-6">
      {onBack && (
        <Button
          variant="ghost"
          size="icon"
          className="-ms-2 shrink-0 rounded-full"
          onClick={onBack}
          aria-label={t('common.back')}
        >
          <ChevronLeft className="size-5 rtl:-scale-x-100" />
        </Button>
      )}
      <div className="min-w-0 flex-1">
        <h2 className="text-xl font-semibold">{title}</h2>
        {sub && <p className="mt-0.5 text-sm text-muted-foreground">{sub}</p>}
      </div>
      {action}
    </div>
  );
}

function SearchBox({
  value,
  onChange,
  placeholder,
  onEnter,
}: {
  value: string;
  onChange(v: string): void;
  placeholder: string;
  onEnter?: () => void;
}) {
  return (
    <label className="flex h-11 min-w-0 flex-1 items-center gap-2 rounded-xl border bg-card/40 px-3 focus-within:ring-2 focus-within:ring-ring/40">
      <Search className="size-4 shrink-0 text-muted-foreground" />
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && onEnter?.()}
        placeholder={placeholder}
        className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
      />
    </label>
  );
}

function Section({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  return (
    <section className="border-t pt-5 first:border-t-0 first:pt-0">
      <h3 className="mb-3 text-sm font-semibold">
        {title}
        {count !== undefined && <span className="ms-2 font-normal text-muted-foreground">{count}</span>}
      </h3>
      {children}
    </section>
  );
}

// ----------------------------------------------------------------------------- ready-made bots

/** Makes a bot from a ready-made one at once, on the AI picked in the settings, and opens its chat. */
function useAddStarter() {
  const t = useT();
  const qc = useQueryClient();
  const { data: settings } = useSettings();
  return useMutation({
    mutationFn: (id: StarterId) => api.createBot({ ...starterBot(id, t), ...newBotEngine(settings) }),
    onSuccess: (bot) => {
      // In the cache first, so opening its chat does not fall back to another bot.
      qc.setQueryData<Bot[]>(['bots'], (old = []) => [...old.filter((b) => b.id !== bot.id), bot]);
      for (const key of ['bots', 'skills', 'routines']) void qc.invalidateQueries({ queryKey: [key] });
      toast.success(t('discover.botAdded', { name: bot.name }));
      useUi.getState().openChat(bot.id);
    },
    onError: (e) => toast.error((e as Error).message),
  });
}

/** The person's bot made from this starter, found by its name. */
function useHave() {
  const { data: bots = [] } = useBots();
  const t = useT();
  return (id: StarterId) => {
    const name = starterBot(id, t).name.trim().toLocaleLowerCase();
    return bots.find((b) => b.name.trim().toLocaleLowerCase() === name);
  };
}

function StarterAction({ id, size = 'sm' }: { id: StarterId; size?: 'sm' | 'default' }) {
  const t = useT();
  const have = useHave()(id);
  const add = useAddStarter();
  if (have)
    return (
      <Button
        size={size}
        variant="secondary"
        className="shrink-0 rounded-full"
        onClick={(e) => {
          e.stopPropagation();
          useUi.getState().openChat(have.id);
        }}
      >
        <MessageSquare /> {t('discover.openChat')}
      </Button>
    );
  return (
    <Button
      size={size}
      variant={size === 'sm' ? 'secondary' : 'default'}
      className="shrink-0 rounded-full"
      disabled={add.isPending}
      onClick={(e) => {
        e.stopPropagation();
        add.mutate(id);
      }}
    >
      <Plus /> {t('discover.add')}
    </Button>
  );
}

/** What a starter brings, in one quiet line. */
function KitLine({ id, className }: { id: StarterId; className?: string }) {
  const t = useT();
  const { parts } = starterKitParts(id, t);
  if (!parts.length) return null;
  return <p className={cn('text-xs text-muted-foreground', className)}>{parts.join(' · ')}</p>;
}

/** The ready-made bots: featured first, then by kind of work; one opens on its own page. */
export function StarterBotsPage() {
  const t = useT();
  const [open, setOpen] = useState<StarterId | null>(null);
  const [q, setQ] = useState('');
  if (open) return <StarterBotPage id={open} onBack={() => setOpen(null)} />;
  const found = q.trim()
    ? STARTER_IDS.filter((id) => {
        const s = starterBot(id, t);
        return matches(q, s.name, s.description);
      })
    : null;
  return (
    <>
      <Header title={t('discover.bots')} sub={t('discover.botsHint')} />
      <div className="scroll-thin flex-1 overflow-y-auto px-5 pb-10 sm:px-8">
        <div className="mx-auto max-w-5xl space-y-6">
          <SearchBox value={q} onChange={setQ} placeholder={t('discover.searchBots')} />
          {found ? (
            found.length ? (
              <BotRows ids={found} onOpen={setOpen} />
            ) : (
              <p className="text-sm text-muted-foreground">{t('discover.noMatch', { q: q.trim() })}</p>
            )
          ) : (
            <>
              <Section title={t('discover.featured')}>
                <div className="grid grid-cols-1 gap-3 @2xl:grid-cols-3">
                  {FEATURED_STARTERS.map((id) => (
                    <FeaturedCard key={id} id={id} onOpen={() => setOpen(id)} />
                  ))}
                </div>
              </Section>
              {(Object.keys(STARTER_GROUPS) as (keyof typeof STARTER_GROUPS)[]).map((g) => (
                <Section key={g} title={t(`discover.group.${g}`)}>
                  <BotRows ids={STARTER_GROUPS[g]} onOpen={setOpen} />
                </Section>
              ))}
            </>
          )}
        </div>
      </div>
    </>
  );
}

function FeaturedCard({ id, onOpen }: { id: StarterId; onOpen(): void }) {
  const t = useT();
  const s = starterBot(id, t);
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => e.key === 'Enter' && onOpen()}
      className="flex cursor-pointer flex-col gap-3 rounded-2xl border bg-card/50 p-4 transition-colors hover:bg-accent/40"
    >
      <div className="flex items-start justify-between gap-3">
        <BotAvatar avatar={s.avatar} color={s.color} seed={id} size={52} />
        <StarterAction id={id} />
      </div>
      <div className="min-w-0">
        <div className="truncate font-medium">{s.name}</div>
        <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">{s.description}</p>
      </div>
      <KitLine id={id} className="mt-auto" />
    </div>
  );
}

function BotRows({ ids, onOpen }: { ids: readonly StarterId[]; onOpen(id: StarterId): void }) {
  const t = useT();
  return (
    <div className="grid grid-cols-1 gap-x-6 gap-y-1 @2xl:grid-cols-2">
      {ids.map((id) => {
        const s = starterBot(id, t);
        return (
          <div
            key={id}
            role="button"
            tabIndex={0}
            onClick={() => onOpen(id)}
            onKeyDown={(e) => e.key === 'Enter' && onOpen(id)}
            className="-mx-2 flex cursor-pointer items-center gap-3 rounded-xl px-2 py-2.5 transition-colors hover:bg-accent/40"
          >
            <BotAvatar avatar={s.avatar} color={s.color} seed={id} size={40} />
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium">{s.name}</div>
              <p className="truncate text-xs text-muted-foreground">{s.description}</p>
            </div>
            <StarterAction id={id} />
          </div>
        );
      })}
    </div>
  );
}

/** One ready-made bot whole: what it does and everything it brings, before it is added. */
function StarterBotPage({ id, onBack }: { id: StarterId; onBack(): void }) {
  const t = useT();
  const locale = useLocale((s) => s.locale);
  const s = starterBot(id, t);
  const kit = STARTER_KITS[id];
  const have = useHave()(id);
  const { data: catalog } = useStarterCatalog();
  const { data: connections = [] } = useConnections();
  const [reading, setReading] = useState<StarterSkill | null>(null);
  const customize = () =>
    useUi.getState().openBotPage({
      mode: 'create',
      preset: {
        name: s.name,
        description: s.description,
        instructions: s.instructions,
        avatar: s.avatar,
        color: s.color,
        starter: id,
      },
    });
  const nothing = !kit.skills.length && !kit.routines.length && !kit.apps.length;
  return (
    <>
      <Header title={t('discover.bots')} onBack={onBack} />
      <div className="scroll-thin flex-1 overflow-y-auto px-5 pb-10 sm:px-8">
        <div className="mx-auto max-w-3xl space-y-6">
          <div className="flex flex-wrap items-start gap-4">
            <BotAvatar avatar={s.avatar} color={s.color} seed={id} size={72} />
            <div className="min-w-0 flex-1">
              <h2 className="text-2xl font-semibold">{s.name}</h2>
              <p className="mt-1 text-sm text-muted-foreground">{s.description}</p>
              <KitLine id={id} className="mt-2" />
            </div>
            <div className="flex shrink-0 gap-2">
              {!have && (
                <Button variant="secondary" className="rounded-full" onClick={customize}>
                  {t('discover.customize')}
                </Button>
              )}
              <StarterAction id={id} size="default" />
            </div>
          </div>

          {nothing && <p className="text-sm text-muted-foreground">{t('discover.detail.nothing')}</p>}

          {kit.skills.length > 0 && (
            <DetailBlock title={t('discover.detail.skills')}>
              {kit.skills.map((name) => {
                const skill = catalog?.skills.find((k) => k.name === name);
                return (
                  <button
                    key={name}
                    type="button"
                    onClick={() => setReading(name)}
                    className="flex w-full items-center gap-3 px-4 py-3 text-start transition-colors hover:bg-accent/40"
                  >
                    <SkillMark name={name} size={36} />
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-medium">{skillTitle(name, catalog?.skills)}</div>
                      <p className="line-clamp-2 text-xs text-muted-foreground">{skill?.description}</p>
                    </div>
                    <BookOpen className="size-4 shrink-0 text-muted-foreground" />
                  </button>
                );
              })}
            </DetailBlock>
          )}

          {kit.routines.length > 0 && (
            <DetailBlock title={t('discover.detail.routines')}>
              {kit.routines.map((r) => {
                const words = catalog?.routines.find((x) => x.key === r.key);
                return (
                  <div key={r.key} className="flex items-start gap-3 px-4 py-3">
                    <Calendar className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-medium">{words?.name}</div>
                      <p className="text-xs text-muted-foreground">
                        {describeSchedule(r.schedule, locale)} · {t('discover.detail.routineOff')}
                      </p>
                      {words && <p className="mt-1 text-xs text-muted-foreground">{words.prompt}</p>}
                    </div>
                  </div>
                );
              })}
            </DetailBlock>
          )}

          {kit.apps.length > 0 && (
            <DetailBlock title={t('discover.detail.apps')} hint={t('discover.detail.appsHint')}>
              {kit.apps.map((app) => {
                const entry = catalogEntry(app);
                if (!entry) return null;
                const connected = connections.some((c) => c.catalogId === app && c.status === 'connected');
                return (
                  <div key={app} className="flex items-center gap-3 px-4 py-2.5">
                    <AppLogo id={app} name={entry.name} size={28} />
                    <span className="min-w-0 flex-1 truncate text-sm">{entry.name}</span>
                    {connected && (
                      <span className="flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400">
                        <Check className="size-3.5" /> {t('message.appConnected')}
                      </span>
                    )}
                  </div>
                );
              })}
            </DetailBlock>
          )}

          <DetailBlock title={t('discover.detail.instructions')}>
            <p className="px-4 py-3 text-sm leading-relaxed whitespace-pre-wrap">{s.instructions}</p>
          </DetailBlock>
        </div>
      </div>
      {reading && <CatalogSkillDialog name={reading} onClose={() => setReading(null)} />}
    </>
  );
}

function DetailBlock({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="mb-2 text-sm font-semibold">{title}</h3>
      {hint && <p className="-mt-1 mb-2 text-xs text-muted-foreground">{hint}</p>}
      <div className="divide-y overflow-hidden rounded-2xl border bg-card/40">{children}</div>
    </section>
  );
}

// ----------------------------------------------------------------------------- skills

type SkillFilter = 'all' | 'yours' | 'catalog';

/** The skill library: the person's skills, then the catalog by kind of work. */
export function SkillLibraryPage() {
  const t = useT();
  const { data: skills = [], isPending } = useSkills();
  const { data: bots = [] } = useBots();
  const { data: catalog } = useStarterCatalog();
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<SkillFilter>('all');
  const [editing, setEditing] = useState<Skill | 'new' | null>(null);
  const [draft, setDraft] = useState<{ name: string; description: string; body: string } | null>(null);
  const [reading, setReading] = useState<StarterSkill | null>(null);
  const [bringOpen, setBringOpen] = useState(false);
  const [pluginOpen, setPluginOpen] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  // What the person's other AI tools on this computer have; only on their own computer.
  const { data: found } = useQuery({ queryKey: ['setup-import'], queryFn: api.setupImport });
  const offered = found?.available && (found.skills.length > 0 || found.servers.length > 0);

  const isLink = /^https:\/\/\S+$/i.test(q.trim());
  const fromLink = useMutation({
    mutationFn: api.fetchSkill,
    onSuccess: ({ text, name }) => {
      setDraft(parseSkillFile(text, name));
      setEditing('new');
      setQ('');
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const importFile = async (files: FileList | null) => {
    const [f] = files ?? [];
    if (!f) return;
    if (f.size > MAX_FILE) return void toast.error(t('skills.fileTooLarge'));
    setDraft(parseSkillFile(await f.text(), f.name === 'SKILL.md' ? '' : f.name));
    setEditing('new');
  };

  const owned = new Set(skills.map((s) => s.name));
  const query = isLink ? '' : q;
  const mine = skills.filter((s) =>
    matches(query, s.name, skillTitle(s.name, catalog?.skills), s.description),
  );
  const groups = useMemo(
    () =>
      (Object.entries(STARTER_SKILL_GROUPS) as [StarterSkillGroup, readonly StarterSkill[]][])
        .map(([group, names]) => ({
          group,
          items: names
            .map((n) => catalog?.skills.find((k) => k.name === n))
            .filter((k): k is CatalogSkill => !!k && matches(query, k.name, k.title, k.description)),
        }))
        .filter((g) => g.items.length > 0),
    [catalog, query],
  );

  return (
    <>
      <Header
        title={t('discover.skills')}
        sub={t('discover.skillsHint')}
        action={
          <div className="flex shrink-0 gap-2">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="outline"
                  size="icon"
                  className="size-10 rounded-full"
                  aria-label={t('skills.more')}
                >
                  <MoreHorizontal />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => file.current?.click()}>
                  <FileUp /> {t('skills.import')}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setPluginOpen(true)}>
                  <Puzzle /> {t('plugin.add')}
                </DropdownMenuItem>
                {offered && (
                  <DropdownMenuItem onSelect={() => setBringOpen(true)}>
                    <Import /> {t('skills.bringIn')}
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
            <Button
              variant="outline"
              className="h-10 rounded-full"
              onClick={() => {
                setDraft(null);
                setEditing('new');
              }}
            >
              <Plus /> {t('skills.new')}
            </Button>
          </div>
        }
      />
      <input
        ref={file}
        type="file"
        accept=".md,.markdown,.txt,text/markdown,text/plain"
        className="hidden"
        onChange={(e) => {
          void importFile(e.target.files);
          e.target.value = '';
        }}
      />
      <div className="scroll-thin flex-1 overflow-y-auto px-5 pb-10 sm:px-8">
        <div className="mx-auto max-w-5xl space-y-6">
          <div className="flex flex-wrap items-center gap-2">
            <SearchBox
              value={q}
              onChange={setQ}
              placeholder={t('skills.searchOrLink')}
              onEnter={() => isLink && fromLink.mutate(q.trim())}
            />
            {isLink ? (
              <Button
                className="h-11 rounded-xl"
                disabled={fromLink.isPending}
                onClick={() => fromLink.mutate(q.trim())}
              >
                <Link2 /> {t('skills.fetchLink')}
              </Button>
            ) : (
              <div role="tablist" className="flex h-11 items-center gap-1 rounded-xl border bg-card/40 p-1">
                {(['all', 'yours', 'catalog'] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    role="tab"
                    aria-selected={filter === f}
                    onClick={() => setFilter(f)}
                    className={cn(
                      'h-full rounded-lg px-3 text-sm text-muted-foreground transition-colors hover:text-foreground',
                      filter === f && 'bg-accent font-medium text-foreground',
                    )}
                  >
                    {t(`skills.filter.${f}`)}
                  </button>
                ))}
              </div>
            )}
          </div>

          <SkillChanges skills={skills} />

          {filter !== 'catalog' && (
            <Section title={t('skills.yours')} count={skills.length}>
              {!isPending && mine.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  {skills.length ? t('discover.noMatch', { q: query.trim() }) : t('skills.empty')}
                </p>
              ) : (
                <div className="grid grid-cols-1 gap-2 @2xl:grid-cols-2">
                  {mine.map((s) => (
                    <OwnSkillCard
                      key={s.id}
                      skill={s}
                      title={skillTitle(s.name, catalog?.skills)}
                      total={bots.length}
                      onOpen={() => setEditing(s)}
                    />
                  ))}
                </div>
              )}
            </Section>
          )}

          {filter !== 'yours' &&
            groups.map(({ group, items }) => (
              <Section key={group} title={t(`skills.group.${group}`)}>
                <div className="grid grid-cols-1 gap-2 @2xl:grid-cols-2">
                  {items.map((k) => (
                    <CatalogSkillCard
                      key={k.name}
                      skill={k}
                      added={owned.has(k.name)}
                      onOpen={() => {
                        const have = skills.find((s) => s.name === k.name);
                        if (have) setEditing(have);
                        else setReading(k.name);
                      }}
                    />
                  ))}
                </div>
              </Section>
            ))}
        </div>
      </div>
      {reading && <CatalogSkillDialog name={reading} onClose={() => setReading(null)} />}
      {bringOpen && found && <BringInDialog found={found} onClose={() => setBringOpen(false)} />}
      {pluginOpen && <PluginDialog onClose={() => setPluginOpen(false)} />}
      {editing && (
        <SkillDialog
          skill={editing === 'new' ? null : editing}
          draft={editing === 'new' ? draft : null}
          onClose={() => setEditing(null)}
        />
      )}
    </>
  );
}

function OwnSkillCard({
  skill,
  title,
  total,
  onOpen,
}: {
  skill: Skill;
  title: string;
  total: number;
  onOpen(): void;
}) {
  const t = useT();
  const on = skill.botIds.length;
  const warned = skillWarnings(`${skill.name}\n${skill.description}\n${skill.body}`).length > 0;
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex items-start gap-3 rounded-2xl border bg-card/40 p-3 text-start transition-colors hover:bg-accent/40"
    >
      <SkillMark name={skill.name} />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-sm font-medium">{title}</span>
          {warned && <ShieldAlert className="size-3.5 shrink-0 text-amber-500" />}
        </div>
        <p className="line-clamp-1 text-xs text-muted-foreground">{skill.description}</p>
        <p className="mt-1.5 flex items-center gap-1.5 text-xs text-muted-foreground">
          <span className={cn('size-1.5 rounded-full', on ? 'bg-emerald-500' : 'bg-muted-foreground/40')} />
          {on ? t('skills.onIn', { on, total: Math.max(total, on) }) : t('skills.onNone')}
        </p>
      </div>
    </button>
  );
}

function CatalogSkillCard({ skill, added, onOpen }: { skill: CatalogSkill; added: boolean; onOpen(): void }) {
  const t = useT();
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => e.key === 'Enter' && onOpen()}
      className="flex cursor-pointer items-center gap-3 rounded-2xl border bg-card/40 p-3 transition-colors hover:bg-accent/40"
    >
      <SkillMark name={skill.name} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium">{skill.title}</div>
        <p className="line-clamp-2 text-xs text-muted-foreground">{skill.description}</p>
      </div>
      {added ? (
        <span className="flex shrink-0 items-center gap-1 px-2 text-xs text-emerald-600 dark:text-emerald-400">
          <Check className="size-3.5" /> {t('skills.added')}
        </span>
      ) : (
        <Button size="sm" variant="secondary" className="shrink-0 rounded-full" tabIndex={-1}>
          <Plus /> {t('discover.add')}
        </Button>
      )}
    </div>
  );
}

/**
 * A catalog skill read whole before it is added: what it says, which ready-made bots bring it, and
 * the bots to turn it on for. One the person has already opens in the editor instead.
 */
function CatalogSkillDialog({ name, onClose }: { name: StarterSkill; onClose(): void }) {
  const t = useT();
  const qc = useQueryClient();
  const { data: catalog } = useStarterCatalog();
  const { data: skills = [] } = useSkills();
  const { data: bots = [] } = useBots();
  const [botIds, setBotIds] = useState<string[]>([]);
  const skill = catalog?.skills.find((k) => k.name === name);
  const have = skills.find((s) => s.name === name);
  const bringers = STARTER_IDS.filter((id) =>
    (STARTER_KITS[id].skills as readonly string[]).includes(name),
  ).map((id) => starterBot(id, t).name);
  const add = useMutation({
    mutationFn: () => api.addCatalogSkill(name, botIds),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['skills'] });
      toast.success(t('skills.addedTo', { name: skill?.title ?? name }));
      onClose();
    },
    onError: (e) => toast.error((e as Error).message),
  });
  if (have) return <SkillDialog skill={have} draft={null} onClose={onClose} />;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex max-h-[90vh] flex-col overflow-hidden rounded-3xl sm:max-w-2xl">
        <div className="flex items-start gap-3">
          <SkillMark name={name} size={44} />
          <div className="min-w-0 flex-1">
            <DialogTitle>{skill?.title ?? name}</DialogTitle>
            <DialogDescription className="mt-1">{skill?.description}</DialogDescription>
            {bringers.length > 0 && (
              <p className="mt-1 text-xs text-muted-foreground">
                {t('skills.comesWith', { bots: bringers.join(', ') })}
              </p>
            )}
          </div>
        </div>
        <DialogBody className="space-y-4">
          {skill && (
            <div className="rounded-2xl border bg-muted/30 px-4 py-3 text-sm">
              <Markdown text={skill.body} />
            </div>
          )}
          {bots.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-sm font-medium">{t('skills.chooseBots')}</div>
              <div className="divide-y rounded-2xl border">
                {bots.map((b) => (
                  <label key={b.id} className="flex items-center gap-3 px-3 py-2">
                    <BotAvatar
                      avatar={b.avatar}
                      material={b.material}
                      color={b.color}
                      seed={b.id}
                      size={24}
                    />
                    <span className="min-w-0 flex-1 truncate text-sm">{b.name}</span>
                    <Switch
                      checked={botIds.includes(b.id)}
                      onCheckedChange={(on) =>
                        setBotIds((ids) => (on ? [...ids, b.id] : ids.filter((x) => x !== b.id)))
                      }
                      aria-label={b.name}
                    />
                  </label>
                ))}
              </div>
            </div>
          )}
        </DialogBody>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" className="rounded-full" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button className="rounded-full" disabled={add.isPending || !skill} onClick={() => add.mutate()}>
            <Plus /> {t('discover.add')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
