import {
  EVALUATION_CHECKS_MAX,
  EVALUATION_FIELDS_MAX,
  type Bot,
  type BotEvaluation,
  type ConversationEvaluation,
} from '@leafbot/shared';
import { useQuery } from '@tanstack/react-query';
import { Bell, BellOff, Download, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useT } from '@/i18n';
import { api } from '@/lib/api';
import { useFormat } from '@/lib/format';
import { useUi } from '@/lib/store';
import { cn } from '@/lib/utils';

/** An id for a new question or field, unlike the others the bot has. */
function freshId(taken: { id: string }[]): string {
  for (;;) {
    const id = Math.random().toString(36).slice(2, 8);
    if (/^[a-z0-9]{1,16}$/.test(id) && !taken.some((x) => x.id === id)) return id;
  }
}

/** The evaluation as the form keeps it: rows left empty are dropped when it is saved. */
export function evaluationToSave(e: BotEvaluation): BotEvaluation | null {
  const checks = e.checks.map((c) => ({ ...c, question: c.question.trim() })).filter((c) => c.question);
  const fields = e.fields
    .map((f) => ({ ...f, name: f.name.trim(), hint: f.hint.trim() }))
    .filter((f) => f.name);
  return checks.length || fields.length ? { checks, fields } : null;
}

export const NO_EVALUATION: BotEvaluation = { checks: [], fields: [] };

/**
 * The questions a bot's conversations with people from outside are looked over with, and the
 * pieces of information to take out of them. The person sets these; a bot never does.
 */
export function EvaluationEditor({
  value,
  onChange,
}: {
  value: BotEvaluation;
  onChange: (v: BotEvaluation) => void;
}) {
  const t = useT();
  const all = [...value.checks, ...value.fields];
  const setCheck = (i: number, patch: Partial<BotEvaluation['checks'][number]>) =>
    onChange({ ...value, checks: value.checks.map((c, j) => (j === i ? { ...c, ...patch } : c)) });
  const setField = (i: number, patch: Partial<BotEvaluation['fields'][number]>) =>
    onChange({ ...value, fields: value.fields.map((f, j) => (j === i ? { ...f, ...patch } : f)) });
  return (
    <div className="space-y-3 rounded-2xl bg-secondary/60 px-4 py-3">
      <span className="block">
        <span className="block text-sm font-medium">{t('evaluation.title')}</span>
        <span className="block text-xs text-muted-foreground">{t('evaluation.hint')}</span>
      </span>
      <div className="space-y-2">
        <span className="block text-xs font-medium">{t('evaluation.checks')}</span>
        {value.checks.map((c, i) => (
          <div key={c.id} className="flex items-center gap-2">
            <Input
              value={c.question}
              maxLength={300}
              placeholder={t('evaluation.checkPlaceholder')}
              aria-label={t('evaluation.checks')}
              onChange={(e) => setCheck(i, { question: e.target.value })}
              className="rounded-xl"
            />
            <Button
              type="button"
              size="icon"
              variant="ghost"
              title={t(c.notify ? 'evaluation.notifyOn' : 'evaluation.notifyOff')}
              aria-label={t(c.notify ? 'evaluation.notifyOn' : 'evaluation.notifyOff')}
              aria-pressed={c.notify}
              onClick={() => setCheck(i, { notify: !c.notify })}
            >
              {c.notify ? <Bell /> : <BellOff className="text-muted-foreground" />}
            </Button>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              aria-label={t('evaluation.remove')}
              onClick={() => onChange({ ...value, checks: value.checks.filter((_, j) => j !== i) })}
            >
              <Trash2 />
            </Button>
          </div>
        ))}
        {value.checks.length < EVALUATION_CHECKS_MAX && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() =>
              onChange({
                ...value,
                checks: [...value.checks, { id: freshId(all), question: '', notify: true }],
              })
            }
          >
            <Plus /> {t('evaluation.addCheck')}
          </Button>
        )}
      </div>
      <div className="space-y-2">
        <span className="block text-xs font-medium">{t('evaluation.fields')}</span>
        {value.fields.map((f, i) => (
          <div key={f.id} className="flex items-center gap-2">
            <Input
              value={f.name}
              maxLength={40}
              placeholder={t('evaluation.fieldName')}
              aria-label={t('evaluation.fieldName')}
              onChange={(e) => setField(i, { name: e.target.value })}
              className="w-36 shrink-0 rounded-xl"
            />
            <Input
              value={f.hint}
              maxLength={200}
              placeholder={t('evaluation.fieldHint')}
              aria-label={t('evaluation.fieldHint')}
              onChange={(e) => setField(i, { hint: e.target.value })}
              className="rounded-xl"
            />
            <Button
              type="button"
              size="icon"
              variant="ghost"
              aria-label={t('evaluation.remove')}
              onClick={() => onChange({ ...value, fields: value.fields.filter((_, j) => j !== i) })}
            >
              <Trash2 />
            </Button>
          </div>
        ))}
        {value.fields.length < EVALUATION_FIELDS_MAX && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() =>
              onChange({ ...value, fields: [...value.fields, { id: freshId(all), name: '', hint: '' }] })
            }
          >
            <Plus /> {t('evaluation.addField')}
          </Button>
        )}
      </div>
    </div>
  );
}

