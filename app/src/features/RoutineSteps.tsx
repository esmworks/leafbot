import {
  INTL_LOCALE,
  ROUTINE_APPROVAL_MAX_DAYS,
  ROUTINE_COMMAND_MAX_SECONDS,
  ROUTINE_STEP_END,
  ROUTINE_WAIT_MAX_MINUTES,
  type Connection,
  type RoutineCalendarTrigger,
  type RoutineCondition,
  type RoutineRun,
  type RoutineStepRun,
  type RoutineStepWhen,
  type Schedule,
} from '@leafbot/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Bot as BotIcon,
  CircleCheck,
  CircleDashed,
  CircleSlash,
  CircleX,
  Globe,
  Hourglass,
  ListFilter,
  LoaderCircle,
  Plus,
  RotateCcw,
  Send,
  SquareTerminal,
  Trash2,
  UserCheck,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { useLocale, useT, type MessageKey } from '@/i18n';
import { api } from '@/lib/api';
import { useApprovals, useBots } from '@/lib/queries';
import { cn } from '@/lib/utils';
import { LongText } from './LongText';

/**
 * A step as the routine's window edits it; text fields stay strings while typed. `when` is what
 * must hold in what the step before ended with for it to run; none, it always runs. `next` is
 * where the run goes once it ended well (empty, the step after it), an agent, fetch or extract
 * step's `onError` where it goes when the step fails (empty, the run stops), and an approval
 * step's `onReject` where it goes when the person turns it down (empty, the run stops).
 */
export type StepForm = (
  | { id: string; kind: 'agent'; prompt: string; model: string; bot?: string; onError?: string }
  | { id: string; kind: 'approval'; question: string; timeoutDays: number; onReject?: string }
  | { id: string; kind: 'notify'; text: string; withBefore: boolean }
  | {
      id: string;
      kind: 'wait';
      on: 'time' | 'webhook' | 'email' | 'chat';
      minutes: number;
      filter: string;
      timeoutDays: number;
    }
  | { id: string; kind: 'fetch'; url: string; onError?: string }
  | { id: string; kind: 'extract'; fields: string; onError?: string }
  | { id: string; kind: 'command'; command: string; timeoutSeconds: number; onError?: string }
) & { when?: RoutineStepWhen | null; next?: string };

const WAIT_ON = ['time', 'webhook', 'email', 'chat'] as const;

/** A whole number typed into a field, kept between `min` and `max`. */
const clamp = (raw: string, min: number, max: number) =>
  Math.min(max, Math.max(min, Math.round(Number(raw) || min)));

