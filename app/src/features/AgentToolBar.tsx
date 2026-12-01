import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { useT } from '@/i18n';
import { api } from '@/lib/api';
import { openAgentSettings } from './AgentSettings';

/** How often the tool is read again while it updates, or while a sign-in waits in the terminal. */
const POLL_MS = 3000;
/** How long a sign-in in the terminal is waited for before the bar stops reading. */
const SIGN_IN_WAIT_MS = 3 * 60_000;
/** How often the agent is asked again while it says it waits for a sign-in; each asking starts it. */
const LOGIN_POLL_MS = 10_000;

/**
 * One line under a built-in coding agent's models: its tool's version, a newer one with a way to
 * update, a way to sign in when the person is not, and its page in the settings for the rest.
 * Nothing shows for a tool that is not installed.
 * `loginAsked` is the agent's own word that it wants a sign-in: a login file can be there and its
 * sign-in still have run out, so the way to sign in shows then too.
 */
export function AgentToolBar({
  id,
  name,
  loginAsked = false,
}: {
  id: string;
  name: string;
  loginAsked?: boolean;
}) {
  const t = useT();
  const qc = useQueryClient();
  const [waitingSince, setWaitingSince] = useState<number | null>(null);
  const { data: tool } = useQuery({
    queryKey: ['acp-tool', id],
    queryFn: () => api.acpAgentTool(id),
    retry: false,
    staleTime: 60_000,
    refetchInterval: (q) =>
      q.state.data?.updating ||
      q.state.data?.signingIn ||
      (waitingSince !== null && Date.now() - waitingSince < SIGN_IN_WAIT_MS)
        ? POLL_MS
        : false,
  });

  // An update that ends, or a sign-in that lands, changes what the agent offers: its models are read anew.
  const was = useRef(tool);
  useEffect(() => {
    const before = was.current;
    was.current = tool;
    if (!before || !tool) return;
    const updated = before.updating && !tool.updating && !tool.updateError;
    const signedIn = before.signedIn === false && tool.signedIn === true;
    if (updated) toast.success(t('agentTool.updated', { name }));
    if (signedIn) setWaitingSince(null);
    if (updated || signedIn)
      void qc.fetchQuery({ queryKey: ['acp-models', id], queryFn: () => api.acpAgentModels(id, true) });
  }, [tool, id, name, qc, t]);

  // A sign-in the login file cannot tell of (one that ran out) is seen by asking the agent again.
  useEffect(() => {
    if (!loginAsked || waitingSince === null) return;
    const timer = setInterval(() => {
      if (Date.now() - waitingSince > SIGN_IN_WAIT_MS) return clearInterval(timer);
      void qc.fetchQuery({ queryKey: ['acp-models', id], queryFn: () => api.acpAgentModels(id, true) });
    }, LOGIN_POLL_MS);
    return () => clearInterval(timer);
  }, [loginAsked, waitingSince, id, qc]);

  const update = useMutation({
    mutationFn: () => api.updateAcpAgentTool(id),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['acp-tool', id] }),
    onError: (e) => toast.error((e as Error).message),
  });
  const signIn = useMutation({
    mutationFn: () => api.signInAcpAgentTool(id),
    onSuccess: (r) => {
      // A page in the browser, or a code to enter there: its page in the settings shows both.
      if (r.url && (!r.opened || r.code)) return openAgentSettings(id);
      if (r.url) toast.success(t('agentSettings.browserOpened'));
      else if (r.opened) toast.success(t('agentTool.signInOpened'));
      else toast(t('agentTool.signInRun', { command: r.command }));
      setWaitingSince(Date.now());
    },
    onError: (e) => toast.error((e as Error).message),
  });

  if (!tool) return null;
  const updating = !!tool.updating || update.isPending;
  const signedOut = tool.signedIn === false || loginAsked;
  return (
    <div className="space-y-1 border-t px-3 py-2 text-xs text-muted-foreground">
      <div className="flex min-h-6 flex-wrap items-center gap-x-2 gap-y-1">
        <span className="min-w-0 basis-full">
          {tool.version ? t('agentTool.version', { version: tool.version }) : name}
          {tool.latest && ` · ${t('agentTool.newer', { version: tool.latest })}`}
          {/* When the agent asked, the panel above already says it waits for a sign-in. */}
          {signedOut && !loginAsked && ` · ${t('agentTool.signedOut')}`}
          {tool.updateError && ` · ${t('settings.status.error')}`}
        </span>
        {signedOut && tool.signIn && (
          <Button size="xs" variant="outline" disabled={signIn.isPending} onClick={() => signIn.mutate()}>
            {t('agentSettings.connect')}
          </Button>
        )}
        {tool.update && (updating || tool.update.runs) && (
          <Button size="xs" disabled={updating} onClick={() => update.mutate()}>
            {updating && <Loader2 className="animate-spin" />}
            {updating ? t('agentTool.updating') : t('agentTool.update')}
          </Button>
        )}
        <Button size="xs" variant="ghost" onClick={() => openAgentSettings(id)}>
          {t('agentSettings.openSettings')}
        </Button>
      </div>
    </div>
  );
}
