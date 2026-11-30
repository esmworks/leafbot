import {
  NUMBER_BASELINE_MIN,
  NUMBER_WINDOW_MAX,
  ROUTINE_CONDITION_MAX,
  type RoutineCondition,
  type RoutineConditionCheck,
} from '@leafbot/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { useT } from '@/i18n';
import { api } from '@/lib/api';
import { useConnections } from '@/lib/queries';
import { Field } from './Field';

type Kind = RoutineConditionCheck['kind'];
const KINDS: Kind[] = ['files', 'email', 'whatsapp', 'table', 'tool', 'page', 'number'];

/** A first check of each kind, with the values the server would fill in. */
function blank(kind: Kind): RoutineConditionCheck {
  switch (kind) {
    case 'files':
      return { kind, folder: 'bot', pattern: '', min: 1, withinHours: null, absent: false };
    case 'email':
      return { kind, filter: '', withinHours: 0, ask: '', absent: false };
    case 'whatsapp':
      return { kind, filter: '', withinHours: 0, absent: false };
    case 'table':
      return { kind, tableId: '', filter: '', ask: '', absent: false };
    case 'tool':
      return { kind, connectionId: '', tool: '', args: {}, filter: '', contains: '', ask: '', absent: false };
    case 'page':
      return { kind, url: '', contains: '', ask: '', absent: false };
    case 'number':
      return {
        kind,
        from: 'tool',
        connectionId: '',
        tool: '',
        args: {},
        url: '',
        path: '',
        op: 'above',
        than: 'value',
        threshold: 0,
        window: 10,
        absent: false,
      };
  }
}

/** The whole number a field holds, or the fallback while it is empty. */
function whole(v: string, fallback: number): number {
  const n = Math.trunc(Number(v));
  return v.trim() === '' || !Number.isFinite(n) ? fallback : n;
}

const mono = 'rounded-xl font-mono text-xs';

/**
 * What must hold, checked with no AI (but for a check's question to a small model), before a
 * scheduled run starts: a switch that opens up to five checks, how often to look again, and the note sent when it never held. A run started by
 * hand or by an event does not look at it.
 */
export function ConditionFields({
  botId,
  value,
  onChange,
}: {
  botId: string;
  value: RoutineCondition | null;
  onChange(next: RoutineCondition | null): void;
}) {
  const t = useT();
  const on = !!value;
  const checks = value?.checks ?? [];
  const set = (patch: Partial<RoutineCondition>) => value && onChange({ ...value, ...patch });
  const setCheck = (i: number, next: RoutineConditionCheck) =>
    set({ checks: checks.map((c, k) => (k === i ? next : c)) });
  return (
    <>
      <label className="flex items-start gap-3 rounded-2xl bg-secondary/60 px-3 py-2">
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium">{t('routine.condition')}</span>
          <span className="block text-xs text-muted-foreground">{t('routine.conditionHint')}</span>
        </span>
        <Switch
          checked={on}
          onCheckedChange={(v) =>
            onChange(
              v ? { checks: [blank('files')], recheckMinutes: 0, recheckUntil: '', otherwise: '' } : null,
            )
          }
        />
      </label>
      {value && (
        <div className="space-y-3 rounded-2xl bg-secondary/60 px-3 py-3">
          {checks.map((c, i) => (
            <CheckFields
              key={i}
              botId={botId}
              check={c}
              onChange={(next) => setCheck(i, next)}
              onRemove={
                checks.length > 1 ? () => set({ checks: checks.filter((_, k) => k !== i) }) : undefined
              }
            />
          ))}
          {checks.length < ROUTINE_CONDITION_MAX && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="rounded-full"
              onClick={() => set({ checks: [...checks, blank('files')] })}
            >
              <Plus /> {t('routine.conditionAdd')}
            </Button>
          )}
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <span className="flex-1">{t('routine.conditionRecheck')}</span>
            <Switch
              checked={value.recheckMinutes > 0}
              onCheckedChange={(v) =>
                set(
                  v ? { recheckMinutes: 30, recheckUntil: '18:00' } : { recheckMinutes: 0, recheckUntil: '' },
                )
              }
            />
          </label>
          {value.recheckMinutes > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span>{t('routine.conditionEvery')}</span>
              <Input
                type="number"
                min={1}
                max={180}
                value={value.recheckMinutes}
                onChange={(e) =>
                  set({ recheckMinutes: Math.min(180, Math.max(1, whole(e.target.value, 1))) })
                }
                className="h-8 w-20 rounded-xl text-sm"
                aria-label={t('routine.conditionEvery')}
              />
              <span>{t('routine.conditionUntil')}</span>
              <Input
                type="time"
                value={value.recheckUntil}
                onChange={(e) => set({ recheckUntil: e.target.value })}
                className="h-8 w-28 rounded-xl text-sm"
                aria-label={t('routine.conditionUntil')}
              />
            </div>
          )}
          <Field label={t('routine.conditionOtherwise')}>
            <Textarea
              value={value.otherwise}
              onChange={(e) => set({ otherwise: e.target.value })}
              rows={2}
              maxLength={2000}
              placeholder={t('routine.conditionOtherwisePlaceholder')}
              className="rounded-xl"
            />
            <p className="mt-1 text-xs text-muted-foreground">{t('routine.conditionOtherwiseHint')}</p>
          </Field>
        </div>
      )}
    </>
  );
}

