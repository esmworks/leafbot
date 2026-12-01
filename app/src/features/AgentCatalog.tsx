import { builtInOf, type AcpCatalogAgent } from '@leafbot/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleCheck, Loader2, RefreshCw, ShieldAlert } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { useT } from '@/i18n';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';

/** How often the list is read again while an install runs. */
const POLL_MS = 1500;

/** The agent's own picture, fetched through this server; nothing shows while it loads or when there is none. */
function AgentIcon({ id }: { id: string }) {
  const { data } = useQuery({
    queryKey: ['acp-agent-icon', id],
    queryFn: () => api.acpAgentIcon(id),
    retry: false,
    staleTime: Infinity,
  });
  return (
    <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-secondary">
      {data && (
        <img
          alt=""
          className="size-5"
          src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(data.svg)}`}
        />
      )}
    </span>
  );
}

/**
 * The coding agents of the public ACP registry that run on this computer: what each is, its
 * version and license, and a way to add it, update it or take it off. An install runs on the
 * server in the background, one at a time; this page reads its progress.
 */
export function AgentCatalog({
  open,
  onOpenChange,
  focus = null,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  /** An agent to show first and marked, when the catalog opens for adding that one. */
  focus?: string | null;
}) {
  const t = useT();
  const qc = useQueryClient();
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: ['acp-catalog'],
    queryFn: () => api.acpCatalog(),
    enabled: open,
    retry: false,
    refetchInterval: (q) =>
      q.state.data?.install?.status === 'running' || q.state.data?.checking ? POLL_MS : false,
  });
  const install = data?.install ?? null;
  // The agents a bot may pick change when an install ends.
  const seen = useRef<string | null>(null);
  useEffect(() => {
    if (!install || install.status === 'running') return;
    const mark = `${install.id}@${install.version}:${install.status}`;
    if (seen.current === mark) return;
    seen.current = mark;
    void qc.invalidateQueries({ queryKey: ['acp-agents'] });
  }, [install, qc]);

  const add = useMutation({
    mutationFn: (id: string) => api.installAcpAgent(id),
    onSuccess: () => void refetch(),
    onError: (e) => toast.error((e as Error).message),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.removeAcpAgent(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['acp-agents'] });
      void refetch();
    },
    onError: (e) => toast.error((e as Error).message),
  });
  // A built-in agent found on the computer is hidden from what bots may pick, or shown again.
  const hide = useMutation({
    mutationFn: ({ id, hidden }: { id: string; hidden: boolean }) => api.hideAcpAgent(id, hidden),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['acp-agents'] });
      void refetch();
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const refresh = useMutation({
    mutationFn: () => api.acpCatalog(true),
    onSuccess: (d) => qc.setQueryData(['acp-catalog'], d),
    onError: (e) => toast.error((e as Error).message),
  });
  const check = useMutation({
    mutationFn: () => api.checkAcpAgentUpdates(),
    onSuccess: () => void refetch(),
    onError: (e) => toast.error((e as Error).message),
  });
  const checking = !!data?.checking || check.isPending;
  const hasAdded = !!data?.agents.some((a) => a.addedVersion);
  const busy = install?.status === 'running' || add.isPending || remove.isPending;

  const row = (a: AcpCatalogAgent) => {
    const mine = install?.id === a.id ? install : null;
    const running = mine?.status === 'running';
    const update = !!a.addedVersion && a.addedVersion !== a.version;
    return (
      <li
        key={a.id}
        className={cn(
          'flex flex-wrap items-start gap-x-3 gap-y-2 px-4 py-3',
          a.id === focus && 'bg-accent/50',
        )}
      >
        {a.hasIcon ? <AgentIcon id={a.id} /> : <span className="size-9 shrink-0" />}
        <div className="min-w-48 flex-1">
          {/* The details stay one hover away: the list reads as names and what each does. */}
          <div
            className="flex flex-wrap items-baseline gap-x-2"
            title={[
              t('agents.version', { version: a.addedVersion ?? a.version }),
              a.license ? t('agents.license', { license: a.license }) : null,
              t(`agents.how.${a.how}`),
              a.addedVersion && a.update
                ? t('agents.checkedAt', { time: new Date(a.update.checkedAt).toLocaleString() })
                : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          >
            <span className="text-sm font-medium">{a.name}</span>
            {a.addedVersion && !update && (
              <span className="flex items-center gap-1 text-xs text-muted-foreground">
                <CircleCheck className="size-3.5 text-emerald-600 dark:text-emerald-400" />
                {t('agents.added')}
              </span>
            )}
          </div>
          {a.description && (
            <p className="line-clamp-1 text-xs text-muted-foreground" title={a.description}>
              {a.description}
            </p>
          )}
          {a.needs && (
            <p className="mt-1 text-xs text-amber-500">
              {t(a.needs === 'npm' ? 'agents.needsNpm' : 'agents.needsUv')}
            </p>
          )}
          {a.how === 'binary' && !a.checksummed && (
            <p className="mt-1 flex items-center gap-1 text-xs text-amber-500">
              <ShieldAlert className="size-3.5 shrink-0" />
              {t('agents.unchecked')}
            </p>
          )}
          {running && (
            <p className="mt-1 flex items-center gap-1 text-xs text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" />
              {t(`agents.step.${mine.step}`)}
            </p>
          )}
          {mine?.status === 'failed' && mine.error && (
            <p className="mt-1 text-xs text-destructive">{mine.error}</p>
          )}
          {a.addedVersion && a.update && (
            <div className="mt-1 space-y-0.5 text-xs text-muted-foreground">
              {a.update.updatedTo && <p>{t('agents.updatedTo', { version: a.update.updatedTo })}</p>}
              {a.update.waitingFor && <p>{t('agents.waitingFor', { version: a.update.waitingFor })}</p>}
              {a.update.error && <p className="text-destructive">{a.update.error}</p>}
            </div>
          )}
        </div>
        <div className="ms-auto flex items-center gap-2">
          {a.addedVersion && (
            <Button
              size="sm"
              variant="ghost"
              className="rounded-full"
              disabled={busy}
              onClick={() => remove.mutate(a.id)}
            >
              {t('common.remove')}
            </Button>
          )}
          {a.onComputer && !a.addedVersion && (
            <>
              <span className="flex items-center gap-1 text-xs text-muted-foreground">
                <CircleCheck className="size-3.5 text-emerald-600 dark:text-emerald-400" />
                {a.hidden ? t('agents.hidden') : t('agents.onComputer')}
              </span>
              {builtInOf(a.id) && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="rounded-full"
                  disabled={hide.isPending}
                  onClick={() => hide.mutate({ id: builtInOf(a.id)!, hidden: !a.hidden })}
                >
                  {a.hidden ? t('agents.show') : t('agents.hide')}
                </Button>
              )}
            </>
          )}
          {((!a.addedVersion && !a.onComputer) || update) && (
            <Button
              size="sm"
              className="rounded-full"
              disabled={busy || !!a.needs}
              onClick={() => add.mutate(a.id)}
            >
              {running ? <Loader2 className="animate-spin" /> : null}
              {update ? t('agents.update', { version: a.version }) : t('agents.add')}
            </Button>
          )}
        </div>
      </li>
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85vh] flex-col gap-3 rounded-3xl p-5 sm:max-w-2xl">
        <div>
          <DialogTitle className="text-base">{t('agents.title')}</DialogTitle>
          <DialogDescription className="mt-1 text-sm">{t('agents.intro')}</DialogDescription>
        </div>
        {data?.stale && <p className="text-xs text-amber-500">{t('agents.stale')}</p>}
        {error && <p className="text-xs text-destructive">{(error as Error).message}</p>}
        <div className="min-h-0 flex-1 overflow-y-auto rounded-2xl border">
          {data ? (
            data.agents.length ? (
              <ul className="divide-y">
                {[...data.agents].sort((a, b) => Number(b.id === focus) - Number(a.id === focus)).map(row)}
              </ul>
            ) : (
              <p className="p-4 text-sm text-muted-foreground">{t('agents.empty')}</p>
            )
          ) : (
            !error && (
              <div className="flex justify-center p-6">
                <Loader2 className="size-5 animate-spin text-muted-foreground" />
              </div>
            )
          )}
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <div className="flex gap-2">
            {hasAdded && (
              <Button
                size="sm"
                variant="secondary"
                className="rounded-full"
                disabled={checking || busy}
                onClick={() => check.mutate()}
              >
                {checking ? <Loader2 className="animate-spin" /> : null}
                {checking ? t('agents.checking') : t('agents.checkUpdates')}
              </Button>
            )}
            <Button
              size="sm"
              variant="secondary"
              className="rounded-full"
              disabled={isFetching || refresh.isPending}
              onClick={() => refresh.mutate()}
            >
              <RefreshCw className={isFetching || refresh.isPending ? 'animate-spin' : undefined} />
              {t('agents.refresh')}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
