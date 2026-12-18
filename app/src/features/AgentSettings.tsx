import { builtInOf, type AcpAgentSignIn, type AcpAgentToolEntry } from '@leafbot/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, Loader2, RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { useT } from '@/i18n';
import { api } from '@/lib/api';
import { settingsMatch } from '@/lib/settingsMatch';
import { useUi } from '@/lib/store';
import { cn } from '@/lib/utils';
import { Heading, ListRow, Mark, PageHead, Status, type Health } from './SettingsList';
import { Card, Row } from './SettingsPage';
import { AiAccounts } from './AiAccounts';
import { CODEX_PLAN } from './ProviderConnect';

/**
 * The coding agents in the settings: one line each in the providers' list, and a page per agent
 * with its sign-in, its program (installed, updated or checked from here) and its models. The model
 * menu in a chat stays short and sends the person here for anything more.
 */

/** The settings view of one agent's page: `agent:codex`. */
export const AGENT_VIEW = 'agent:';

/** How often the agents are read again while one installs, updates or waits for a sign-in. */
const POLL_MS = 3000;
/** How long a sign-in in a terminal is waited for; the terminal cannot tell when it ends. */
const SIGN_IN_WAIT_MS = 3 * 60_000;

/** Opens an agent's page in the settings, from anywhere in the app. */
export const openAgentSettings = (id: string) =>
  useUi.getState().openSettings('providers', false, `${AGENT_VIEW}${id}`);

/**
 * The plan an agent runs on, by the plan's own name: people look for "ChatGPT", not for Codex, so
 * the agent's line names it and a search for it finds the agent.
 */
export const agentPlan = (id: string): string | null => (id === CODEX_PLAN.provider ? CODEX_PLAN.name : null);

const busy = (e: AcpAgentToolEntry) => !!(e.installing || e.tool?.updating || e.tool?.signingIn);

/**
 * Every built-in agent with its program on this computer; an error where the server runs elsewhere
 * or for someone other than its owner, and the settings then show no agents.
 */
export function useAgentTools(enabled = true) {
  const [waitingSince, setWaitingSince] = useState<number | null>(null);
  const q = useQuery({
    queryKey: ['agent-tools'],
    queryFn: api.agentTools,
    retry: false,
    staleTime: 30_000,
    enabled,
    refetchInterval: (query) =>
      query.state.data?.some(busy) || (waitingSince !== null && Date.now() - waitingSince < SIGN_IN_WAIT_MS)
        ? POLL_MS
        : false,
  });
  return { ...q, waitForSignIn: () => setWaitingSince(Date.now()) };
}

/** After anything changes an agent: its line here, its bar in the chat menu, and what it offers. */
function useRefresh() {
  const qc = useQueryClient();
  return (id: string, models = false) => {
    void qc.invalidateQueries({ queryKey: ['agent-tools'] });
    void qc.invalidateQueries({ queryKey: ['acp-tool', id] });
    void qc.invalidateQueries({ queryKey: ['acp-agents'] });
    if (models)
      void qc.fetchQuery({ queryKey: ['acp-models', id], queryFn: () => api.acpAgentModels(id, true) });
  };
}

function health(e: AcpAgentToolEntry): Health | null {
  if (e.installError || e.tool?.updateError || e.tool?.signInError) return 'error';
  // An install says so on its own button; this word is about connecting.
  if (e.tool?.signingIn) return 'pending';
  if (!e.tool) return null;
  if (e.tool.signedIn === false) return 'off';
  return e.tool.signedIn ? 'ok' : null;
}

/** Who is signed in, in a few words. */
function useAccount() {
  const t = useT();
  return (e: AcpAgentToolEntry) =>
    e.tool?.account === 'apiKey' ? t('agentSettings.apiKey') : (e.tool?.account ?? null);
}

// ─── The list ────────────────────────────────────────────────────────────────

export function AgentSection({ find, onOpen }: { find: string; onOpen(view: string): void }) {
  const t = useT();
  const { data: entries } = useAgentTools();
  const account = useAccount();
  if (!entries?.length) return null;
  const shown = entries.filter((e) => settingsMatch(find, `${e.name} ${e.id} ${agentPlan(e.id) ?? ''}`));
  if (!shown.length) return null;
  return (
    <section className="mb-6">
      <Heading title={t('agentSettings.title')} />
      <div className="divide-y rounded-2xl border bg-card/50">
        {shown.map((e) => {
          const h = health(e);
          return (
            <ListRow
              key={e.id}
              name={e.name}
              mark={<Mark name={e.name} />}
              status={h && <Status health={h} />}
              detail={
                e.tool
                  ? [
                      agentPlan(e.id) && t('agentSettings.plan', { plan: agentPlan(e.id)! }),
                      e.tool.version && t('agentTool.version', { version: e.tool.version }),
                      account(e),
                      e.tool.latest && t('agentTool.newer', { version: e.tool.latest }),
                      e.hidden && t('agentSettings.hidden'),
                    ]
                  : [
                      agentPlan(e.id) && t('agentSettings.plan', { plan: agentPlan(e.id)! }),
                      e.installing ? t('agentSettings.installing') : t('agentSettings.notInstalled'),
                    ]
              }
              onOpen={() => onOpen(`${AGENT_VIEW}${e.id}`)}
            />
          );
        })}
      </div>
    </section>
  );
}