/** A new step's id: short, unique within the routine, and of the letters the server takes. */
function newStepId(): string {
  return `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export function newAgentStep(): StepForm {
  return { id: newStepId(), kind: 'agent', prompt: '', model: '' };
}

function newApprovalStep(): StepForm {
  return { id: newStepId(), kind: 'approval', question: '', timeoutDays: 7 };
}

function newNotifyStep(): StepForm {
  return { id: newStepId(), kind: 'notify', text: '', withBefore: true };
}

function newWaitStep(): StepForm {
  return { id: newStepId(), kind: 'wait', on: 'time', minutes: 60, filter: '', timeoutDays: 7 };
}

function newFetchStep(): StepForm {
  return { id: newStepId(), kind: 'fetch', url: '' };
}

function newExtractStep(): StepForm {
  return { id: newStepId(), kind: 'extract', fields: '' };
}

function newCommandStep(): StepForm {
  return { id: newStepId(), kind: 'command', command: '', timeoutSeconds: 60 };
}

/** The kinds of step, in the order they are offered. */
export const STEP_KINDS = ['agent', 'approval', 'wait', 'notify', 'fetch', 'extract', 'command'] as const;

/** A new, empty step of each kind. */
export const NEW_STEP: Record<StepForm['kind'], () => StepForm> = {
  agent: newAgentStep,
  approval: newApprovalStep,
  wait: newWaitStep,
  notify: newNotifyStep,
  fetch: newFetchStep,
  extract: newExtractStep,
  command: newCommandStep,
};

const KIND_ICON = {
  agent: BotIcon,
  approval: UserCheck,
  wait: Hourglass,
  notify: Send,
  fetch: Globe,
  extract: ListFilter,
  command: SquareTerminal,
} satisfies Record<StepForm['kind'], unknown>;

/** The icon of a step's kind. */
export function StepIcon({ kind }: { kind: StepForm['kind'] }) {
  const Icon = KIND_ICON[kind] ?? BotIcon;
  return <Icon className="size-3.5" aria-hidden />;
}

/**
 * The steps after the routine's own instruction, each a card in the order they run: what it does,
 * the model it runs on, and buttons to move or remove it.
 */
export function StepsEditor({
  steps,
  onChange,
  errors,
  modelListId,
  modelPlaceholder,
  botId,
}: {
  steps: StepForm[];
  onChange(next: StepForm[]): void;
  /** The routine's own bot, which the steps' bot pickers leave out. */
  botId?: string;
  /** Message keys of the steps' prompts that did not pass, by position. */
  errors?: (string | undefined)[];
  /** The datalist of models the model fields offer. */
  modelListId: string;
  modelPlaceholder: string;
}) {
  const t = useT();
  const set = (i: number, next: StepForm) => onChange(steps.map((s, j) => (j === i ? next : s)));
  const move = (i: number, by: -1 | 1) => {
    const next = [...steps];
    const [s] = next.splice(i, 1);
    next.splice(i + by, 0, s!);
    onChange(next);
  };
  return (
    <div className="space-y-2">
      <div className="space-y-0.5">
        <div className="text-sm text-muted-foreground">{t('routine.steps')}</div>
        <p className="text-xs text-muted-foreground">{t('routine.stepsHint')}</p>
      </div>
      {steps.map((s, i) => (
        <div key={s.id} className="space-y-2 rounded-2xl border px-3 py-2.5">
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <StepIcon kind={s.kind} />
            <span className="min-w-0 flex-1">{t(`routine.step.${s.kind}`)}</span>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="size-7 rounded-full"
              disabled={i === 0}
              onClick={() => move(i, -1)}
              aria-label={t('routine.stepUp')}
            >
              <ArrowUp className="size-3.5" />
            </Button>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="size-7 rounded-full"
              disabled={i === steps.length - 1}
              onClick={() => move(i, 1)}
              aria-label={t('routine.stepDown')}
            >
              <ArrowDown className="size-3.5" />
            </Button>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="size-7 rounded-full"
              onClick={() => onChange(steps.filter((_, j) => j !== i))}
              aria-label={t('routine.stepRemove')}
            >
              <Trash2 className="size-3.5" />
            </Button>
          </div>
          <StepFields
            step={s}
            later={steps.slice(i + 1)}
            earlier={steps.slice(0, i)}
            onChange={(next) => set(i, next)}
            error={errors?.[i]}
            modelListId={modelListId}
            modelPlaceholder={modelPlaceholder}
            botId={botId}
          />
        </div>
      ))}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          variant="secondary"
          className="rounded-full"
          onClick={() => onChange([...steps, newAgentStep()])}
        >
          <Plus /> {t('routine.addAgentStep')}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          className="rounded-full"
          onClick={() => onChange([...steps, newApprovalStep()])}
        >
          <UserCheck /> {t('routine.addApprovalStep')}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          className="rounded-full"
          onClick={() => onChange([...steps, newWaitStep()])}
        >
          <Hourglass /> {t('routine.addWaitStep')}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          className="rounded-full"
          onClick={() => onChange([...steps, newNotifyStep()])}
        >
          <Send /> {t('routine.addNotifyStep')}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          className="rounded-full"
          onClick={() => onChange([...steps, newFetchStep()])}
        >
          <Globe /> {t('routine.addFetchStep')}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          className="rounded-full"
          onClick={() => onChange([...steps, newExtractStep()])}
        >
          <ListFilter /> {t('routine.addExtractStep')}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          className="rounded-full"
          onClick={() => onChange([...steps, newCommandStep()])}
        >
          <SquareTerminal /> {t('routine.addCommandStep')}
        </Button>
      </div>
    </div>
  );
}

/** What one step does, as the list and the flow both edit it. */
export function StepFields({
  step: s,
  later,
  earlier,
  onChange,
  error,
  modelListId,
  modelPlaceholder,
  botId,
}: {
  step: StepForm;
  /** The routine's own bot, which the bot picker leaves out. */
  botId?: string;
  /** The steps after it, which its ways may go on at. */
  later: readonly StepForm[];
  /** The steps before it, which its ways may go back to. */
  earlier: readonly StepForm[];
  onChange(next: StepForm): void;
  /** The message key of the step's text that did not pass. */
  error?: string;
  modelListId: string;
  modelPlaceholder: string;
}) {
  const t = useT();
  // A way that goes nowhere it can is shown under the ways; any other message under the step's text.
  const wayError = error === WAY_INVALID;
  const textError = wayError ? undefined : error;
  return (
    <>
      {s.kind === 'agent' ? (
        <>
          <LongText
            value={s.prompt}
            onChange={(prompt) => onChange({ ...s, prompt })}
            rows={3}
            placeholder={t('routine.stepPromptPlaceholder')}
            className="scroll-thin max-h-60 overflow-y-auto rounded-xl"
            label={t('routine.step.agent')}
          />
          {textError && <p className="text-sm text-destructive">{t(textError as MessageKey)}</p>}
          <StepBotSelect
            botId={botId}
            value={s.bot ?? ''}
            // The models offered are the routine's bot's; another bot's step runs on its own.
            onChange={(bot) => onChange({ ...s, bot, model: '' })}
          />
          {(!s.bot || s.model) && (
            <Input
              value={s.model}
              onChange={(e) => onChange({ ...s, model: e.target.value })}
              list={modelListId}
              placeholder={modelPlaceholder}
              className="h-8 rounded-xl text-sm"
              aria-label={t('routine.stepModel')}
            />
          )}
        </>
      ) : s.kind === 'wait' ? (
        <WaitFields step={s} onChange={onChange} />
      ) : s.kind === 'fetch' ? (
        <>
          <Input
            value={s.url}
            onChange={(e) => onChange({ ...s, url: e.target.value })}
            placeholder={t('routine.fetchPlaceholder')}
            inputMode="url"
            className="h-9 rounded-xl text-sm"
            aria-label={t('routine.step.fetch')}
          />
          {textError && <p className="text-sm text-destructive">{t(textError as MessageKey)}</p>}
          <p className="text-xs text-muted-foreground">{t('routine.fetchHint')}</p>
        </>
      ) : s.kind === 'extract' ? (
        <>
          <LongText
            value={s.fields}
            onChange={(fields) => onChange({ ...s, fields })}
            rows={3}
            placeholder={t('routine.extractPlaceholder')}
            className="scroll-thin max-h-40 overflow-y-auto rounded-xl text-sm"
            label={t('routine.step.extract')}
          />
          {textError && <p className="text-sm text-destructive">{t(textError as MessageKey)}</p>}
          <p className="text-xs text-muted-foreground">{t('routine.extractHint')}</p>
        </>
      ) : s.kind === 'command' ? (
        <>
          <LongText
            value={s.command}
            onChange={(command) => onChange({ ...s, command })}
            rows={3}
            placeholder={t('routine.commandPlaceholder')}
            className="scroll-thin max-h-40 overflow-y-auto rounded-xl font-mono text-sm"
            label={t('routine.step.command')}
          />
          {textError && <p className="text-sm text-destructive">{t(textError as MessageKey)}</p>}
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <Hourglass className="size-3.5" aria-hidden />
            <span className="flex-1">{t('routine.commandTimeout')}</span>
            <Input
              type="number"
              min={1}
              max={ROUTINE_COMMAND_MAX_SECONDS}
              value={s.timeoutSeconds}
              onChange={(e) =>
                onChange({ ...s, timeoutSeconds: clamp(e.target.value, 1, ROUTINE_COMMAND_MAX_SECONDS) })
              }
              className="h-8 w-20 rounded-xl text-sm"
            />
          </label>
          <p className="text-xs text-muted-foreground">{t('routine.commandHint')}</p>
        </>
      ) : s.kind === 'notify' ? (
        <>
          <LongText
            value={s.text}
            onChange={(text) => onChange({ ...s, text })}
            rows={2}
            placeholder={t('routine.notifyPlaceholder')}
            className="scroll-thin max-h-40 overflow-y-auto rounded-xl"
            label={t('routine.step.notify')}
          />
          <label className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
            <span>{t('routine.notifyWithBefore')}</span>
            <Switch checked={s.withBefore} onCheckedChange={(v) => onChange({ ...s, withBefore: v })} />
          </label>
          <p className="text-xs text-muted-foreground">{t('routine.notifyHint')}</p>
        </>
      ) : (
        <>
          <LongText
            value={s.question}
            onChange={(question) => onChange({ ...s, question })}
            rows={2}
            placeholder={t('routine.stepQuestionPlaceholder')}
            className="scroll-thin max-h-40 overflow-y-auto rounded-xl"
            label={t('routine.step.approval')}
          />
          {textError && <p className="text-sm text-destructive">{t(textError as MessageKey)}</p>}
          <p className="text-xs text-muted-foreground">{t('routine.stepApprovalHint')}</p>
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <Hourglass className="size-3.5" aria-hidden />
            <span className="flex-1">{t('routine.stepTimeoutDays')}</span>
            <Input
              type="number"
              min={1}
              max={ROUTINE_APPROVAL_MAX_DAYS}
              value={s.timeoutDays}
              onChange={(e) =>
                onChange({ ...s, timeoutDays: clamp(e.target.value, 1, ROUTINE_APPROVAL_MAX_DAYS) })
              }
              className="h-8 w-20 rounded-xl text-sm"
            />
          </label>
        </>
      )}
      <WhenFields
        when={s.when ?? null}
        later={later}
        earlier={earlier}
        onChange={(when) => onChange({ ...s, when })}
      />
      <WayFields step={s} later={later} earlier={earlier} onChange={onChange} />
      {wayError && <p className="text-sm text-destructive">{t(WAY_INVALID)}</p>}
    </>
  );
}

/** The message of a way that goes to a step the routine no longer has. */
const WAY_INVALID = 'routine.stepWayInvalid' satisfies MessageKey;

/** What a way choice stands for when it goes nowhere else: the usual way, kept apart from step ids. */
const USUAL = '__usual';

/** What a step says or does, in its own words: its text, its address, or what it waits for. */
export function stepText(s: StepForm, t: ReturnType<typeof useT>): string {
  return s.kind === 'agent'
    ? s.prompt
    : s.kind === 'approval'
      ? s.question
      : s.kind === 'notify'
        ? s.text
        : s.kind === 'fetch'
          ? s.url.replace(/^https:\/\//, '')
          : s.kind === 'extract'
            ? s.fields
            : s.kind === 'command'
              ? s.command
              : s.on === 'time'
                ? t('routine.stepWaitMinutes', { minutes: String(s.minutes) })
                : t(`routine.waitOn.${s.on}`);
}

/** A step as a way's list names it: its kind and the start of what it says. */
function wayLabel(s: StepForm, t: ReturnType<typeof useT>): string {
  const short = stepText(s, t).trim().replace(/\s+/g, ' ');
  const kind = t(`routine.step.${s.kind}`);
  return short ? `${kind}: ${short.length > 40 ? `${short.slice(0, 39)}…` : short}` : kind;
}

/**
 * A choice of where a way goes: `usual` for its usual way, `end` when it may end the run, then the
 * steps after this one, then the steps before it, which go back. A step it names that is not among
 * them (taken out) stays shown, so the person sees what the save turns away.
 */
const OWN_BOT = 'own';

/**
 * Which bot does a bot step: the routine's own, or another the person may talk with, which works
 * with its own settings and apps and hands its answer to the steps after it.
 */
function StepBotSelect({
  botId,
  value,
  onChange,
}: {
  botId?: string;
  value: string;
  onChange(next: string): void;
}) {
  const t = useT();
  const bots = useBots().data ?? [];
  const others = bots.filter((b) => b.id !== botId && !b.archivedAt);
  const lost = !!value && !others.some((b) => b.id === value);
  if (!others.length && !value) return null;
  return (
    <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
      <span className="shrink-0">{t('routine.stepBot')}</span>
      <Select value={value || OWN_BOT} onValueChange={(v) => onChange(v === OWN_BOT ? '' : v)}>
        <SelectTrigger
          className="h-8 min-w-0 max-w-64 flex-1 rounded-xl text-xs"
          aria-label={t('routine.stepBot')}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={OWN_BOT}>{t('routine.stepBotOwn')}</SelectItem>
          {others.map((b) => (
            <SelectItem key={b.id} value={b.id}>
              {b.name}
            </SelectItem>
          ))}
          {lost && <SelectItem value={value}>{t('routine.stepBotLost')}</SelectItem>}
        </SelectContent>
      </Select>
    </div>
  );
}

function WaySelect({
  label,
  value,
  usual,
  end,
  later,
  earlier,
  onChange,
}: {
  label: string;
  value: string;
  usual?: string;
  end?: string;
  later: readonly StepForm[];
  earlier: readonly StepForm[];
  onChange(next: string): void;
}) {
  const t = useT();
  const lost =
    !!value &&
    value !== ROUTINE_STEP_END &&
    !later.some((x) => x.id === value) &&
    !earlier.some((x) => x.id === value);
  return (
    <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
      <span className="shrink-0">{label}</span>
      <Select value={value || USUAL} onValueChange={(v) => onChange(v === USUAL ? '' : v)}>
        <SelectTrigger className="h-8 min-w-0 max-w-64 flex-1 rounded-xl text-xs" aria-label={label}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {usual && <SelectItem value={USUAL}>{usual}</SelectItem>}
          {end && <SelectItem value={ROUTINE_STEP_END}>{end}</SelectItem>}
          {later.map((x) => (
            <SelectItem key={x.id} value={x.id}>
              {wayLabel(x, t)}
            </SelectItem>
          ))}
          {earlier.map((x) => (
            <SelectItem key={x.id} value={x.id}>
              {t('routine.stepWayBack', { step: wayLabel(x, t) })}
            </SelectItem>
          ))}
          {lost && <SelectItem value={value}>{t('routine.stepWayLost')}</SelectItem>}
        </SelectContent>
      </Select>
    </div>
  );
}

/**
 * Where the run goes after the step: on to the step after it, ending there, or another step (an
 * earlier one goes back); for a step that can fail, where it goes when it does; and for an
 * approval step, where it goes when the person turns it down. With no other step there is nothing
 * to choose: the run ends after it anyway.
 */
function WayFields({
  step: s,
  later,
  earlier,
  onChange,
}: {
  step: StepForm;
  later: readonly StepForm[];
  earlier: readonly StepForm[];
  onChange(next: StepForm): void;
}) {
  const t = useT();
  const fails = s.kind === 'agent' || s.kind === 'fetch' || s.kind === 'extract' || s.kind === 'command';
  const asks = s.kind === 'approval';
  if (!later.length && !earlier.length && !s.next && !(fails && s.onError) && !(asks && s.onReject))
    return null;
  return (
    <div className="space-y-2 border-t pt-2">
      <WaySelect
        label={t('routine.stepNext')}
        value={s.next ?? ''}
        usual={t('routine.stepNextFollowing')}
        end={t('routine.stepNextEnd')}
        later={later}
        earlier={earlier}
        onChange={(next) => onChange({ ...s, next })}
      />
      {fails && (
        <WaySelect
          label={t('routine.stepOnError')}
          value={s.onError ?? ''}
          usual={t('routine.stepOnErrorStop')}
          later={later}
          earlier={earlier}
          onChange={(onError) => onChange({ ...s, onError })}
        />
      )}
      {asks && (
        <WaySelect
          label={t('routine.stepOnReject')}
          value={s.onReject ?? ''}
          usual={t('routine.stepOnRejectStop')}
          later={later}
          earlier={earlier}
          onChange={(onReject) => onChange({ ...s, onReject })}
        />
      )}
    </div>
  );
}

/**
 * Whether the step runs only when what the step before ended with has, or lacks, a text or passes
 * a JSON filter; looked at with no AI, so a step that has nothing to do costs nothing.
 */
function WhenFields({
  when,
  later,
  earlier,
  onChange,
}: {
  when: RoutineStepWhen | null;
  later: readonly StepForm[];
  earlier: readonly StepForm[];
  onChange(next: RoutineStepWhen | null): void;
}) {
  const t = useT();
  const on = (absent: boolean) => (
    <Button
      type="button"
      size="sm"
      role="radio"
      aria-checked={when?.absent === absent}
      variant={when?.absent === absent ? 'default' : 'secondary'}
      className="h-7 rounded-full px-3 text-xs"
      onClick={() => when && onChange({ ...when, absent })}
    >
      {t(absent ? 'routine.stepWhenLacks' : 'routine.stepWhenHas')}
    </Button>
  );
  const otherwise = (to: RoutineStepWhen['otherwise']) => (
    <Button
      type="button"
      size="sm"
      role="radio"
      aria-checked={when?.otherwise === to}
      variant={when?.otherwise === to ? 'default' : 'secondary'}
      className="h-7 rounded-full px-3 text-xs"
      onClick={() =>
        when &&
        onChange(
          to === 'goto'
            ? { ...when, otherwise: to, goto: when.goto || later[0]?.id || earlier[0]?.id || '' }
            : { ...when, otherwise: to, goto: undefined },
        )
      }
    >
      {t(
        to === 'end'
          ? 'routine.stepWhenEnd'
          : to === 'goto'
            ? 'routine.stepWhenGoto'
            : 'routine.stepWhenSkip',
      )}
    </Button>
  );
  return (
    <div className="space-y-2 border-t pt-2">
      <label className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
        <span>{t('routine.stepWhen')}</span>
        <Switch
          checked={!!when}
          onCheckedChange={(v) =>
            onChange(v ? { contains: '', filter: '', absent: false, otherwise: 'skip' } : null)
          }
        />
      </label>
      {when && (
        <>
          <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label={t('routine.stepWhen')}>
            {on(false)}
            {on(true)}
          </div>
          <Input
            value={when.contains}
            onChange={(e) => onChange({ ...when, contains: e.target.value })}
            placeholder={t('routine.stepWhenContains')}
            className="h-8 rounded-xl text-sm"
            aria-label={t('routine.stepWhenContains')}
          />
          <Input
            value={when.filter}
            onChange={(e) => onChange({ ...when, filter: e.target.value })}
            placeholder={t('routine.stepWhenFilter')}
            className="h-8 rounded-xl text-sm"
            aria-label={t('routine.stepWhenFilter')}
          />
          <div
            className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground"
            role="radiogroup"
            aria-label={t('routine.stepWhenOtherwise')}
          >
            <span>{t('routine.stepWhenOtherwise')}</span>
            {otherwise('skip')}
            {otherwise('end')}
            {(later.length > 0 || earlier.length > 0 || when.otherwise === 'goto') && otherwise('goto')}
          </div>
          {when.otherwise === 'goto' && (
            <WaySelect
              label={t('routine.stepWhenGotoStep')}
              value={when.goto ?? ''}
              later={later}
              earlier={earlier}
              onChange={(goto) => onChange({ ...when, goto })}
            />
          )}
          <p className="text-xs text-muted-foreground">{t('routine.stepWhenHint')}</p>
        </>
      )}
    </div>
  );
}

/**
 * The buttons of a run's approval step, under it in the routine's list: the same card the run's
 * conversation shows, answered from here.
 */
export function ApprovalAnswer({ approvalId, routineId }: { approvalId: string; routineId: string }) {
  const t = useT();
  const qc = useQueryClient();
  const card = useApprovals().data?.find((a) => a.id === approvalId);
  const [revising, setRevising] = useState(false);
  const [text, setText] = useState('');
  const send = useMutation({
    mutationFn: (answer: string) => api.answer(approvalId, { decision: 'allow', answer }),
    onSuccess: () => {
      setRevising(false);
      setText('');
      void qc.invalidateQueries({ queryKey: ['approvals'] });
      void qc.invalidateQueries({ queryKey: ['routine-runs', routineId] });
    },
    onError: (e) => toast.error((e as Error).message),
  });
  if (card?.status !== 'pending') return null;
  const [approve, reject] = card.options;
  const small = 'h-7 rounded-full px-3 text-xs';
  return (
    <span className="mt-1 block space-y-1.5">
      <span className="flex flex-wrap gap-1.5">
        {approve && (
          <Button
            type="button"
            size="sm"
            className={small}
            disabled={send.isPending}
            onClick={() => send.mutate(approve)}
          >
            {t('routine.approve')}
          </Button>
        )}
        {reject && (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            className={small}
            disabled={send.isPending}
            onClick={() => send.mutate(reject)}
          >
            {t('routine.reject')}
          </Button>
        )}
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className={small}
          disabled={send.isPending}
          onClick={() => setRevising((v) => !v)}
        >
          {t('routine.revise')}
        </Button>
      </span>
      {revising && (
        <span className="flex gap-1.5">
          <Input
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={t('routine.revisePlaceholder')}
            className="h-7 rounded-xl text-xs"
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing && text.trim()) {
                e.preventDefault();
                send.mutate(text.trim());
              }
            }}
          />
          <Button
            type="button"
            size="sm"
            className={small}
            disabled={!text.trim() || send.isPending}
            onClick={() => send.mutate(text.trim())}
          >
            {t('routine.reviseSend')}
          </Button>
        </span>
      )}
    </span>
  );
}

/** What a wait step waits for: a time, or a call to the routine's webhook or a mail that passes its filter. */
function WaitFields({
  step,
  onChange,
}: {
  step: Extract<StepForm, { kind: 'wait' }>;
  onChange(next: StepForm): void;
}) {
  const t = useT();
  return (
    <>
      <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label={t('routine.waitOn')}>
        {WAIT_ON.map((on) => (
          <Button
            key={on}
            type="button"
            size="sm"
            role="radio"
            aria-checked={step.on === on}
            variant={step.on === on ? 'default' : 'secondary'}
            className="h-7 rounded-full px-3 text-xs"
            onClick={() => onChange({ ...step, on })}
          >
            {t(`routine.waitOn.${on}`)}
          </Button>
        ))}
      </div>
      {step.on === 'time' ? (
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          <span className="flex-1">{t('routine.waitMinutes')}</span>
          <Input
            type="number"
            min={1}
            max={ROUTINE_WAIT_MAX_MINUTES}
            value={step.minutes}
            onChange={(e) =>
              onChange({ ...step, minutes: clamp(e.target.value, 1, ROUTINE_WAIT_MAX_MINUTES) })
            }
            className="h-8 w-24 rounded-xl text-sm"
          />
        </label>
      ) : (
        <>
          <Textarea
            value={step.filter}
            onChange={(e) => onChange({ ...step, filter: e.target.value })}
            rows={2}
            placeholder={t(
              step.on === 'webhook'
                ? 'routine.waitFilterHook'
                : step.on === 'chat'
                  ? 'routine.waitFilterChat'
                  : 'routine.waitFilterMail',
            )}
            className="scroll-thin max-h-40 overflow-y-auto rounded-xl text-sm"
            aria-label={t('routine.waitFilter')}
          />
          <p className="text-xs text-muted-foreground">
            {t(
              step.on === 'webhook'
                ? 'routine.waitHookHint'
                : step.on === 'chat'
                  ? 'routine.waitChatHint'
                  : 'routine.waitMailHint',
            )}
          </p>
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <span className="flex-1">{t('routine.stepTimeoutDays')}</span>
            <Input
              type="number"
              min={1}
              max={ROUTINE_APPROVAL_MAX_DAYS}
              value={step.timeoutDays}
              onChange={(e) =>
                onChange({ ...step, timeoutDays: clamp(e.target.value, 1, ROUTINE_APPROVAL_MAX_DAYS) })
              }
              className="h-8 w-20 rounded-xl text-sm"
            />
          </label>
        </>
      )}
    </>
  );
}

/** Ends a run's wait now; the run goes on as if its time had come. */
export function EndWait({ run }: { run: RoutineRun }) {
  const t = useT();
  const qc = useQueryClient();
  const end = useMutation({
    mutationFn: () => api.endRoutineWait(run.routineId, run.id),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['routine-runs', run.routineId] }),
    onError: (e) => toast.error((e as Error).message),
  });
  return (
    <Button
      type="button"
      size="sm"
      variant="secondary"
      className="mt-1 h-7 rounded-full px-3 text-xs"
      disabled={end.isPending}
      onClick={() => end.mutate()}
    >
      {t('routine.endWait')}
    </Button>
  );
}

/** The groups the template picker sorts templates under, in the order they are shown. */
export const TEMPLATE_GROUPS = ['mail', 'meetings', 'reports'] as const;

/**
 * A routine to start from: what it is called, its instruction and its steps, and when it runs
 * (its schedule, the meetings that start it, what must hold first), ready to change.
 */
export interface RoutineTemplate {
  key: 'reply' | 'issue' | 'weekly' | 'brief' | 'followup' | 'urgent' | 'before' | 'after';
  group: (typeof TEMPLATE_GROUPS)[number];
  name: string;
  prompt: string;
  steps: StepForm[];
  weekly?: boolean;
  /** When it runs; the routine's own schedule is left as it is when missing. */
  schedule?: Schedule;
  /** The meetings that start it. */
  calendarTrigger?: RoutineCalendarTrigger;
  /** What must hold, with no AI, before a scheduled run. */
  condition?: RoutineCondition;
}

/** Workflows people often build, each a few steps a routine can do as they are. */
export function routineTemplates(t: ReturnType<typeof useT>): RoutineTemplate[] {
  return [
    {
      key: 'reply',
      group: 'mail',
      name: t('routine.template.reply.name'),
      prompt: t('routine.template.reply.prompt'),
      steps: [
        { id: 'onay', kind: 'approval', question: t('routine.template.reply.ask'), timeoutDays: 3 },
        { id: 'gonder', kind: 'agent', prompt: t('routine.template.reply.send'), model: '' },
      ],
    },
    {
      key: 'followup',
      group: 'mail',
      name: t('routine.template.followup.name'),
      prompt: t('routine.template.followup.prompt'),
      steps: [
        { id: 'onay', kind: 'approval', question: t('routine.template.followup.ask'), timeoutDays: 3 },
        { id: 'gonder', kind: 'agent', prompt: t('routine.template.followup.send'), model: '' },
      ],
      schedule: { type: 'daily', time: '09:00' },
    },
    {
      key: 'urgent',
      group: 'mail',
      name: t('routine.template.urgent.name'),
      prompt: t('routine.template.urgent.prompt'),
      steps: [],
      // Every hour of a working day; the question keeps the bot from running, and costing, on a quiet hour.
      schedule: { type: 'interval', minutes: 60, days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00' },
      condition: {
        checks: [
          {
            kind: 'email',
            filter: '',
            withinHours: 1,
            ask: t('routine.template.urgent.ask'),
            absent: false,
          },
        ],
        recheckMinutes: 0,
        recheckUntil: '',
        otherwise: '',
      },
    },
    {
      key: 'issue',
      group: 'mail',
      name: t('routine.template.issue.name'),
      prompt: t('routine.template.issue.prompt'),
      steps: [
        {
          id: 'kapanis',
          kind: 'wait',
          on: 'webhook',
          minutes: 60,
          filter: 'event=issues\naction=closed\nissue.number={{issue}}',
          timeoutDays: 30,
        },
        { id: 'taslak', kind: 'agent', prompt: t('routine.template.issue.draft'), model: '' },
        { id: 'onay', kind: 'approval', question: t('routine.template.issue.ask'), timeoutDays: 7 },
        { id: 'gonder', kind: 'agent', prompt: t('routine.template.issue.send'), model: '' },
      ],
    },
    {
      key: 'before',
      group: 'meetings',
      name: t('routine.template.before.name'),
      prompt: t('routine.template.before.prompt'),
      steps: [{ id: 'bildir', kind: 'notify', text: '', withBefore: true }],
      // Only the meetings start it, not a clock too.
      schedule: { type: 'unscheduled' },
      calendarTrigger: { when: 'before', minutes: 30, filter: '' },
    },
    {
      key: 'after',
      group: 'meetings',
      name: t('routine.template.after.name'),
      prompt: t('routine.template.after.prompt'),
      steps: [
        { id: 'onay', kind: 'approval', question: t('routine.template.after.ask'), timeoutDays: 3 },
        { id: 'gonder', kind: 'agent', prompt: t('routine.template.after.send'), model: '' },
      ],
      schedule: { type: 'unscheduled' },
      calendarTrigger: { when: 'after', minutes: 10, filter: '' },
    },
    {
      key: 'brief',
      group: 'reports',
      name: t('routine.template.brief.name'),
      prompt: t('routine.template.brief.prompt'),
      steps: [{ id: 'bildir', kind: 'notify', text: '', withBefore: true }],
      schedule: { type: 'weekdays', time: '08:00' },
    },
    {
      key: 'weekly',
      group: 'reports',
      name: t('routine.template.weekly.name'),
      prompt: t('routine.template.weekly.prompt'),
      steps: [{ id: 'bildir', kind: 'notify', text: t('routine.template.weekly.notify'), withBefore: true }],
      weekly: true,
    },
  ];
}

/** Gmail's own server, which a person's Gmail connection points at. */
const GMAIL_MCP_HOST = 'gmailmcp.googleapis.com';

/**
 * A template as it is for this bot: the urgent mail alert watches the person's Gmail inbox when the
 * bot may use a connected Gmail connection, and otherwise only the mail sent to the bot's own
 * address, which `hint` then says. Other templates come back as they are.
 */
export function templateForBot(
  tpl: RoutineTemplate,
  connections: readonly Connection[],
  botId: string,
): { template: RoutineTemplate; hint?: 'routine.template.urgent.ownAddress' } {
  const check = tpl.condition?.checks[0];
  if (tpl.key !== 'urgent' || check?.kind !== 'email') return { template: tpl };
  const gmail = connections.find((c) => {
    let host = '';
    try {
      host = new URL(c.url).hostname;
    } catch {
      // A connection whose address does not read is not Gmail's.
    }
    return (
      host === GMAIL_MCP_HOST &&
      c.status === 'connected' &&
      (c.allBots || c.botIds.includes(botId)) &&
      c.tools.some((x) => x.name === 'search_threads' && x.enabled)
    );
  });
  if (!gmail) return { template: tpl, hint: 'routine.template.urgent.ownAddress' };
  return {
    template: {
      ...tpl,
      condition: {
        ...tpl.condition!,
        checks: [
          {
            kind: 'tool',
            connectionId: gmail.id,
            tool: 'search_threads',
            args: { query: 'in:inbox is:unread newer_than:1h' },
            filter: '',
            contains: '',
            ask: check.ask,
            absent: false,
          },
        ],
      },
    },
  };
}

/** Buttons that fill a new routine from one of the templates, under the group each belongs to. */
export function TemplatePicker({ onPick }: { onPick(template: RoutineTemplate): void }) {
  const t = useT();
  const all = routineTemplates(t);
  return (
    <div className="space-y-1.5">
      <div className="text-sm text-muted-foreground">{t('routine.templates')}</div>
      {TEMPLATE_GROUPS.map((group) => (
        <div key={group} className="flex flex-wrap items-center gap-1.5">
          <span className="w-20 shrink-0 text-xs text-muted-foreground">
            {t(`routine.template.group.${group}`)}
          </span>
          {all
            .filter((tpl) => tpl.group === group)
            .map((tpl) => (
              <Button
                key={tpl.key}
                type="button"
                size="sm"
                variant="secondary"
                className="h-7 rounded-full px-3 text-xs"
                onClick={() => onPick(tpl)}
              >
                {tpl.name}
              </Button>
            ))}
        </div>
      ))}
    </div>
  );
}

const STEP_ICON: Record<RoutineStepRun['status'], typeof CircleCheck> = {
  pending: CircleDashed,
  running: LoaderCircle,
  waiting: Hourglass,
  done: CircleCheck,
  error: CircleX,
  stopped: CircleSlash,
  skipped: CircleDashed,
};

/** The name a step of a run goes by in its list. */
function stepLabel(s: RoutineStepRun, t: ReturnType<typeof useT>): string {
  if (s.kind === 'prompt') return t('routine.step.prompt');
  return t(`routine.step.${s.kind}` as MessageKey);
}

/**
 * How each step of a run went, under the run in the routine's list. A run that failed or was
 * stopped part way can go on from that step.
 */
export function RunSteps({ run }: { run: RoutineRun }) {
  const t = useT();
  const locale = useLocale((x) => x.locale);
  const qc = useQueryClient();
  const retry = useMutation({
    mutationFn: () => api.retryRoutineRun(run.routineId, run.id),
    onSuccess: () => {
      toast.success(t('routine.retried'));
      void qc.invalidateQueries({ queryKey: ['routine-runs', run.routineId] });
    },
    onError: (e) => toast.error((e as Error).message),
  });
  if (!run.steps?.length) return null;
  const halted = run.status === 'error' || run.status === 'stopped';
  return (
    <div className="mt-1 ms-4 space-y-1 border-s ps-3">
      {run.steps.map((s) => {
        const Icon = STEP_ICON[s.status] ?? CircleDashed;
        return (
          <div key={s.position} className="flex items-start gap-2 text-xs">
            <Icon
              className={cn(
                'mt-0.5 size-3.5 shrink-0',
                s.status === 'done' && 'text-emerald-500',
                (s.status === 'error' || s.status === 'stopped') && 'text-destructive',
                s.status === 'running' && 'animate-spin text-amber-500',
                s.status === 'waiting' && 'text-amber-500',
                (s.status === 'pending' || s.status === 'skipped') && 'text-muted-foreground/60',
              )}
              aria-hidden
            />
            <span className="min-w-0 flex-1">
              <span
                className={cn(
                  'block',
                  (s.status === 'pending' || s.status === 'skipped') && 'text-muted-foreground',
                )}
              >
                {stepLabel(s, t)} · {t(`routine.stepStatus.${s.status}`)}
              </span>
              {(s.reason || s.output) && (
                <span className="block truncate text-muted-foreground">{s.reason ?? s.output}</span>
              )}
              {s.status === 'waiting' && s.approvalId && (
                <ApprovalAnswer approvalId={s.approvalId} routineId={run.routineId} />
              )}
              {s.status === 'waiting' && s.kind === 'wait' && (
                <>
                  {s.waitUntil && (
                    <span className="block text-muted-foreground">
                      {t('routine.waitUntil', {
                        at: new Date(s.waitUntil).toLocaleString(INTL_LOCALE[locale], {
                          dateStyle: 'medium',
                          timeStyle: 'short',
                        }),
                      })}
                    </span>
                  )}
                  <EndWait run={run} />
                </>
              )}
            </span>
          </div>
        );
      })}
      {halted && (
        <Button
          type="button"
          size="sm"
          variant="secondary"
          className="h-7 rounded-full px-3 text-xs"
          disabled={retry.isPending}
          onClick={() => retry.mutate()}
        >
          <RotateCcw className="size-3.5" /> {t('routine.retryRun')}
        </Button>
      )}
    </div>
  );
}
