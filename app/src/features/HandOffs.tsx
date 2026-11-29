import type { Bot, Message } from '@leafbot/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Square } from 'lucide-react';
import { createContext } from 'react';
import { toast } from 'sonner';
import { BotAvatar } from '@/components/BotAvatar';
import { useT } from '@/i18n';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';

/**
 * Which hand-off's exchange the person asked to see from the row over the message box: its line
 * in the conversation opens and comes into view. `n` changes on every ask, so asking again after
 * closing it opens it again.
 */
export interface HandOffAsk {
  jobId: string;
  n: number;
}
export const HandOffOpener = createContext<HandOffAsk | null>(null);

/** What a hand-off line in the asking conversation carries. */
export interface HandOffProps {
  jobId?: string;
  peerBotId?: string;
  count?: number;
  replied?: boolean;
}

/**
 * The hand-offs of this conversation whose bot is still working on them, oldest first. A line is
 * marked replied once its bot's turn for it has ended, stopped or not.
 */
export function runningHandOffs(messages: Message[]): Message[] {
  return messages.filter((m) => {
    if (m.role !== 'marker') return false;
    const p = m.props as HandOffProps;
    return !!p.jobId && !p.replied;
  });
}

/**
 * Stops one hand-off and what it started, leaving the conversation that made it as it is. Once
 * sent it stays shown as stopping until the line says the other bot's turn has ended.
 */
export function useStopHandOff(jobId: string | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.stopJob(jobId!),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['job', jobId] }),
    onError: (e) => toast.error((e as Error).message),
  });
}

/** The round Stop next to a hand-off, on its line and in the row over the message box. */
export function StopHandOff({ jobId, name, className }: { jobId: string; name: string; className?: string }) {
  const t = useT();
  const stop = useStopHandOff(jobId);
  const label = t('chat.stopHandOff', { name });
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={stop.isPending || stop.isSuccess}
      onClick={(e) => {
        e.stopPropagation();
        stop.mutate();
      }}
      className={cn(
        'flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50',
        className,
      )}
    >
      <Square className="size-3 fill-current" />
    </button>
  );
}

/**
 * The hand-offs still at work from this conversation, over the message box: the bot that asked is
 * usually idle while the other works, so this is where the person sees them and stops one.
 */
export function HandOffsBar({
  messages,
  bots,
  onOpen,
}: {
  messages: Message[];
  bots: Map<string, Bot>;
  onOpen: (jobId: string) => void;
}) {
  const t = useT();
  const running = runningHandOffs(messages);
  if (!running.length) return null;
  return (
    <section
      aria-label={t('chat.handOffs')}
      className="mx-auto w-full max-w-(--chat-width) px-3 pb-2 sm:px-6"
    >
      <div className="flex flex-col rounded-2xl border bg-muted/60 py-1 text-sm">
        {running.map((m) => {
          const p = m.props as HandOffProps;
          const from = bots.get(m.author.slice(4));
          const to = p.peerBotId ? bots.get(p.peerBotId) : undefined;
          const toName = to?.name ?? t('common.bot');
          return (
            <div key={m.id} className="flex items-center gap-2 px-2">
              <button
                type="button"
                onClick={() => onOpen(p.jobId!)}
                aria-label={t('chat.openHandOff', { name: toName })}
                className="flex min-w-0 flex-1 items-center gap-2 rounded-xl px-1 py-1 text-start text-muted-foreground transition-colors hover:text-foreground"
              >
                {to ? (
                  <BotAvatar
                    avatar={to.avatar}
                    material={to.material}
                    color={to.color}
                    seed={to.id}
                    size={18}
                  />
                ) : null}
                <span className="truncate">
                  {t('chat.handOffWorking', { from: from?.name ?? t('common.bot'), to: toName })}
                </span>
                <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-emerald-500" />
              </button>
              <StopHandOff jobId={p.jobId!} name={toName} />
            </div>
          );
        })}
      </div>
    </section>
  );
}
