import type { Bot, TaughtStep, TeachBlocker, TeachWhere } from '@leafbot/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Circle, FileText, GraduationCap } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useT } from '@/i18n';
import { api } from '@/lib/api';
import { useUi } from '@/lib/store';
import { cn } from '@/lib/utils';
import { usePersonComputer } from './PersonComputer';
import { TeachFromFiles } from './TeachFromFiles';

/**
 * Teaching a task by showing it: the person names the result, does the task in the bot's browser
 * (or in any app on their own computer, where there is one for the bots) while it records, and gets
 * the steps back as a skill to look over and save for the bot. What is typed into a password field
 * is never recorded. On the computer the steps show as they are recorded, so the person sees what
 * is being kept.
 *
 * In the side panel it opens in place from its own button. In the large browser view the browser's
 * menu opens it, as a thin strip over the page: one row to ask, one row while it records.
 */
export function TeachTask({
  bot,
  strip,
}: {
  bot: Bot;
  /** Shown as a strip, opened from outside; nothing shows while it is neither asking nor recording. */
  strip?: { asking: boolean; onAsking(asking: boolean): void };
}) {
  const t = useT();
  const qc = useQueryClient();
  const [goal, setGoal] = useState('');
  const [ownAsking, setOwnAsking] = useState(false);
  const asking = strip ? strip.asking : ownAsking;
  const setAsking = strip ? strip.onAsking : setOwnAsking;
  const goalBox = useRef<HTMLInputElement>(null);
  // Opened from a menu, which hands the focus back to its own button as it closes: the field takes
  // it once the menu is gone, so the person can write the goal straight away.
  useEffect(() => {
    if (!strip || !asking) return;
    const id = setTimeout(() => goalBox.current?.focus(), 50);
    return () => clearTimeout(id);
  }, [strip, asking]);
  const [picked, setWhere] = useState<TeachWhere>('browser');
  const computer = usePersonComputer().data;
  // A computer that went away since it was picked leaves the browser.
  const where: TeachWhere = computer?.available ? picked : 'browser';
  const { data } = useQuery({
    queryKey: ['teach', bot.id],
    queryFn: () => api.teachStatus(bot.id),
    refetchInterval: (q) => (q.state.data?.steps != null ? 1500 : false),
  });
  const steps = data?.steps ?? null;
  const [draft, setDraft] = useState<Draft | null>(null);
  const [fromFiles, setFromFiles] = useState(false);
  // A recording that vanished without Finish: its computer was lost, and nothing of it is kept.
  const recording = useRef(false);
  useEffect(() => {
    if (data?.lost && recording.current) toast.error(t('teach.lost'));
    recording.current = steps !== null;
  }, [data, steps, t]);
  const start = useMutation({
    mutationFn: () => api.startTeaching(bot.id, where),
    onSuccess: () => {
      setAsking(false);
      void qc.invalidateQueries({ queryKey: ['teach', bot.id] });
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const stop = useMutation({
    mutationFn: () => api.stopTeaching(bot.id, goal),
    onSuccess: (d) => {
      setDraft(d);
      void qc.invalidateQueries({ queryKey: ['teach', bot.id] });
    },
    onError: (e) => {
      toast.error((e as Error).message);
      void qc.invalidateQueries({ queryKey: ['teach', bot.id] });
    },
  });
  const recordingView = (
    <div
      className={cn(
        'flex flex-col gap-2 bg-red-500/10 text-sm',
        strip ? 'border-b px-3 py-1.5' : 'rounded-2xl px-3 py-2',
      )}
    >
      <div className="flex flex-wrap items-center gap-2">
        <Circle className="size-3 animate-pulse fill-red-500 text-red-500" />
        <span className="min-w-0 flex-1">
          {t(data?.where === 'computer' ? 'teach.recordingComputer' : 'teach.recording', {
            count: steps ?? 0,
          })}
        </span>
        <Button size="sm" className="rounded-full" disabled={stop.isPending} onClick={() => stop.mutate()}>
          {t('teach.finish')}
        </Button>
      </div>
      {data?.where === 'computer' && !strip && (
        <>
          {data.lines?.length ? (
            <ol className="max-h-40 list-none space-y-0.5 overflow-y-auto text-xs text-muted-foreground">
              {data.lines.map((line, i) => (
                // The list only grows at its end, so the position names a line.
                <li key={i}>{line}</li>
              ))}
            </ol>
          ) : (
            <p className="text-xs text-muted-foreground">{t('teach.nothingYet')}</p>
          )}
          <p className="text-xs text-muted-foreground">
            {data.ended ? t('teach.ended') : t('teach.computerNote')}
          </p>
        </>
      )}
    </div>
  );
  const buttons = (
    <div className="flex shrink-0 justify-end gap-2">
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className="rounded-full"
        onClick={() => setAsking(false)}
      >
        {t('common.cancel')}
      </Button>
      <Button type="submit" size="sm" className="rounded-full" disabled={start.isPending}>
        {t('teach.start')}
      </Button>
    </div>
  );
  const askingView = (
    // One column in the narrow side panel: where, what, the note on what is kept, then the
    // buttons. As a strip the same in one row, the note under it.
    <form
      className={cn(
        strip
          ? 'flex flex-wrap items-center gap-x-2 gap-y-1.5 border-b px-3 py-2'
          : 'flex flex-col gap-3 rounded-2xl border p-3',
      )}
      onSubmit={(e) => {
        e.preventDefault();
        start.mutate();
      }}
    >
      <div className="flex shrink-0 items-center gap-2 text-sm font-medium">
        <GraduationCap className="size-4 text-muted-foreground" />
        {t('teach.open')}
      </div>
      {computer?.available && (
        <div
          className={cn('grid grid-cols-2 rounded-full bg-muted p-[3px]', strip && 'w-72 max-w-full')}
          role="radiogroup"
        >
          {(['browser', 'computer'] as const).map((w) => (
            <button
              key={w}
              type="button"
              role="radio"
              aria-checked={where === w}
              className={cn(
                'h-8 truncate rounded-full px-2 text-xs font-medium transition-colors',
                where === w
                  ? 'bg-background text-foreground shadow-sm'
                  : 'text-foreground/60 hover:text-foreground',
              )}
              onClick={() => setWhere(w)}
            >
              {t(w === 'browser' ? 'teach.whereBrowser' : 'teach.whereComputer')}
            </button>
          ))}
        </div>
      )}
      <Input
        ref={goalBox}
        autoFocus
        value={goal}
        onChange={(e) => setGoal(e.target.value)}
        placeholder={t('teach.goalPlaceholder')}
        className={cn('h-9 rounded-full text-sm', strip && 'h-8 min-w-48 flex-1')}
      />
      {strip && buttons}
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className={cn('w-fit rounded-full', strip && 'order-last')}
        onClick={() => {
          setAsking(false);
          setFromFiles(true);
        }}
      >
        <FileText /> {t('teach.fromFiles')}
      </Button>
      <p
        className={cn('px-1 text-xs leading-relaxed text-muted-foreground', strip && 'order-last basis-full')}
      >
        {t(where === 'computer' ? 'teach.hintComputer' : 'teach.hint')}
      </p>
      {where === 'computer' && computer?.input === false && (
        <div
          className={cn(
            'flex flex-col items-start gap-2 rounded-xl bg-amber-500/10 px-3 py-2',
            strip && 'order-last basis-full',
          )}
        >
          <span className="text-xs text-amber-900 dark:text-amber-200">{t('teach.inputMissing')}</span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="rounded-full"
            onClick={() => useUi.getState().openSettings('computer')}
          >
            {t('bot.personComputerSettings')}
          </Button>
        </div>
      )}
      {!strip && buttons}
    </form>
  );
  return (
    <>
      {steps !== null ? (
        recordingView
      ) : asking ? (
        askingView
      ) : strip ? null : (
        <Button size="sm" variant="secondary" className="w-fit rounded-full" onClick={() => setAsking(true)}>
          <GraduationCap /> {t('teach.open')}
        </Button>
      )}
      {fromFiles && (
        <TeachFromFiles
          bot={bot}
          onClose={() => setFromFiles(false)}
          onDraft={(d) => {
            setFromFiles(false);
            setDraft(d);
          }}
        />
      )}
      {draft && <SaveTaught bot={bot} draft={draft} onClose={() => setDraft(null)} />}
    </>
  );
}

/** What a lesson turned into, to look over before it is saved as a skill. */
export interface Draft {
  name: string;
  description: string;
  body: string;
  taught: TaughtStep[];
  /** Steps of a draft from documents that the bot cannot do with what is connected. */
  blockers?: TeachBlocker[];
}

function SaveTaught({ bot, draft, onClose }: { bot: Bot; draft: Draft; onClose(): void }) {
  const t = useT();
  const qc = useQueryClient();
  const [name, setName] = useState(draft.name);
  const [description, setDescription] = useState(draft.description);
  const [body, setBody] = useState(draft.body);
  const save = useMutation({
    // The steps go with the skill, so it can be replayed without the model.
    mutationFn: () =>
      api.createSkill({
        name,
        description,
        body,
        ...(draft.taught.length && { steps: draft.taught }),
        botIds: [bot.id],
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['skills'] });
      // A skill drafted from documents is often a task that comes round: offer a routine for it.
      toast.success(
        t('teach.saved', { bot: bot.name }),
        draft.blockers
          ? {
              action: {
                label: t('teach.makeRoutine'),
                onClick: () =>
                  useUi.getState().openRoutine({
                    botId: bot.id,
                    routineId: null,
                    prefill: { name, prompt: t('teach.routinePrompt', { skill: name }) },
                  }),
              },
            }
          : undefined,
      );
      onClose();
    },
    onError: (e) => toast.error((e as Error).message),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex max-h-[85vh] flex-col overflow-hidden rounded-3xl sm:max-w-xl">
        <DialogTitle>{t('teach.reviewTitle')}</DialogTitle>
        <DialogDescription>{t('teach.reviewHint', { bot: bot.name })}</DialogDescription>
        <DialogBody className="space-y-4">
          {draft.blockers && (
            <div
              className={cn(
                'space-y-1 rounded-xl px-3 py-2 text-xs',
                draft.blockers.length ? 'bg-amber-500/10' : 'bg-muted',
              )}
            >
              <p className="font-medium">
                {draft.blockers.length ? t('teach.blockers') : t('teach.noBlockers')}
              </p>
              {draft.blockers.length > 0 && (
                <ul className="list-disc space-y-1 ps-4">
                  {draft.blockers.map((b, i) => (
                    <li key={i}>
                      <span className="font-medium">{b.step}</span>: {b.problem}
                      {b.connect && ` ${t('teach.connectHint', { what: b.connect })}`}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          <Input value={name} onChange={(e) => setName(e.target.value)} aria-label={t('teach.skillName')} />
          <Input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            aria-label={t('teach.skillWhen')}
          />
          <Textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            rows={14}
            className="font-mono text-xs"
          />
        </DialogBody>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" className="rounded-full" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            className="rounded-full"
            disabled={save.isPending || !name.trim() || !description.trim()}
            onClick={() => save.mutate()}
          >
            {t('teach.save')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
