import { ACP_AGENTS, EFFORTS, type AcpAgentModels, type Bot, type Effort, type Group } from '@leafbot/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ChevronDown, Cpu, Search, Settings2 } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useT } from '@/i18n';
import { api } from '@/lib/api';
import { splitPiModel } from '@/lib/new-bot';
import { isMine, isSpace } from '@/lib/places';
import { useClaudeModels, useGroups, useProviderModelInfo, useProviders, useSession } from '@/lib/queries';
import { useUi } from '@/lib/store';
import { cn } from '@/lib/utils';
import { AgentCatalog } from './AgentCatalog';
import { AgentToolBar } from './AgentToolBar';
import { connectionName } from './ProviderConnect';

/** The connection rows: Claude, a provider by its id, or a coding agent as `acp:<agent>`. */
const CLAUDE = '__claude__';
const AGENT = 'acp:';
/** Claude's own "default" row means "no model named", which an empty model says. */
const CLI_DEFAULT = 'default';
/** The effort select's value for the model's own default. */
const DEFAULT_EFFORT = '*';

type Patch = { engine?: Bot['engine']; model?: string; agentModel?: string; effort?: Effort | '' };

/** An agent's models, read by the server from a session it opens and closes; kept as long as it keeps them. */
const agentModelsQuery = (id: string) => ({
  queryKey: ['acp-models', id],
  queryFn: () => api.acpAgentModels(id),
  retry: false,
  staleTime: 10 * 60_000,
});

function connectionOf(bot: Bot): string {
  if (bot.engine === 'acp') return `${AGENT}${bot.model}`;
  if (bot.engine === 'pi') return splitPiModel(bot.model).provider;
  return CLAUDE;
}

/** What resumes a conversation: a session made by one engine, or by one coding agent, is its own. */
const sessionOf = (bot: Bot) => (bot.engine === 'acp' ? `${AGENT}${bot.model}` : bot.engine);

/** Whether people besides the owner may talk with the bot: shared with them, or kept in a space. */
function shared(bot: Bot, groups: readonly Group[]): boolean {
  const a = bot.access;
  const group = groups.find((g) => g.id === bot.groupId);
  return (!!a && (a.everyone !== 'none' || Object.keys(a.people).length > 0)) || (!!group && isSpace(group));
}

/**
 * The bot's connection, model and effort from the chat's header: the same fields as the bot's
 * settings, saved at once, for every conversation of the bot. Only someone who may change the bot
 * sees it, and on a shared bot only its owner: one person's quick change would otherwise change
 * the bot under everyone else. The coding agents are listed only for the owner on their own
 * computer, as the server allows only them.
 */
export function EngineSwitch({ bot }: { bot: Bot }) {
  const me = useSession().data?.user?.id;
  const { data: groups = [] } = useGroups();
  // An older server does not say the level; the server decides on the save.
  if (bot.yourLevel !== undefined && bot.yourLevel !== 'edit') return null;
  const isShared = shared(bot, groups);
  if (isShared && !isMine(bot, me)) return null;
  return <EngineMenu bot={bot} isShared={isShared} />;
}

/**
 * The menu itself. A shared bot is asked about before it moves to a coding agent, which runs here
 * outside the sandbox for everyone it is shared with and for its routines.
 */