/** One check: its kind, the fields of that kind, and whether it holds when what it looks for is missing. */
function CheckFields({
  botId,
  check: c,
  onChange,
  onRemove,
}: {
  botId: string;
  check: RoutineConditionCheck;
  onChange(next: RoutineConditionCheck): void;
  onRemove?: () => void;
}) {
  const t = useT();
  return (
    <div className="space-y-2 rounded-xl bg-background/60 p-3">
      <div className="flex items-center gap-2">
        <Select value={c.kind} onValueChange={(v) => v !== c.kind && onChange(blank(v as Kind))}>
          <SelectTrigger className="w-full rounded-xl" aria-label={t('routine.conditionKind')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {KINDS.map((k) => (
              <SelectItem key={k} value={k}>
                {t(`routine.conditionKind.${k}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {onRemove && (
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="shrink-0 rounded-full"
            onClick={onRemove}
            aria-label={t('common.remove')}
          >
            <Trash2 className="size-4" />
          </Button>
        )}
      </div>
      {c.kind === 'files' && (
        <>
          <Select value={c.folder} onValueChange={(v) => onChange({ ...c, folder: v as 'bot' | 'group' })}>
            <SelectTrigger className="w-full rounded-xl" aria-label={t('routine.conditionFolder')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="bot">{t('routine.conditionFolder.bot')}</SelectItem>
              <SelectItem value="group">{t('routine.conditionFolder.group')}</SelectItem>
            </SelectContent>
          </Select>
          <Input
            value={c.pattern}
            onChange={(e) => onChange({ ...c, pattern: e.target.value })}
            placeholder={t('routine.conditionPatternPlaceholder')}
            maxLength={300}
            className={mono}
            spellCheck={false}
          />
          <Num
            label={t('routine.conditionMin')}
            value={c.min}
            min={1}
            max={1000}
            onChange={(n) => onChange({ ...c, min: n ?? 1 })}
          />
          <Num
            label={t('routine.conditionWithinHours')}
            value={c.withinHours}
            min={0}
            max={720}
            optional
            onChange={(n) => onChange({ ...c, withinHours: n })}
          />
        </>
      )}
      {(c.kind === 'email' || c.kind === 'whatsapp') && (
        <>
          <Textarea
            value={c.filter}
            onChange={(e) => onChange({ ...c, filter: e.target.value })}
            rows={2}
            maxLength={2000}
            placeholder={t(
              c.kind === 'email' ? 'routine.emailFilterPlaceholder' : 'routine.conditionWhatsappPlaceholder',
            )}
            className={mono}
            spellCheck={false}
          />
          <p className="text-xs text-muted-foreground">
            {t(c.kind === 'email' ? 'routine.emailFilterHint' : 'routine.conditionWhatsappHint')}
          </p>
          <Num
            label={t('routine.conditionWithinHoursMidnight')}
            value={c.withinHours}
            min={0}
            max={720}
            onChange={(n) => onChange({ ...c, withinHours: n ?? 0 })}
          />
        </>
      )}
      {c.kind === 'table' && <TableCheck botId={botId} check={c} onChange={onChange} />}
      {c.kind === 'tool' && <ToolCheck botId={botId} check={c} onChange={onChange} />}
      {c.kind === 'number' && <NumberCheck botId={botId} check={c} onChange={onChange} />}
      {c.kind === 'page' && (
        <>
          <Input
            value={c.url}
            onChange={(e) => onChange({ ...c, url: e.target.value })}
            placeholder={t('routine.watchUrlPlaceholder')}
            inputMode="url"
            maxLength={2000}
            className="rounded-xl"
          />
          <Input
            value={c.contains}
            onChange={(e) => onChange({ ...c, contains: e.target.value })}
            placeholder={t('routine.conditionContainsPlaceholder')}
            maxLength={500}
            className="rounded-xl"
          />
        </>
      )}
      {/* By kind: a check kept before questions came has no `ask` at all, and still takes one. */}
      {(c.kind === 'email' || c.kind === 'table' || c.kind === 'tool' || c.kind === 'page') && (
        <Field label={t('routine.conditionAsk')}>
          <Input
            value={(c.ask as string | undefined) ?? ''}
            onChange={(e) => onChange({ ...c, ask: e.target.value })}
            placeholder={t('routine.conditionAskPlaceholder')}
            maxLength={500}
            className="rounded-xl"
          />
          <p className="mt-1 text-xs text-muted-foreground">{t('routine.conditionAskHint')}</p>
        </Field>
      )}
      {c.kind !== 'number' && (
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          <span className="flex-1">{t('routine.conditionAbsent')}</span>
          <Switch checked={c.absent} onCheckedChange={(v) => onChange({ ...c, absent: v })} />
        </label>
      )}
    </div>
  );
}

/** A number beside its label; an optional one may be left empty. */
function Num({
  label,
  value,
  min,
  max,
  optional,
  onChange,
}: {
  label: string;
  value: number | null;
  min: number;
  max: number;
  optional?: boolean;
  onChange(n: number | null): void;
}) {
  return (
    <label className="flex items-center gap-2 text-xs text-muted-foreground">
      <span className="flex-1">{label}</span>
      <Input
        type="number"
        min={min}
        max={max}
        value={value ?? ''}
        onChange={(e) =>
          onChange(
            e.target.value.trim() === '' && optional
              ? null
              : Math.min(max, Math.max(min, whole(e.target.value, min))),
          )
        }
        className="h-8 w-24 rounded-xl text-sm"
      />
    </label>
  );
}

function TableCheck({
  botId,
  check: c,
  onChange,
}: {
  botId: string;
  check: Extract<RoutineConditionCheck, { kind: 'table' }>;
  onChange(next: RoutineConditionCheck): void;
}) {
  const t = useT();
  const { data: tables = [] } = useQuery({
    queryKey: ['tables', botId],
    queryFn: () => api.botTables(botId),
  });
  // A table the list does not show (removed since) keeps its place until another is picked.
  const known = !c.tableId || tables.some((x) => x.id === c.tableId);
  return (
    <>
      <Select value={c.tableId || undefined} onValueChange={(v) => onChange({ ...c, tableId: v })}>
        <SelectTrigger className="w-full rounded-xl" aria-label={t('routine.conditionTable')}>
          <SelectValue placeholder={t('routine.conditionTable')} />
        </SelectTrigger>
        <SelectContent>
          {!known && <SelectItem value={c.tableId}>{t('routine.conditionTableUnknown')}</SelectItem>}
          {tables.map((x) => (
            <SelectItem key={x.id} value={x.id}>
              {x.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Textarea
        value={c.filter}
        onChange={(e) => onChange({ ...c, filter: e.target.value })}
        rows={2}
        maxLength={2000}
        placeholder={t('routine.tableFilterPlaceholder')}
        className={mono}
        spellCheck={false}
      />
      <p className="text-xs text-muted-foreground">{t('routine.tableFilterHint')}</p>
    </>
  );
}

function ToolCheck({
  botId,
  check: c,
  onChange,
}: {
  botId: string;
  check: Extract<RoutineConditionCheck, { kind: 'tool' }>;
  onChange(next: RoutineConditionCheck): void;
}) {
  const t = useT();
  return (
    <>
      <ToolPicker
        botId={botId}
        connectionId={c.connectionId}
        tool={c.tool}
        args={c.args}
        onPick={(connectionId, tool) => onChange({ ...c, connectionId, tool, args: {} })}
      />
      <Textarea
        value={c.filter}
        onChange={(e) => onChange({ ...c, filter: e.target.value })}
        rows={2}
        maxLength={2000}
        placeholder={t('routine.conditionToolFilterPlaceholder')}
        className={mono}
        spellCheck={false}
      />
      <Input
        value={c.contains}
        onChange={(e) => onChange({ ...c, contains: e.target.value })}
        placeholder={t('routine.conditionContainsPlaceholder')}
        maxLength={500}
        className="rounded-xl"
      />
      <p className="text-xs text-muted-foreground">{t('routine.conditionToolHint')}</p>
    </>
  );
}

/** A read-only tool of a connection this bot may use, with the arguments it is called with. */
function ToolPicker({
  botId,
  connectionId,
  tool,
  args,
  onPick,
}: {
  botId: string;
  connectionId: string;
  tool: string;
  args: Record<string, unknown>;
  onPick(connectionId: string, tool: string): void;
}) {
  const t = useT();
  const { data: connections = [] } = useConnections();
  // Only tools that read, of connections this bot may use; the server checks the same on save.
  const options = connections
    .filter((x) => x.allBots || x.botIds.includes(botId))
    .flatMap((x) =>
      x.tools
        .filter((one) => one.kind === 'read' && one.enabled)
        .map((one) => ({
          value: `${x.id}\n${one.name}`,
          label: `${x.name} · ${one.title || one.name}`,
        })),
    );
  const current = `${connectionId}\n${tool}`;
  const known = !tool || options.some((o) => o.value === current);
  const shown = Object.keys(args).length ? JSON.stringify(args) : null;
  return (
    <>
      <Select
        value={tool ? current : undefined}
        onValueChange={(v) => {
          const [nextConnection = '', nextTool = ''] = v.split('\n');
          // Another tool takes other arguments, so the old ones go.
          if (v !== current) onPick(nextConnection, nextTool);
        }}
      >
        <SelectTrigger className="w-full rounded-xl" aria-label={t('routine.conditionTool')}>
          <SelectValue placeholder={t('routine.conditionTool')} />
        </SelectTrigger>
        <SelectContent>
          {!known && <SelectItem value={current}>{`${connectionId} · ${tool}`}</SelectItem>}
          {options.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {shown && <code className="block break-all font-mono text-[11px] text-muted-foreground">{shown}</code>}
    </>
  );
}

/**
 * A number read from an app's tool or a page, compared with a threshold or with the average of
 * the readings of earlier slots.
 */
function NumberCheck({
  botId,
  check: c,
  onChange,
}: {
  botId: string;
  check: Extract<RoutineConditionCheck, { kind: 'number' }>;
  onChange(next: RoutineConditionCheck): void;
}) {
  const t = useT();
  // The threshold as typed, so a minus sign or a decimal point on its way is not lost.
  const [threshold, setThreshold] = useState(String(c.threshold));
  const average = c.than === 'average';
  return (
    <>
      <Select
        value={c.from}
        onValueChange={(v) => v !== c.from && onChange({ ...c, from: v as 'tool' | 'page' })}
      >
        <SelectTrigger className="w-full rounded-xl" aria-label={t('routine.numberFrom')}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="tool">{t('routine.numberFrom.tool')}</SelectItem>
          <SelectItem value="page">{t('routine.numberFrom.page')}</SelectItem>
        </SelectContent>
      </Select>
      {c.from === 'tool' ? (
        <ToolPicker
          botId={botId}
          connectionId={c.connectionId}
          tool={c.tool}
          args={c.args}
          onPick={(connectionId, tool) => onChange({ ...c, connectionId, tool, args: {} })}
        />
      ) : (
        <Input
          value={c.url}
          onChange={(e) => onChange({ ...c, url: e.target.value })}
          placeholder={t('routine.watchUrlPlaceholder')}
          inputMode="url"
          maxLength={2000}
          className="rounded-xl"
        />
      )}
      <Input
        value={c.path}
        onChange={(e) => onChange({ ...c, path: e.target.value })}
        placeholder={t('routine.numberPathPlaceholder')}
        maxLength={300}
        className={mono}
        spellCheck={false}
      />
      <Select
        value={c.than}
        onValueChange={(v) => {
          const than = v as 'value' | 'average';
          // Both ways only against the average; a plain threshold says which side.
          onChange({ ...c, than, op: than === 'value' && c.op === 'either' ? 'above' : c.op });
        }}
      >
        <SelectTrigger className="w-full rounded-xl" aria-label={t('routine.numberThan')}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="value">{t('routine.numberThan.value')}</SelectItem>
          <SelectItem value="average">{t('routine.numberThan.average')}</SelectItem>
        </SelectContent>
      </Select>
      <div className="flex items-center gap-2">
        <Select value={c.op} onValueChange={(v) => onChange({ ...c, op: v as typeof c.op })}>
          <SelectTrigger className="w-full rounded-xl" aria-label={t('routine.numberOp')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="above">{t('routine.numberOp.above')}</SelectItem>
            <SelectItem value="below">{t('routine.numberOp.below')}</SelectItem>
            {average && <SelectItem value="either">{t('routine.numberOp.either')}</SelectItem>}
          </SelectContent>
        </Select>
        <Input
          type="number"
          step="any"
          min={average ? 0 : undefined}
          value={threshold}
          onChange={(e) => {
            setThreshold(e.target.value);
            const n = Number(e.target.value);
            if (e.target.value.trim() !== '' && Number.isFinite(n)) onChange({ ...c, threshold: n });
          }}
          className="h-9 w-28 shrink-0 rounded-xl text-sm"
          aria-label={t(average ? 'routine.numberPercent' : 'routine.numberThreshold')}
        />
        {average && <span className="text-sm text-muted-foreground">%</span>}
      </div>
      {average && (
        <Num
          label={t('routine.numberWindow')}
          value={c.window}
          min={NUMBER_BASELINE_MIN}
          max={NUMBER_WINDOW_MAX}
          onChange={(n) => onChange({ ...c, window: n ?? 10 })}
        />
      )}
      <p className="text-xs text-muted-foreground">
        {t(average ? 'routine.numberAverageHint' : 'routine.numberHint')}
      </p>
    </>
  );
}