// ─── One agent's page ────────────────────────────────────────────────────────

export function AgentPage({ id }: { id: string }) {
  const t = useT();
  const { data: entries, waitForSignIn } = useAgentTools();
  const e = entries?.find((x) => x.id === id);
  const account = useAccount();
  const refresh = useRefresh();

  // An install, an update or a sign-in that ends changes what the agent offers in the chats.
  const was = useRef(e);
  useEffect(() => {
    const before = was.current;
    was.current = e;
    if (!before || !e) return;
    const installed = before.installing && !e.installing && !e.installError && !!e.tool;
    const updated = before.tool?.updating && !e.tool?.updating && !e.tool?.updateError;
    const signedIn = before.tool?.signedIn !== true && e.tool?.signedIn === true;
    if (installed) toast.success(t('agentSettings.installed', { name: e.name }));
    if (updated) toast.success(t('agentTool.updated', { name: e.name }));
    if (installed || updated || signedIn) refresh(id, true);
  }, [e, id, refresh, t]);

  if (!e) return null;
  const h = health(e);
  return (
    <>
      <PageHead
        name={e.name}
        mark={<Mark name={e.name} large />}
        status={h && <Status health={h} />}
        line={[
          agentPlan(e.id) && t('agentSettings.plan', { plan: agentPlan(e.id)! }),
          ...(e.tool
            ? [e.tool.version && t('agentTool.version', { version: e.tool.version }), account(e)]
            : [t('agentSettings.notInstalled')]),
        ]
          .filter(Boolean)
          .join(' · ')}
      />
      {e.tool && <Connection entry={e} onTerminal={waitForSignIn} />}
      {/* More ChatGPT plans beside the one Codex is signed in to, each chosen by the bots it carries. */}
      {e.id === 'codex' && e.tool && <AiAccounts provider="codex" />}
      <Program entry={e} />
      {e.tool && <Use entry={e} />}
      {e.tool && e.tool.signedIn !== false && <Models entry={e} />}
    </>
  );
}

