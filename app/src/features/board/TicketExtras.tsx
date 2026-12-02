import { MAX_TICKET_LABELS, type Ticket } from '@leafbot/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, FileText, Paperclip, Plus, X } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useT } from '@/i18n';
import { api } from '@/lib/api';
import { useFormat } from '@/lib/format';

/** A label as a chip; `onRemove` adds the cross that takes it off. */
export function LabelChip({ label, onRemove }: { label: string; onRemove?(): void }) {
  const t = useT();
  return (
    <span className="inline-flex max-w-full items-center gap-1 rounded-md bg-secondary px-1.5 py-0.5 text-xs text-secondary-foreground">
      <span className="truncate">{label}</span>
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          aria-label={t('board.removeLabel', { label })}
          className="rounded text-muted-foreground hover:text-foreground"
        >
          <X className="size-3" />
        </button>
      )}
    </span>
  );
}

/** The labels of a ticket, set here: a word and Enter adds one, the cross takes one off. */
export function LabelsField({
  labels,
  known,
  onChange,
}: {
  labels: string[];
  /** Labels used elsewhere on the board, offered as the person types. */
  known: string[];
  onChange(labels: string[]): void;
}) {
  const t = useT();
  const [draft, setDraft] = useState('');
  const list = useId();
  const add = () => {
    const word = draft.trim().replace(/\s+/g, ' ');
    setDraft('');
    if (!word || labels.some((l) => l.toLocaleLowerCase() === word.toLocaleLowerCase())) return;
    onChange([...labels, word]);
  };
  return (
    <div className="flex min-h-8 flex-wrap items-center gap-1.5 px-2">
      {labels.map((l) => (
        <LabelChip key={l} label={l} onRemove={() => onChange(labels.filter((x) => x !== l))} />
      ))}
      {labels.length < MAX_TICKET_LABELS && (
        <>
          <input
            dir="auto"
            value={draft}
            maxLength={40}
            list={list}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={add}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ',') {
                e.preventDefault();
                add();
              } else if (e.key === 'Escape') setDraft('');
            }}
            placeholder={t('board.addLabel')}
            aria-label={t('board.addLabel')}
            data-own-escape={draft ? '' : undefined}
            className="h-6 min-w-24 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
          />
          <datalist id={list}>
            {known
              .filter((k) => !labels.some((l) => l.toLocaleLowerCase() === k.toLocaleLowerCase()))
              .map((k) => (
                <option key={k} value={k} />
              ))}
          </datalist>
        </>
      )}
    </div>
  );
}

/** The files on a ticket, with ways to add one: from this computer, or from the assignee's folders. */
export function FilesSection({ ticket }: { ticket: Ticket }) {
  const t = useT();
  const qc = useQueryClient();
  const { fileSize } = useFormat();
  const input = useRef<HTMLInputElement>(null);
  const [choosing, setChoosing] = useState(false);
  const files = ticket.files ?? [];
  const saved = (next: Ticket) => {
    qc.setQueryData<Ticket[]>(['tickets'], (old) => old?.map((k) => (k.id === next.id ? next : k)));
    void qc.invalidateQueries({ queryKey: ['tickets'] });
  };
  const fail = (e: Error) => toast.error(e.message);
  const upload = useMutation({
    mutationFn: (file: File) => api.uploadTicketFile(ticket.id, file.name, file),
    onSuccess: saved,
    onError: fail,
  });
  const remove = useMutation({
    mutationFn: (fileId: string) => api.removeTicketFile(ticket.id, fileId),
    onSuccess: saved,
    onError: fail,
  });
  return (
    <section className="space-y-1.5">
      <div className="flex h-6 items-center gap-2">
        <h3 className="text-xs font-medium text-muted-foreground">{t('board.files')}</h3>
        <span className="flex-1" />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              className="rounded-lg text-muted-foreground"
              aria-label={t('board.attach')}
              title={t('board.attach')}
              disabled={upload.isPending}
            >
              <Plus />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => input.current?.click()}>
              <Paperclip /> {t('board.attachUpload')}
            </DropdownMenuItem>
            <DropdownMenuItem disabled={!ticket.assigneeBotId} onSelect={() => setChoosing(true)}>
              <FileText /> {t('board.attachLibrary')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <input
          ref={input}
          type="file"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) upload.mutate(file);
          }}
        />
      </div>
      {files.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('board.noFiles')}</p>
      ) : (
        <ul className="space-y-1">
          {files.map((f) => (
            <li
              key={f.id}
              className="flex items-center gap-2 rounded-lg border bg-card px-2.5 py-1.5 text-sm"
            >
              <FileText className="size-4 shrink-0 text-muted-foreground" />
              <a
                href={api.ticketFileUrl(ticket.id, f.id)}
                download={f.name}
                className="min-w-0 flex-1 truncate hover:underline"
                title={t('board.downloadFile', { name: f.name })}
              >
                {f.name}
              </a>
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{fileSize(f.size)}</span>
              <Button
                asChild
                variant="ghost"
                size="icon-xs"
                className="shrink-0 rounded-lg text-muted-foreground"
              >
                <a
                  href={api.ticketFileUrl(ticket.id, f.id)}
                  download={f.name}
                  aria-label={t('board.downloadFile', { name: f.name })}
                >
                  <Download />
                </a>
              </Button>
              <Button
                variant="ghost"
                size="icon-xs"
                className="shrink-0 rounded-lg text-muted-foreground"
                aria-label={t('board.removeFile', { name: f.name })}
                disabled={remove.isPending}
                onClick={() => remove.mutate(f.id)}
              >
                <X />
              </Button>
            </li>
          ))}
        </ul>
      )}
      {choosing && ticket.assigneeBotId && (
        <LibraryPicker
          botId={ticket.assigneeBotId}
          onClose={() => setChoosing(false)}
          onPick={(path) =>
            api.attachTicketFile(ticket.id, ticket.assigneeBotId!, path).then(
              (next) => {
                saved(next);
                setChoosing(false);
              },
              (e: Error) => fail(e),
            )
          }
        />
      )}
    </section>
  );
}

/** The files in a bot's folders, to put one on the ticket. */
function LibraryPicker({
  botId,
  onClose,
  onPick,
}: {
  botId: string;
  onClose(): void;
  onPick(path: string): void;
}) {
  const t = useT();
  const { fileSize } = useFormat();
  const { data, isPending, error } = useQuery({
    queryKey: ['library', botId],
    queryFn: () => api.library(botId),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="rounded-2xl sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('board.attachLibrary')}</DialogTitle>
          <DialogDescription>{t('board.attachLibraryHint')}</DialogDescription>
        </DialogHeader>
        <div className="scroll-thin max-h-80 space-y-1 overflow-y-auto">
          {isPending && <p className="text-sm text-muted-foreground">{t('common.loading')}</p>}
          {error && <p className="text-sm text-destructive">{(error as Error).message}</p>}
          {data?.length === 0 && <p className="text-sm text-muted-foreground">{t('board.libraryEmpty')}</p>}
          {data?.map((f) => (
            <button
              key={f.path}
              type="button"
              onClick={() => onPick(f.path)}
              className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-start text-sm hover:bg-accent"
            >
              <FileText className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">{f.name}</span>
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{fileSize(f.size)}</span>
            </button>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
