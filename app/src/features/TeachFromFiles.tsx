import type { Bot } from '@leafbot/shared';
import { useMutation } from '@tanstack/react-query';
import { FileText, Loader2, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { useT } from '@/i18n';
import { api } from '@/lib/api';
import type { Draft } from './TeachTask';

/** What the picker offers: text documents and recordings the server can read. */
const ACCEPT = '.md,.markdown,.txt,.text,.html,.htm,.mp4,.mov,.webm,.m4a,.mp3,.wav';
const MAX_FILES = 10;
const MAX_NOTES = 4000;

interface Picked {
  key: number;
  name: string;
  /** Read by the server: the text, or what went wrong. */
  state: 'reading' | 'ready' | 'failed';
  text?: string;
  error?: string;
}

/**
 * Teaching a task from what the person already has: a written procedure or a narrated recording,
 * with a note on what the task achieves. Each file is read by the server as it is added (a
 * recording is turned into text by speech to text), then the bot drafts a skill from them and says
 * which steps it could not do with what it has. The draft opens in the same review as a lesson.
 */
export function TeachFromFiles({
  bot,
  onClose,
  onDraft,
}: {
  bot: Bot;
  onClose(): void;
  onDraft(draft: Draft): void;
}) {
  const t = useT();
  const [files, setFiles] = useState<Picked[]>([]);
  const [notes, setNotes] = useState('');
  const next = useRef(0);
  const input = useRef<HTMLInputElement>(null);
  const change = (key: number, patch: Partial<Picked>) =>
    setFiles((all) => all.map((f) => (f.key === key ? { ...f, ...patch } : f)));
  const add = (list: FileList | null) => {
    for (const file of Array.from(list ?? []).slice(0, MAX_FILES - files.length)) {
      const key = next.current++;
      setFiles((all) => [...all, { key, name: file.name, state: 'reading' }]);
      api
        .readTeachSource(bot.id, file)
        .then((r) => change(key, { state: 'ready', text: r.text }))
        .catch((e: unknown) => change(key, { state: 'failed', error: (e as Error).message }));
    }
    if (input.current) input.current.value = '';
  };
  const ready = files.filter((f) => f.state === 'ready');
  const reading = files.some((f) => f.state === 'reading');
  const draft = useMutation({
    mutationFn: () =>
      api.draftSkill(bot.id, {
        sources: ready.map((f) => ({ name: f.name, text: f.text! })),
        notes,
      }),
    onSuccess: (d) => onDraft({ ...d, taught: [] }),
    onError: (e) => toast.error((e as Error).message),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex max-h-[85vh] flex-col overflow-hidden rounded-3xl sm:max-w-xl">
        <DialogTitle>{t('teach.filesTitle')}</DialogTitle>
        <DialogDescription>{t('teach.filesHint', { bot: bot.name })}</DialogDescription>
        <DialogBody className="space-y-3">
          <input
            ref={input}
            type="file"
            multiple
            accept={ACCEPT}
            className="hidden"
            onChange={(e) => add(e.target.files)}
          />
          <Button
            type="button"
            variant="secondary"
            className="rounded-full"
            disabled={files.length >= MAX_FILES}
            onClick={() => input.current?.click()}
          >
            <FileText /> {t('teach.filesPick')}
          </Button>
          <p className="text-xs text-muted-foreground">{t('teach.filesVideoNote')}</p>
          {files.length > 0 && (
            <ul className="space-y-1">
              {files.map((f) => (
                <li key={f.key} className="flex items-center gap-2 rounded-xl bg-muted px-3 py-1.5 text-sm">
                  {f.state === 'reading' && <Loader2 className="size-3.5 animate-spin" />}
                  <span className="min-w-0 flex-1 truncate">{f.name}</span>
                  {f.state === 'failed' && <span className="text-xs text-destructive">{f.error}</span>}
                  <button
                    type="button"
                    aria-label={t('common.remove')}
                    className="text-muted-foreground hover:text-foreground"
                    onClick={() => setFiles((all) => all.filter((x) => x.key !== f.key))}
                  >
                    <X className="size-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <Textarea
            value={notes}
            maxLength={MAX_NOTES}
            onChange={(e) => setNotes(e.target.value)}
            rows={4}
            placeholder={t('teach.filesNotes')}
            aria-label={t('teach.filesNotes')}
          />
        </DialogBody>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" className="rounded-full" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            className="rounded-full"
            disabled={draft.isPending || reading || (!ready.length && !notes.trim())}
            onClick={() => draft.mutate()}
          >
            {draft.isPending && <Loader2 className="animate-spin" />}
            {t(draft.isPending ? 'teach.filesDrafting' : 'teach.filesDraft')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
