import type { Memory } from '@leafbot/shared';
import { MEMORY_REVIEW_STEPS } from '@leafbot/shared';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, Pencil, Pin, RotateCcw, ShieldCheck, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { useT } from '@/i18n';
import { api, ApiError } from '@/lib/api';
import { useFormat } from '@/lib/format';
import { historyText, historyWho, noteExpired, untilDay, untilEndOfDay } from '@/lib/memoryNotes';
import { useBots, useManagesServer, useSession, useSettings } from '@/lib/queries';
import { cn } from '@/lib/utils';
import { NoteSource } from './NoteSource';
import { Card, Row, useSaveSettings } from './SettingsPage';

/** The interval a looking back starts with when the person turns it on. */
const REVIEW_DEFAULT = 20;

/** What the person changes of a note from its row. */
export type NotePatch = {
  content?: string;
  validUntil?: string | null;
  kind?: Memory['kind'];
  address?: string | null;
  state?: Memory['state'];
};

/** The choice for a note about no one thing, in the kind picker (a picker item needs a value). */
const PLAIN = 'plain';
const KINDS = ['person', 'org', 'project'] as const;

/** The start of a tied note's words, enough to know it by. */
const truncateNote = (s: string) => (s.length > 60 ? `${s.slice(0, 59)}…` : s);

/**
 * One note: its words, a pin, an edit and a delete. Editing turns the line into a box (Enter
 * saves, Escape leaves it) with a date the note is true until, which can be cleared; the save
 * carries the version the person began on, so a note changed meanwhile is not overwritten.
 */