function EngineMenu({ bot, isShared }: { bot: Bot; isShared: boolean }) {
  const t = useT();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [catalog, setCatalog] = useState(false);
  /** The agent the catalog opens on, for adding the bridge of a command-line agent found here. */
  const [viewed, setViewed] = useState(() => connectionOf(bot));
  const [query, setQuery] = useState('');
  const { data: providers = [] } = useProviders();
  const { data: claudeModels = [] } = useClaudeModels(open || bot.engine === 'claude');
  const { data: agents = [] } = useQuery({
    queryKey: ['acp-agents'],
    queryFn: api.acpAgents,
    retry: false,
    staleTime: 60_000,
    enabled: open || bot.engine === 'acp',
  });
  const viewedPi = viewed !== CLAUDE && !viewed.startsWith(AGENT) ? viewed : null;
  const botPi = bot.engine === 'pi' ? splitPiModel(bot.model) : null;
  const { data: piModels = [] } = useProviderModelInfo(open ? viewedPi : null);
  const { data: botPiModels = [] } = useProviderModelInfo(botPi?.provider ?? null);

  const claudeName = (value: string) =>
    value ? (claudeModels.find((m) => m.value === value)?.name ?? value) : t('engineSwitch.claudeDefault');
  const agentName = (id: string) => agents.find((a) => a.id === id)?.name ?? id;
  // Read only once the menu shows them: each reading starts the agent's tool.
  const viewedAgent = viewed.startsWith(AGENT) ? viewed.slice(AGENT.length) : null;
  /** A built-in agent run by the person's own tool, not one added from the registry. */
  const builtIn = (id: string) =>
    ACP_AGENTS.some((a) => a.id === id) && !agents.find((a) => a.id === id)?.added;
  const agentModels = useQuery({
    ...agentModelsQuery(viewedAgent ?? ''),
    enabled: open && !!viewedAgent,
  });
  // The same reading the tool bar under the models makes.
  const agentTool = useQuery({
    queryKey: ['acp-tool', viewedAgent ?? ''],
    queryFn: () => api.acpAgentTool(viewedAgent ?? ''),
    retry: false,
    staleTime: 60_000,
    enabled: open && !!viewedAgent && builtIn(viewedAgent),
  });
  const nameOf = (b: Bot): string => {
    if (b.engine === 'acp') {
      if (!b.agentModel) return agentName(b.model);
      const known = qc.getQueryData<AcpAgentModels>(['acp-models', b.model]);
      return known?.models.find((m) => m.value === b.agentModel)?.name ?? b.agentModel;
    }
    if (b.engine === 'pi') {
      const { model } = splitPiModel(b.model);
      return [...botPiModels, ...piModels].find((m) => m.id === model)?.name ?? model;
    }
    return b.model ? claudeName(b.model) : t('bot.engine.claude');
  };

  const save = useMutation({
    mutationFn: (patch: Patch) => api.updateBot(bot.id, patch),
    onSuccess: (saved, patch) => {
      qc.setQueryData<Bot[]>(['bots'], (old = []) => old.map((b) => (b.id === saved.id ? saved : b)));
      void qc.invalidateQueries({ queryKey: ['bots'] });
      // Another engine or agent cannot resume the conversation's session; the server starts anew.
      if (patch.engine !== undefined && sessionOf(saved) !== sessionOf(bot))
        toast.success(t('engineSwitch.newSession', { name: nameOf(saved) }));
    },
    onError: (e) => toast.error((e as Error).message),
  });

  // An agent that waited for a sign-in, or did not start, is asked again past what is kept.
  const reread = useMutation({
    mutationFn: (id: string) => api.acpAgentModels(id, true),
    onSuccess: (r, id) => qc.setQueryData(['acp-models', id], r),
    onError: (e) => toast.error((e as Error).message),
  });

  /** The levels the bot's current model takes; null when unknown, and every level is offered. */
  const efforts: readonly Effort[] | null =
    bot.engine === 'claude'
      ? (claudeModels.find((m) => m.value === (bot.model || CLI_DEFAULT))?.efforts ?? null)
      : bot.engine === 'pi'
        ? (botPiModels.find((m) => m.id === botPi?.model)?.efforts ?? null)
        : null;
  const effortOptions = efforts ?? EFFORTS;

  /**
   * Saves a model; an effort the new model does not take is left to the model. For a coding agent,
   * `agentModel` is one of its own models, empty for the one it starts with.
   */
  const pick = (engine: Bot['engine'], model: string, takes: readonly Effort[] | null, agentModel = '') => {
    const same = engine === bot.engine && model === bot.model;
    if (same && (engine !== 'acp' || agentModel === (bot.agentModel ?? ''))) return setOpen(false);
    if (engine === 'acp' && bot.engine !== 'acp' && isShared) {
      if (!window.confirm(t('engineSwitch.sharedAgent', { name: agentName(model) }))) return;
    }
    const keep = !bot.effort || !takes || takes.includes(bot.effort as Effort);
    save.mutate({
      ...(!same && { engine, model }),
      ...(engine === 'acp' && { agentModel }),
      ...(!keep && { effort: '' }),
    });
    setOpen(false);
  };

  const connections = providers.filter((p) => p.configured || p.id === botPi?.provider);
  const installed = agents.filter((a) => a.installed || `${AGENT}${a.id}` === connectionOf(bot));
  const q = query.trim().toLowerCase();
  const matches = (value: string, name?: string) =>
    !q || value.toLowerCase().includes(q) || !!name?.toLowerCase().includes(q);

  const rail: { id: string; label: string }[] = [
    { id: CLAUDE, label: t('bot.engine.claude') },
    ...connections.map((p) => ({ id: p.id, label: connectionName(p) })),
    ...installed.map((a) => ({ id: `${AGENT}${a.id}`, label: a.name })),
  ];
  const current = connectionOf(bot);

  let models: { value: string; name: string; efforts: readonly Effort[] | null }[] = [];
  if (viewed === CLAUDE) {
    const named = claudeModels.filter((m) => m.value !== CLI_DEFAULT);
    models = [
      {
        value: '',
        name: t('engineSwitch.claudeDefault'),
        efforts: claudeModels.find((m) => m.value === CLI_DEFAULT)?.efforts ?? null,
      },
      ...named.map((m) => ({ value: m.value, name: m.name || m.value, efforts: m.efforts })),
    ];
  } else if (viewedPi) {
    models = piModels.map((m) => ({ value: m.id, name: m.name, efforts: m.efforts ?? null }));
  }
  const shown = models.filter((m) => matches(m.value, m.name));
  const engineOf = (): Bot['engine'] => (viewed === CLAUDE ? 'claude' : 'pi');
  const refOf = (value: string) => (viewedPi ? `${viewedPi}/${value}` : value);
  const typed = query.trim();
  const offerTyped = !!viewedPi && !!typed && !models.some((m) => m.value === typed);
  const label = nameOf(bot);
  const listed = agentModels.data;
  /** The agent's model the bot runs on: its own choice, else the one the agent starts with. */
  const agentOn =
    viewedAgent && bot.engine === 'acp' && bot.model === viewedAgent
      ? bot.agentModel || listed?.current || null
      : null;
  // Models the person keeps out of the menu in the settings; the one in use and the default stay.
  const hiddenModels = new Set(agentTool.data?.hiddenModels ?? []);
  const agentList =
    listed?.state === 'ok'
      ? listed.models.filter(
          (m) =>
            matches(m.value, m.name) &&
            (!hiddenModels.has(m.value) || m.value === agentOn || m.value === listed.current),
        )
      : [];

  return (
    <>
      <Popover
        open={open}
        onOpenChange={(o) => {
          setOpen(o);
          if (o) {
            setViewed(connectionOf(bot));
            setQuery('');
          }
        }}
      >
        <Tooltip>
          <TooltipTrigger asChild>
            <PopoverTrigger asChild>
              <Button
                variant="ghost"
                className="wallpaper-chip h-9 max-w-52 gap-1 rounded-full px-3 @max-xl/chathead:px-2"
                aria-label={t('engineSwitch.open', { model: label })}
                data-engine-switch={bot.engine}
              >
                {/* In a narrow header the bot's name needs the room; the model shows as an icon. */}
                <Cpu className="hidden size-5 @max-xl/chathead:block" />
                <span className="truncate text-sm font-medium @max-xl/chathead:hidden">{label}</span>
                <ChevronDown className="size-4 shrink-0 text-muted-foreground @max-xl/chathead:hidden" />
              </Button>
            </PopoverTrigger>
          </TooltipTrigger>
          <TooltipContent>{t('engineSwitch.open', { model: label })}</TooltipContent>
        </Tooltip>
        <PopoverContent align="end" className="w-[30rem] max-w-[calc(100vw-2rem)] rounded-2xl p-0">
          <p className="border-b px-4 py-2.5 text-xs text-muted-foreground">{t('engineSwitch.note')}</p>
          <div className="flex h-64 min-h-0">
            <ul
              className="scroll-thin w-40 shrink-0 overflow-y-auto border-e p-1.5"
              aria-label={t('bot.connection')}
            >
              {rail.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    onClick={() => {
                      setViewed(c.id);
                      setQuery('');
                    }}
                    aria-current={c.id === viewed}
                    className={cn(
                      'flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-start text-sm',
                      c.id === viewed ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/60',
                    )}
                  >
                    <span className="min-w-0 flex-1 truncate">{c.label}</span>
                    {c.id === current && <span className="size-1.5 shrink-0 rounded-full bg-primary" />}
                  </button>
                </li>
              ))}
              {agents.some((a) => !a.installed && builtIn(a.id)) && (
                <li>
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      useUi.getState().openSettings('providers');
                    }}
                    className="flex w-full items-center rounded-xl px-2.5 py-1.5 text-start text-sm text-muted-foreground hover:bg-accent/60"
                  >
                    <span className="min-w-0 truncate">{t('engineSwitch.installAgent')}</span>
                  </button>
                </li>
              )}
            </ul>
            <div className="flex min-w-0 flex-1 flex-col">
              {viewedAgent && listed?.state === 'ok' ? (
                <>
                  <div className="relative border-b">
                    <Search className="pointer-events-none absolute top-1/2 start-3 size-4 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder={t('engineSwitch.search')}
                      aria-label={t('engineSwitch.search')}
                      spellCheck={false}
                      autoComplete="off"
                      className="h-10 rounded-none border-0 bg-transparent ps-9 shadow-none focus-visible:ring-0"
                    />
                  </div>
                  <ul className="scroll-thin min-h-0 flex-1 overflow-y-auto p-1.5" role="listbox">
                    {agentList.map((m, i) => {
                      const on = m.value === agentOn;
                      const heading = m.group && m.group !== agentList[i - 1]?.group ? m.group : null;
                      return (
                        <li key={m.value} role="option" aria-selected={on}>
                          {heading && (
                            <p className="px-2.5 pt-2 pb-1 text-xs text-muted-foreground">{heading}</p>
                          )}
                          <button
                            type="button"
                            title={m.description ?? undefined}
                            onClick={() => pick('acp', viewedAgent, null, m.value)}
                            className="flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-start text-sm hover:bg-accent/60"
                          >
                            <span className="min-w-0 truncate">{m.name}</span>
                            {m.value === listed.current && (
                              <span className="shrink-0 rounded-md bg-muted px-1.5 text-xs text-muted-foreground">
                                {t('engineSwitch.agentDefault')}
                              </span>
                            )}
                            <span className="flex-1" />
                            {on && <Check className="size-4 shrink-0 text-muted-foreground" />}
                          </button>
                        </li>
                      );
                    })}
                    {!agentList.length && (
                      <li className="px-2.5 py-1.5 text-xs text-muted-foreground">
                        {t('engineSwitch.noModels')}
                      </li>
                    )}
                  </ul>
                </>
              ) : viewedAgent ? (
                <div className="space-y-3 p-4 text-sm">
                  <p className="text-muted-foreground">
                    {agentModels.isPending
                      ? t('engineSwitch.agentReading', { name: agentName(viewedAgent) })
                      : listed?.state === 'login'
                        ? t(
                            builtIn(viewedAgent) ? 'engineSwitch.agentLoginHere' : 'engineSwitch.agentLogin',
                            {
                              name: agentName(viewedAgent),
                            },
                          )
                        : listed?.state === 'none'
                          ? t('bot.acpModel', { name: agentName(viewedAgent) })
                          : t('engineSwitch.agentFailed', { name: agentName(viewedAgent) })}
                  </p>
                  {(listed?.state === 'login' || listed?.state === 'failed' || agentModels.isError) && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="rounded-xl"
                      disabled={reread.isPending}
                      onClick={() => reread.mutate(viewedAgent)}
                    >
                      {t('engineSwitch.retry')}
                    </Button>
                  )}
                  {viewed === current ? (
                    <p className="flex items-center gap-1.5 font-medium">
                      <Check className="size-4" /> {t('engineSwitch.inUse')}
                    </p>
                  ) : (
                    <Button size="sm" className="rounded-xl" onClick={() => pick('acp', viewedAgent, null)}>
                      {t('engineSwitch.useAgent', { name: agentName(viewedAgent) })}
                    </Button>
                  )}
                </div>
              ) : (
                <>
                  <div className="relative border-b">
                    <Search className="pointer-events-none absolute top-1/2 start-3 size-4 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && offerTyped) pick('pi', refOf(typed), null);
                      }}
                      placeholder={t('engineSwitch.search')}
                      aria-label={t('engineSwitch.search')}
                      spellCheck={false}
                      autoComplete="off"
                      className="h-10 rounded-none border-0 bg-transparent ps-9 shadow-none focus-visible:ring-0"
                    />
                  </div>
                  <ul className="scroll-thin min-h-0 flex-1 overflow-y-auto p-1.5" role="listbox">
                    {shown.map((m) => {
                      const on = engineOf() === bot.engine && refOf(m.value) === bot.model;
                      return (
                        <li key={m.value || CLI_DEFAULT} role="option" aria-selected={on}>
                          <button
                            type="button"
                            onClick={() => pick(engineOf(), refOf(m.value), m.efforts)}
                            className="flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-start text-sm hover:bg-accent/60"
                          >
                            <span className="min-w-0 flex-1 truncate">{m.name}</span>
                            {on && <Check className="size-4 shrink-0 text-muted-foreground" />}
                          </button>
                        </li>
                      );
                    })}
                    {offerTyped && (
                      <li role="option" aria-selected={false}>
                        <button
                          type="button"
                          onClick={() => pick('pi', refOf(typed), null)}
                          className="flex w-full items-center rounded-xl px-2.5 py-1.5 text-start text-sm hover:bg-accent/60"
                        >
                          <span className="truncate">{t('engineSwitch.useTyped', { model: typed })}</span>
                        </button>
                      </li>
                    )}
                    {!shown.length && !offerTyped && (
                      <li className="px-2.5 py-1.5 text-xs text-muted-foreground">
                        {t('engineSwitch.noModels')}
                      </li>
                    )}
                  </ul>
                </>
              )}
              {viewedAgent && builtIn(viewedAgent) && (
                <AgentToolBar
                  id={viewedAgent}
                  name={agentName(viewedAgent)}
                  loginAsked={listed?.state === 'login'}
                />
              )}
            </div>
          </div>
          {effortOptions.length > 0 && (
            <div className="flex items-center justify-between gap-3 border-t px-4 py-2.5">
              <span className="text-sm text-muted-foreground">{t('engineSwitch.effort')}</span>
              <Select
                value={
                  bot.effort && effortOptions.includes(bot.effort as Effort) ? bot.effort : DEFAULT_EFFORT
                }
                onValueChange={(e) => save.mutate({ effort: e === DEFAULT_EFFORT ? '' : (e as Effort) })}
              >
                <SelectTrigger
                  className="h-8 w-auto max-w-64 rounded-xl"
                  aria-label={t('engineSwitch.effort')}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={DEFAULT_EFFORT}>
                    {t(bot.engine === 'claude' ? 'bot.effortDefault' : 'bot.effortModelDefault')}
                  </SelectItem>
                  {effortOptions.map((e) => (
                    <SelectItem key={e} value={e}>
                      {t(`effort.${e}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          <div className="flex items-center justify-between gap-2 border-t px-2 py-1.5">
            <Button
              variant="ghost"
              size="sm"
              className="gap-1.5 rounded-xl text-muted-foreground"
              onClick={() => {
                setOpen(false);
                useUi.getState().openBotPage({ mode: 'edit', botId: bot.id });
              }}
            >
              <Settings2 className="size-4" /> {t('engineSwitch.settings')}
            </Button>
            {agents.length > 0 && (
              <Button
                variant="ghost"
                size="sm"
                className="rounded-xl text-muted-foreground"
                onClick={() => {
                  setOpen(false);
                  setCatalog(true);
                }}
              >
                {t('agents.more')}
              </Button>
            )}
          </div>
        </PopoverContent>
      </Popover>
      {agents.length > 0 && <AgentCatalog open={catalog} onOpenChange={setCatalog} />}
    </>
  );
}