/** What the looks at the bot's conversations found, in the bot's panel; nothing for a bot that asks none. */
export function BotEvaluations({ bot }: { bot: Bot }) {
  const t = useT();
  const on = !!bot.evaluation && bot.evaluation.checks.length + bot.evaluation.fields.length > 0;
  const [flaggedOnly, setFlaggedOnly] = useState(false);
  const [open, setOpen] = useState<ConversationEvaluation | null>(null);
  const { data = [] } = useQuery({
    queryKey: ['evaluations', bot.id, flaggedOnly],
    queryFn: () => api.evaluations(bot.id, flaggedOnly),
    enabled: on,
  });
  if (!on) return null;
  const shown = data.slice(0, 8);
  return (
    <section>
      <div className="mb-2 flex items-center justify-between gap-2">
        <h4 className="text-sm font-semibold">{t('evaluation.panel')}</h4>
        <div className="flex items-center gap-1">
          <Button
            size="sm"
            variant={flaggedOnly ? 'secondary' : 'ghost'}
            aria-pressed={flaggedOnly}
            onClick={() => setFlaggedOnly(!flaggedOnly)}
          >
            {t('evaluation.flaggedOnly')}
          </Button>
          <Button size="sm" variant="ghost" asChild>
            <a href={api.evaluationsCsvUrl(bot.id)} download title={t('evaluation.download')}>
              <Download />
            </a>
          </Button>
        </div>
      </div>
      {shown.length === 0 && (
        <p className="rounded-2xl bg-secondary/60 px-4 py-3 text-sm text-muted-foreground">
          {t(flaggedOnly ? 'evaluation.noneFlagged' : 'evaluation.none')}
        </p>
      )}
      <div className="space-y-2">
        {shown.map((e) => (
          <EvaluationRow key={e.id} e={e} onOpen={() => setOpen(e)} />
        ))}
      </div>
      <Dialog open={!!open} onOpenChange={(v) => !v && setOpen(null)}>
        <DialogContent className="max-w-lg">{open && <EvaluationDetail e={open} />}</DialogContent>
      </Dialog>
    </section>
  );
}

function EvaluationRow({ e, onOpen }: { e: ConversationEvaluation; onOpen: () => void }) {
  const t = useT();
  const { dayLabel } = useFormat();
  const yes = e.checks.filter((c) => c.answer === 'yes').length;
  return (
    <button
      type="button"
      onClick={onOpen}
      className={cn(
        'flex w-full items-center gap-3 rounded-2xl bg-secondary/60 px-4 py-3 text-start text-sm hover:bg-secondary',
        e.flagged && 'ring-1 ring-destructive/40',
      )}
    >
      <span
        className={cn(
          'size-2 shrink-0 rounded-full',
          e.flagged ? 'bg-destructive' : 'bg-muted-foreground/40',
        )}
      />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{e.title || t('evaluation.untitled')}</span>
        <span className="block truncate text-xs text-muted-foreground">
          {t('evaluation.rowSummary', { yes, total: e.checks.length })} · {dayLabel(e.throughAt)}
        </span>
      </span>
    </button>
  );
}

function EvaluationDetail({ e }: { e: ConversationEvaluation }) {
  const t = useT();
  const answer = (a: ConversationEvaluation['checks'][number]['answer']) =>
    t(a === 'yes' ? 'evaluation.yes' : a === 'no' ? 'evaluation.no' : 'evaluation.unclear');
  return (
    <>
      <DialogHeader>
        <DialogTitle>{e.title || t('evaluation.untitled')}</DialogTitle>
      </DialogHeader>
      <div className="space-y-4 text-sm">
        {e.checks.length > 0 && (
          <ul className="space-y-2">
            {e.checks.map((c) => (
              <li key={c.id} className="flex items-start justify-between gap-4">
                <span className="min-w-0">{c.question}</span>
                <span
                  className={cn(
                    'shrink-0 font-medium',
                    c.answer === 'yes' && c.notify && 'text-destructive',
                    c.answer === 'unclear' && 'text-muted-foreground',
                  )}
                >
                  {answer(c.answer)}
                </span>
              </li>
            ))}
          </ul>
        )}
        {e.fields.length > 0 && (
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
            {e.fields.map((f) => (
              <div key={f.id} className="contents">
                <dt className="text-muted-foreground">{f.name}</dt>
                {/* What the conversation said, shown as plain text. */}
                <dd className="break-words whitespace-pre-wrap">{f.value || '—'}</dd>
              </div>
            ))}
          </dl>
        )}
        <Button
          size="sm"
          variant="secondary"
          onClick={() => {
            const ui = useUi.getState();
            ui.openChat(e.botId);
            ui.selectThread(e.threadId);
          }}
        >
          {t('evaluation.openConversation')}
        </Button>
      </div>
    </>
  );
}