function Connection({ entry: e, onTerminal }: { entry: AcpAgentToolEntry; onTerminal(): void }) {
  const t = useT();
  const refresh = useRefresh();
  const tool = e.tool!;
  const signIn = useMutation({
    mutationFn: () => api.signInAcpAgentTool(e.id),
    onSuccess: (r: AcpAgentSignIn) => {
      if (r.url) {
        if (r.opened) toast.success(t('agentSettings.browserOpened'));
      } else {
        toast(r.opened ? t('agentTool.signInOpened') : t('agentTool.signInRun', { command: r.command }));
        onTerminal();
      }
      refresh(e.id);
    },
    onError: (err) => toast.error((err as Error).message),
  });
  const cancel = useMutation({
    mutationFn: () => api.cancelSignInAcpAgentTool(e.id),
    onSettled: () => refresh(e.id),
  });
  const signOut = useMutation({
    mutationFn: () => api.signOutAcpAgentTool(e.id),
    onSuccess: () => refresh(e.id, true),
    onError: (err) => toast.error((err as Error).message),
  });
  // A sign-in whose page ends with a code: the person pastes it here.
  const [code, setCode] = useState('');
  const submit = useMutation({
    mutationFn: () => api.submitSignInCodeAcpAgentTool(e.id, code),
    onSuccess: () => {
      setCode('');
      toast(t('agentSettings.codeSent'));
      refresh(e.id);
    },
    onError: (err) => toast.error((err as Error).message),
  });

  const waiting = tool.signingIn;
  const label = waiting
    ? t('agentSettings.signingIn')
    : tool.signedIn
      ? tool.account && tool.account !== 'apiKey'
        ? tool.account
        : t('agentSettings.signedIn')
      : tool.signedIn === false
        ? t('agentTool.signedOut')
        : t('agentSettings.signInUnknown');
  return (
    <Card title={t('providers.signInSection')}>
      <Row
        label={label}
        hint={
          waiting?.code
            ? t('agentSettings.enterCode', { code: waiting.code })
            : waiting?.paste
              ? t('agentSettings.pasteHint')
              : undefined
        }
      >
        {waiting ? (
          <div className="flex gap-2">
            <Button asChild variant="secondary" size="sm" className="rounded-xl">
              <a href={waiting.url} target="_blank" rel="noreferrer">
                <ExternalLink /> {t('agentSettings.openPage')}
              </a>
            </Button>
            <Button variant="ghost" size="sm" className="rounded-xl" onClick={() => cancel.mutate()}>
              {t('common.cancel')}
            </Button>
          </div>
        ) : tool.signedIn ? (
          tool.signOut && (
            <Button
              variant="secondary"
              size="sm"
              className="rounded-xl"
              disabled={signOut.isPending}
              onClick={() => {
                if (window.confirm(t('agentSettings.signOutConfirm', { name: e.name }))) signOut.mutate();
              }}
            >
              {t('agentSettings.signOut')}
            </Button>
          )
        ) : (
          tool.signIn && (
            <Button
              size="sm"
              className="rounded-xl"
              disabled={signIn.isPending}
              onClick={() => signIn.mutate()}
            >
              {signIn.isPending && <Loader2 className="animate-spin" />}
              {t('agentSettings.connect')}
            </Button>
          )
        )}
      </Row>
      {waiting?.paste && (
        <form
          className="flex gap-2 px-4 py-3"
          onSubmit={(ev) => {
            ev.preventDefault();
            if (code.trim()) submit.mutate();
          }}
        >
          <Input
            value={code}
            onChange={(ev) => setCode(ev.target.value)}
            placeholder={t('agentSettings.pasteCode')}
            aria-label={t('agentSettings.pasteCode')}
            autoComplete="off"
            spellCheck={false}
            className="h-8 rounded-xl text-xs"
          />
          <Button type="submit" size="sm" className="rounded-xl" disabled={!code.trim() || submit.isPending}>
            {submit.isPending && <Loader2 className="animate-spin" />}
            {t('agentSettings.sendCode')}
          </Button>
        </form>
      )}
      {tool.signInError && <p className="px-4 py-3 text-xs text-destructive">{tool.signInError}</p>}
    </Card>
  );
}

function Program({ entry: e }: { entry: AcpAgentToolEntry }) {
  const t = useT();
  const qc = useQueryClient();
  const refresh = useRefresh();
  const { data: agents = [] } = useQuery({
    queryKey: ['acp-agents'],
    queryFn: api.acpAgents,
    retry: false,
    staleTime: 60_000,
  });
  // A bridge to the same tool added from the registry earlier (`codex-acp`), now a second way to it.
  const bridge = agents.find((a) => a.added && a.id !== e.id && builtInOf(a.id) === e.id);
  const onError = (err: unknown) => toast.error((err as Error).message);
  const install = useMutation({
    mutationFn: () => api.installAcpAgentTool(e.id),
    onSuccess: () => refresh(e.id),
    onError,
  });
  const update = useMutation({
    mutationFn: () => api.updateAcpAgentTool(e.id),
    onSuccess: () => refresh(e.id),
    onError,
  });
  const check = useMutation({
    mutationFn: () => api.checkAcpAgentTool(e.id),
    onSuccess: (tool) => {
      if (tool && !tool.latest) toast.success(t('agentSettings.upToDate'));
      refresh(e.id);
    },
    onError,
  });
  const removeBridge = useMutation({
    mutationFn: (id: string) => api.removeAcpAgent(id),
    onSuccess: () => {
      toast.success(t('agentSettings.bridgeRemoved'));
      refresh(e.id, true);
      // Its bots now run on this agent.
      void qc.invalidateQueries({ queryKey: ['bots'] });
    },
    onError,
  });

  const tool = e.tool;
  const installing = !!e.installing || install.isPending;
  const updating = !!tool?.updating || update.isPending;
  return (
    <Card title={t('agentSettings.program')}>
      {tool ? (
        <Row
          label={tool.version ? t('agentTool.version', { version: tool.version }) : e.name}
          hint={tool.own ? t('agentSettings.own') : tool.path}
        >
          <div className="flex flex-wrap gap-2">
            <Button
              variant="ghost"
              size="sm"
              className="rounded-xl"
              disabled={check.isPending || updating}
              onClick={() => check.mutate()}
            >
              <RefreshCw className={cn(check.isPending && 'animate-spin')} /> {t('agentSettings.check')}
            </Button>
            {tool.update && (updating || tool.update.runs) && (
              <Button size="sm" className="rounded-xl" disabled={updating} onClick={() => update.mutate()}>
                {updating && <Loader2 className="animate-spin" />}
                {updating
                  ? t('agentTool.updating')
                  : `${t('agentTool.update')}${tool.latest ? ` · ${tool.latest}` : ''}`}
              </Button>
            )}
          </div>
        </Row>
      ) : (
        <Row label={e.install?.runs ? t('agentSettings.installHint') : t('agentSettings.installManual')}>
          {e.install?.runs && (
            <Button size="sm" className="rounded-xl" disabled={installing} onClick={() => install.mutate()}>
              {installing && <Loader2 className="animate-spin" />}
              {installing ? t('agentSettings.installing') : t('agentSettings.install')}
            </Button>
          )}
        </Row>
      )}
      {tool?.update && !tool.update.runs && (
        <p className="px-4 py-3 text-xs text-muted-foreground select-all">
          {t('agentTool.runUpdate', { command: tool.update.command })}
        </p>
      )}
      {(e.installError || tool?.updateError) && (
        <p className="line-clamp-3 px-4 py-3 text-xs text-destructive">
          {e.installError || tool?.updateError}
        </p>
      )}
      {bridge && (
        <Row
          label={t('agentSettings.bridge', { name: bridge.name })}
          hint={tool ? t('agentSettings.bridgeHint') : t('agentSettings.bridgeNeedsTool')}
        >
          <Button
            variant="secondary"
            size="sm"
            className="rounded-xl"
            disabled={!tool || removeBridge.isPending}
            onClick={() => removeBridge.mutate(bridge.id)}
          >
            {t('agentSettings.removeBridge')}
          </Button>
        </Row>
      )}
    </Card>
  );
}

