import { AUDIT_KINDS, RETENTION_CHOICES, type AuditKind } from '@leafbot/shared';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useT } from '@/i18n';
import { api } from '@/lib/api';
import { useFormat } from '@/lib/format';
import { usePeople, useSettings } from '@/lib/queries';
import { Card, Row, useSaveSettings } from './SettingsPage';

const ALL = 'all';

/** The server's own records, for those who look after it: who changed what, and how long chats are kept. */
export function RecordsTab() {
  return (
    <>
      <RetentionCard />
      <AuditCard />
    </>
  );
}

/** Who changed what, newest first, narrowed by kind and by person, a page at a time. */
function AuditCard() {
  const t = useT();
  const f = useFormat();
  const { data: people = [] } = usePeople();
  const [kind, setKind] = useState<AuditKind | typeof ALL>(ALL);
  const [person, setPerson] = useState<string>(ALL);
  const q = useInfiniteQuery({
    queryKey: ['audit', kind, person],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api.audit({
        ...(kind !== ALL && { kind }),
        ...(person !== ALL && { person }),
        ...(pageParam && { cursor: pageParam }),
      }),
    getNextPageParam: (last) => last.next ?? undefined,
  });
  const entries = q.data?.pages.flatMap((p) => p.entries) ?? [];
  return (
    <Card title={t('audit.title')} hint={t('audit.hint')}>
      <div className="flex flex-wrap gap-2 px-4 py-3">
        <Select value={kind} onValueChange={(v) => setKind(v as AuditKind | typeof ALL)}>
          <SelectTrigger className="w-44">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>{t('audit.kind.all')}</SelectItem>
            {AUDIT_KINDS.map((k) => (
              <SelectItem key={k} value={k}>
                {t(`audit.kind.${k}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={person} onValueChange={setPerson}>
          <SelectTrigger className="w-44">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>{t('audit.allPeople')}</SelectItem>
            {people.map((p) => (
              <SelectItem key={p.id} value={p.id}>
                {p.displayName || p.username || p.id}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {q.data && !entries.length && <Row label={t('audit.empty')} />}
      {entries.map((e) => (
        <Row
          key={e.id}
          label={[t(`audit.action.${e.action}`), e.targetName].filter(Boolean).join(': ')}
          hint={[e.actorName ?? t('audit.server'), f.dayLabel(e.at), e.fields.join(', ')]
            .filter(Boolean)
            .join(' · ')}
        />
      ))}
      {q.hasNextPage && (
        <div className="px-4 py-3">
          <Button
            variant="secondary"
            size="sm"
            className="rounded-full"
            disabled={q.isFetchingNextPage}
            onClick={() => void q.fetchNextPage()}
          >
            {t('audit.more')}
          </Button>
        </div>
      )}
    </Card>
  );
}

/**
 * How long idle conversations are kept. Turning a period on first shows how many conversations
 * and messages it deletes at once, so nothing is lost by surprise; pinned ones stay.
 */
function RetentionCard() {
  const t = useT();
  const { data: settings } = useSettings();
  const save = useSaveSettings();
  const days = settings?.retentionDays ?? 0;
  const choose = async (value: string) => {
    const next = Number(value);
    if (next > 0) {
      try {
        const p = await api.retentionPreview(next);
        if (!confirm(t('retention.confirm', { days: next, threads: p.threads, messages: p.messages })))
          return;
      } catch (e) {
        toast.error((e as Error).message);
        return;
      }
    }
    save.mutate({ retentionDays: next });
  };
  return (
    <Card title={t('retention.title')} hint={t('retention.hint')}>
      <Row label={t('retention.label')}>
        <Select value={String(days)} onValueChange={(v) => void choose(v)}>
          <SelectTrigger className="w-44">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {RETENTION_CHOICES.map((n) => (
              <SelectItem key={n} value={String(n)}>
                {n === 0 ? t('retention.off') : t('retention.days', { days: n })}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Row>
    </Card>
  );
}
