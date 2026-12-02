import { AUDIT_KINDS, type AuditKind } from '@leafbot/shared';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useT } from '@/i18n';
import { api } from '@/lib/api';
import { useFormat } from '@/lib/format';
import { usePeople } from '@/lib/queries';
import { Card, Row } from './SettingsPage';

const ALL = 'all';

/** The server's own records, for those who look after it: who changed what, and how long chats are kept. */
export function RecordsTab() {
  return (
    <>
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