export function NoteRow({
  m,
  hint,
  onSave,
  onPin,
  onForget,
  onVerify,
  tiedTo,
}: {
  m: Memory;
  hint?: string;
  onSave: (m: Memory, patch: NotePatch) => Promise<unknown>;
  onPin: (m: Memory) => void;
  onForget: (m: Memory) => void;
  /** The person says a note written from outside text is right. */
  onVerify?: (m: Memory) => void;
  /** The notes tied to this one, either way, among those listed. */
  tiedTo?: (m: Memory) => Memory[];
}) {
  const t = useT();
  const { calendarDay } = useFormat();
  const [draft, setDraft] = useState<string | null>(null);
  // The date field's own text: a day, or empty for no end.
  const [until, setUntil] = useState('');
  const [kind, setKind] = useState<string>(PLAIN);
  const [address, setAddress] = useState('');
  const [busy, setBusy] = useState(false);
  const tied = tiedTo?.(m) ?? [];
  if (draft !== null) {
    const addressed = kind === 'person' || kind === 'org';
    const submit = () => {
      const content = draft.trim();
      if (!content || busy) return;
      const before = m.validUntil ? untilDay(m.validUntil) : '';
      const nextKind = kind === PLAIN ? null : (kind as NonNullable<Memory['kind']>);
      const nextAddress = addressed ? address.trim() || null : null;
      const patch: NotePatch = {
        ...(content !== m.content && { content }),
        // A day left as it was keeps the exact time the bot gave.
        ...(until !== before && { validUntil: until ? untilEndOfDay(until) : null }),
        ...(nextKind !== (m.kind ?? null) && { kind: nextKind }),
        ...(nextAddress !== (m.address ?? null) && { address: nextAddress }),
      };
      if (!Object.keys(patch).length) return setDraft(null);
      setBusy(true);
      onSave(m, patch)
        .then(() => setDraft(null))
        // A note changed meanwhile: the list is already fetched again, so leave the stale draft.
        .catch((e) => e instanceof ApiError && e.status === 409 && setDraft(null))
        .finally(() => setBusy(false));
    };
    return (
      <form
        className="flex flex-wrap items-center gap-2 px-4 py-3"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <Input
          autoFocus
          value={draft}
          maxLength={2000}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), setDraft(null))}
          aria-label={t('memory.edit')}
          className="min-w-40 flex-1 rounded-full"
        />
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          {t('memory.validUntil')}
          <Input
            type="date"
            value={until}
            onChange={(e) => setUntil(e.target.value)}
            className="w-40 rounded-full"
          />
          {until && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="rounded-full"
              onClick={() => setUntil('')}
            >
              {t('memory.validUntilClear')}
            </Button>
          )}
        </label>
        <Select value={kind} onValueChange={setKind}>
          <SelectTrigger className="w-40 rounded-full" aria-label={t('memory.kind')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={PLAIN}>{t('memory.kindNone')}</SelectItem>
            {KINDS.map((k) => (
              <SelectItem key={k} value={k}>
                {t(`memory.kind.${k}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {addressed && (
          <Input
            value={address}
            maxLength={320}
            onChange={(e) => setAddress(e.target.value)}
            placeholder={t(kind === 'org' ? 'memory.domainPlaceholder' : 'memory.addressPlaceholder')}
            aria-label={t('memory.address')}
            className="w-56 rounded-full"
          />
        )}
        <Button className="rounded-full" size="sm" disabled={busy || !draft.trim()}>
          {t('common.save')}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="rounded-full"
          onClick={() => setDraft(null)}
        >
          {t('common.cancel')}
        </Button>
      </form>
    );
  }
  return (
    <div className="flex min-h-14 flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
      <div className="min-w-40 flex-1">
        <div className="flex items-start gap-1.5 text-sm">
          {m.pinned && (
            <>
              <Pin className="mt-0.5 size-3.5 shrink-0 fill-current text-muted-foreground" aria-hidden />
              <span className="sr-only">{t('memory.pinned')}</span>
            </>
          )}
          <span className="min-w-0 break-words">{m.site ? `${m.site} · ${m.content}` : m.content}</span>
        </div>
        {hint && <div className="text-xs text-muted-foreground">{hint}</div>}
        {m.kind && (
          <div className="text-xs text-muted-foreground">
            {[t(`memory.kind.${m.kind}`), m.address, m.state && t(`memory.state.${m.state}`)]
              .filter(Boolean)
              .join(' · ')}
          </div>
        )}
        {tied.length > 0 && (
          <div className="text-xs break-words text-muted-foreground">
            {t('memory.tied', { notes: tied.map((x) => truncateNote(x.content)).join('; ') })}
          </div>
        )}
        {m.unverified && <div className="text-xs text-muted-foreground">{t('memory.unverified')}</div>}
        {!!m.wrongCount && (
          <div className="text-xs text-muted-foreground">
            {t('memory.wrongCount', { count: m.wrongCount })}
          </div>
        )}
        {m.validUntil && (
          <div className="text-xs text-muted-foreground">
            {t(noteExpired(m) ? 'memory.expiredOn' : 'memory.validUntilOn', {
              date: calendarDay(untilDay(m.validUntil), true),
            })}
          </div>
        )}
      </div>
      <NoteSource m={m} />
      <div className="flex items-center">
        {m.state && (
          <Button
            variant="ghost"
            size="icon"
            className="size-8 rounded-full"
            onClick={() => void onSave(m, { state: null })}
            aria-label={t('memory.markCurrent')}
            title={t('memory.markCurrent')}
          >
            <RotateCcw className="size-4" />
          </Button>
        )}
        {m.unverified && onVerify && (
          <Button
            variant="ghost"
            size="icon"
            className="size-8 rounded-full"
            onClick={() => onVerify(m)}
            aria-label={t('memory.verify')}
            title={t('memory.verify')}
          >
            <ShieldCheck className="size-4" />
          </Button>
        )}
        <Button
          variant="ghost"
          size="icon"
          className="size-8 rounded-full"
          onClick={() => onPin(m)}
          aria-pressed={!!m.pinned}
          aria-label={m.pinned ? t('memory.unpin') : t('memory.pin')}
          title={m.pinned ? t('memory.unpin') : t('memory.pin')}
        >
          <Pin className={cn('size-4', m.pinned && 'fill-current')} />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="size-8 rounded-full"
          onClick={() => {
            setDraft(m.content);
            setUntil(m.validUntil ? untilDay(m.validUntil) : '');
            setKind(m.kind ?? PLAIN);
            setAddress(m.address ?? '');
          }}
          aria-label={t('memory.edit')}
          title={t('memory.edit')}
        >
          <Pencil className="size-4" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="size-8 rounded-full"
          onClick={() => onForget(m)}
          aria-label={t('common.delete')}
        >
          <Trash2 className="size-4" />
        </Button>
      </div>
    </div>
  );
}

/** What happened to the notes lately; read from the server only once opened. */
export function MemoryHistory() {
  const t = useT();
  const { dayLabel } = useFormat();
  const { data: bots = [] } = useBots();
  const me = useSession().data?.user?.id;
  const [open, setOpen] = useState(false);
  const { data: lines = [], isPending } = useQuery({
    queryKey: ['memory', 'history'],
    queryFn: api.memoryHistory,
    enabled: open,
  });
  return (
    <section className="mb-6">
      <h3 className="mb-2 px-1 text-sm font-medium text-muted-foreground">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="flex items-center gap-1"
        >
          <ChevronRight className={cn('size-4 transition-transform', open && 'rotate-90')} />
          {t('memory.history')}
        </button>
      </h3>
      {open && (
        <div className="divide-y rounded-2xl border bg-card/50">
          {!isPending && lines.length === 0 && (
            <div className="px-4 py-3 text-sm text-muted-foreground">{t('memory.historyEmpty')}</div>
          )}
          {[...lines].reverse().map((l) => (
            <Row
              key={l.id}
              label={historyText(l, t)}
              hint={`${historyWho(l, me, bots, t)} · ${dayLabel(l.createdAt)}`}
            />
          ))}
        </div>
      )}
    </section>
  );
}

/** Whether bots look back at conversations for lasting facts, and how often. */
export function LearnSetting() {
  const t = useT();
  const { data: settings } = useSettings();
  const save = useSaveSettings();
  const manages = useManagesServer();
  const every = settings?.memoryReviewEvery;
  // A server older than the setting does not offer it; it is the server's, so only those who look
  // after the server may change it.
  if (every === undefined || !manages) return null;
  return (
    <Card>
      <Row label={t('memory.learn')} hint={t('memory.learnHint')}>
        <Switch
          checked={every > 0}
          aria-label={t('memory.learn')}
          onCheckedChange={(on) => save.mutate({ memoryReviewEvery: on ? REVIEW_DEFAULT : 0 })}
        />
      </Row>
      {every > 0 && (
        <Row label={t('memory.learnEvery')}>
          <Select value={String(every)} onValueChange={(v) => save.mutate({ memoryReviewEvery: Number(v) })}>
            <SelectTrigger className="w-44 rounded-full" aria-label={t('memory.learnEvery')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {MEMORY_REVIEW_STEPS.filter((n) => n > 0).map((n) => (
                <SelectItem key={n} value={String(n)}>
                  {t('memory.learnEveryChoice', { count: n })}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Row>
      )}
    </Card>
  );
}