function Use({ entry: e }: { entry: AcpAgentToolEntry }) {
  const t = useT();
  const refresh = useRefresh();
  const hide = useMutation({
    mutationFn: (hidden: boolean) => api.hideAcpAgent(e.id, hidden),
    onSettled: () => refresh(e.id),
    onError: (err) => toast.error((err as Error).message),
  });
  return (
    <Card>
      <Row label={t('agentSettings.use')}>
        <Switch
          checked={hide.isPending ? !hide.variables : !e.hidden}
          disabled={hide.isPending}
          onCheckedChange={(on) => hide.mutate(!on)}
          aria-label={t('agentSettings.use')}
        />
      </Row>
    </Card>
  );
}

/** The agent's models, each shown in the chat menu or kept out of it. Reading them starts the agent. */
function Models({ entry: e }: { entry: AcpAgentToolEntry }) {
  const t = useT();
  const qc = useQueryClient();
  const { data, isPending } = useQuery({
    queryKey: ['acp-models', e.id],
    queryFn: () => api.acpAgentModels(e.id),
    retry: false,
    staleTime: 10 * 60_000,
  });
  const hidden = new Set(e.tool?.hiddenModels ?? []);
  const toggle = useMutation({
    mutationFn: ({ model, hide }: { model: string; hide: boolean }) =>
      api.hideAcpAgentModel(e.id, model, hide),
    onSuccess: ({ hiddenModels }) => {
      qc.setQueryData<AcpAgentToolEntry[]>(['agent-tools'], (old) =>
        old?.map((x) => (x.id === e.id && x.tool ? { ...x, tool: { ...x.tool, hiddenModels } } : x)),
      );
      void qc.invalidateQueries({ queryKey: ['acp-tool', e.id] });
    },
    onError: (err) => toast.error((err as Error).message),
  });
  const list = data?.state === 'ok' ? data.models : [];
  return (
    <section className="mb-6">
      <Heading title={list.length ? `${t('providers.models')} · ${list.length}` : t('providers.models')} />
      {isPending ? (
        <Loader2 className="ms-1 size-4 animate-spin text-muted-foreground" />
      ) : !list.length ? (
        <p className="px-1 text-sm text-muted-foreground">
          {data?.state === 'login' ? t('agentSettings.modelsLater') : t('agentSettings.modelsNone')}
        </p>
      ) : (
        <div className="scroll-thin max-h-[32rem] divide-y overflow-y-auto rounded-2xl border bg-card/50">
          {list.map((m) => {
            const pending = toggle.isPending && toggle.variables.model === m.value;
            const shown = pending ? !toggle.variables.hide : !hidden.has(m.value);
            return (
              <div key={m.value} className="flex items-center gap-3 px-4 py-2.5">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm">{m.name}</span>
                  {m.name !== m.value && (
                    <span className="block truncate text-xs text-muted-foreground">{m.value}</span>
                  )}
                </span>
                <Switch
                  checked={shown}
                  disabled={toggle.isPending}
                  onCheckedChange={(on) => toggle.mutate({ model: m.value, hide: !on })}
                  aria-label={m.name}
                />
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
