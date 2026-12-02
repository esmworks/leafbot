import type {
  Approval,
  EmailPreview,
  MailCardContext,
  MailCardEdits,
  MailDraftRef,
  MailSender,
  Message,
} from '@leafbot/shared';
import { Ban, ChevronDown, ExternalLink, Mail, Paperclip, Pencil, Send, TriangleAlert } from 'lucide-react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useT, type T } from '@/i18n';
import { htmlPreviewDocument } from '@/lib/preview';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { api } from '@/lib/api';
import { useMailCard, useMailDraft, useMailSender } from '@/lib/queries';
import { cn } from '@/lib/utils';

/** The tallest a mail's formatted body is drawn before it scrolls inside the card. */
const MAX_BODY_HEIGHT = 480;
/** A signature with a banner runs tall; it shows whole up to this. */
const MAX_SIGNATURE_HEIGHT = 900;

/**
 * A mail a bot asks to send through a connected app, shown as the mail itself: who gets it, the
 * subject and the body, with the button that sends it. Once answered it folds to one line that
 * opens the mail again.
 */
export function EmailApprovalCard({
  a,
  mail,
  service,
  connectionId,
  notes,
  offerAlways,
  busy,
  onDecide,
}: {
  a: Approval;
  mail: EmailPreview;
  /** The connection the mail goes from. */
  service?: string;
  /** Its id, to ask who it sends as. */
  connectionId?: string;
  /** Why the card asks: a rule, the review's reason, outside text. */
  notes?: ReactNode;
  /** "Always allow" is offered: no rule asks for every time, and no outside text started the run. */
  offerAlways: boolean;
  busy: boolean;
  onDecide(d: { decision: 'allow' | 'deny'; remember?: boolean; mail?: MailCardEdits }): void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const pending = a.status === 'pending';
  const { data: card } = useMailCard(a.id, pending);
  const { data: sender } = useMailSender(connectionId);
  // What the person changes on the card before sending; it goes with their yes.
  const [signature, setSignature] = useState(mail.signature);
  const [from, setFrom] = useState(mail.from ?? '');
  const [copies, setCopies] = useState(mail.separateCopies);
  const editable = !!card?.editable;
  const edits = (): MailCardEdits | undefined => {
    if (!editable) return undefined;
    const e: MailCardEdits = {};
    if (signature !== mail.signature) e.includeSignature = signature;
    if (from !== (mail.from ?? '')) e.from = from;
    if (copies !== mail.separateCopies) e.separateCopies = copies;
    return Object.keys(e).length ? e : undefined;
  };
  const allow = (remember?: boolean) =>
    onDecide({ decision: 'allow', ...(remember && { remember }), ...(edits() && { mail: edits() }) });
  const draft = mail.kind === 'draft';
  if (a.status !== 'pending') {
    return (
      <div className="max-w-(--bubble-width) rounded-3xl border bg-card">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          className="flex w-full min-w-0 items-center gap-3 px-5 py-3 text-start text-[15px]"
        >
          <Mail className="size-4 shrink-0 text-muted-foreground" />
          <span className="shrink-0 font-medium">{t(`email.kind.${mail.kind}`)}</span>
          <span className="min-w-0 flex-1 truncate text-muted-foreground">
            {[statusText(a, draft, t), mail.subject, mail.to.join(', ')].filter(Boolean).join(' · ')}
          </span>
          <ChevronDown
            className={cn('size-4 shrink-0 text-muted-foreground transition-transform', open && 'rotate-180')}
          />
        </button>
        {open && (
          <div className="border-t px-5 pt-3 pb-4">
            <MailBody mail={mail} service={service} sender={sender} />
          </div>
        )}
      </div>
    );
  }
  return (
    <div className="max-w-(--bubble-width) space-y-4 rounded-3xl border bg-card px-5 py-4">
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <Mail className="size-4" /> {t(`email.kind.${mail.kind}`)}
      </div>
      {card?.original && <Answering original={card.original} />}
      <MailBody
        mail={{ ...mail, signature, from: from || null, separateCopies: copies }}
        service={service}
        sender={sender}
        aliases={editable ? sender?.aliases : undefined}
        onFrom={setFrom}
      />
      {editable && (
        <MailChoices
          mail={mail}
          sender={sender}
          signature={signature}
          onSignature={setSignature}
          copies={copies}
          onCopies={setCopies}
          card={card}
        />
      )}
      {card && card.flagged.length > 0 && (
        <Flagged
          flagged={card.flagged}
          copies={copies}
          queryKey={['approval-mail', a.id]}
          connectionId={pending ? connectionId : undefined}
        />
      )}
      {notes && <div className="space-y-1 text-xs text-muted-foreground">{notes}</div>}
      <RawInput raw={mail.raw} />
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button
          size="sm"
          variant="ghost"
          className="rounded-full"
          disabled={busy}
          onClick={() => onDecide({ decision: 'deny' })}
        >
          {t('common.cancel')}
        </Button>
        <div className="flex">
          <Button
            size="sm"
            className="rounded-s-full rounded-e-none pe-3"
            disabled={busy}
            onClick={() => allow()}
          >
            {t(`email.action.${mail.kind}`)}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                size="sm"
                className="rounded-s-none rounded-e-full border-s border-primary-foreground/20 px-2"
                disabled={busy}
                aria-label={t('email.more')}
              >
                <ChevronDown />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-64 rounded-2xl">
              {offerAlways && (
                <DropdownMenuItem title={t('approval.allowAlwaysHint')} onSelect={() => allow(true)}>
                  {t('approval.allowAlways')}
                </DropdownMenuItem>
              )}
              <DropdownMenuItem
                title={t('approval.neverHint')}
                onSelect={() => onDecide({ decision: 'deny', remember: true })}
              >
                <Ban /> {t('approval.never')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </div>
  );
}

/** The one line an answered mail card shows. */
function statusText(a: Approval, draft: boolean, t: T): string {
  if (a.status === 'allowed')
    return t(a.remembered ? 'email.status.always' : `email.status.allowed.${draft ? 'draft' : 'send'}`);
  if (a.status === 'denied') return t(`email.status.denied.${draft ? 'draft' : 'send'}`);
  return t('email.status.expired');
}

function MailBody({
  mail,
  service,
  sender,
  aliases,
  onFrom,
}: {
  mail: EmailPreview;
  service?: string;
  sender?: MailSender;
  /** The addresses the person may pick the sender from, when the card lets them. */
  aliases?: MailSender['aliases'];
  onFrom?: (address: string) => void;
}) {
  const t = useT();
  const rows: [string, ReactNode][] = [];
  const from = mail.from ?? sender?.address ?? service;
  // The signature that goes is the chosen address's own.
  const signature =
    sender?.aliases?.find((x) => x.address.toLowerCase() === (mail.from ?? '').toLowerCase())?.signature ??
    sender?.signature;
  if (aliases && aliases.length > 1 && onFrom) {
    const current = (mail.from ?? sender?.address ?? '').toLowerCase();
    rows.push([
      t('email.from'),
      <Select
        key="from"
        value={aliases.find((x) => x.address.toLowerCase() === current)?.address ?? ''}
        // The default address is "no address of its own" for the tool.
        onValueChange={(v) => onFrom(v.toLowerCase() === (sender?.address ?? '').toLowerCase() ? '' : v)}
      >
        <SelectTrigger size="sm" className="h-8 rounded-lg" aria-label={t('email.from')}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {aliases.map((x) => (
            <SelectItem key={x.address} value={x.address}>
              {x.address}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>,
    ]);
  } else if (from) rows.push([t('email.from'), from]);
  if (mail.to.length) rows.push([t('email.to'), mail.to.join(', ')]);
  else if (mail.kind === 'reply')
    rows.push([t('email.to'), t(mail.replyAll ? 'email.replyAllTo' : 'email.replyTo')]);
  if (mail.cc.length) rows.push([t('email.cc'), mail.cc.join(', ')]);
  if (mail.bcc.length) rows.push([t('email.bcc'), mail.bcc.join(', ')]);
  // A draft sent as it is has a subject of its own the card does not know: none is claimed.
  const subject =
    mail.subject ??
    ((mail.kind === 'send' || mail.kind === 'draft') && !mail.draftId ? t('email.noSubject') : null);
  return (
    <div className="space-y-3">
      {subject && <div className="text-lg font-medium break-words">{subject}</div>}
      <div className="divide-y border-b text-[15px]">
        {rows.map(([label, value]) => (
          <div key={label} className="flex items-center gap-3 py-2">
            <span className="shrink-0 text-muted-foreground">{label}</span>
            <span className="min-w-0 break-words">{value}</span>
          </div>
        ))}
      </div>
      {mail.draftId && !mail.text && !mail.html ? (
        <div className="text-sm text-muted-foreground">{t('email.savedDraft')}</div>
      ) : mail.html ? (
        <HtmlFrame html={mail.html} title={t('email.body')} maxHeight={MAX_BODY_HEIGHT} />
      ) : mail.text ? (
        <div className="scroll-thin max-h-[480px] overflow-auto text-[15px] break-words whitespace-pre-wrap">
          {mail.text}
        </div>
      ) : null}
      {/* The signature goes right under the text, where the mail carries it. */}
      {mail.signature &&
        (signature ? (
          <HtmlFrame html={signature} title={t('email.signatureFrame')} maxHeight={MAX_SIGNATURE_HEIGHT} />
        ) : (
          <div className="text-sm text-muted-foreground">{t('email.signature')}</div>
        ))}
      {mail.attachments.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {mail.attachments.map((name, i) => (
            <span key={i} className="flex items-center gap-1.5 rounded-lg bg-secondary px-2.5 py-1 text-sm">
              <Paperclip className="size-3.5" /> {name || t('email.unnamedAttachment')}
            </span>
          ))}
        </div>
      )}
      {mail.kind === 'forward' && (
        <div className="text-sm text-muted-foreground">{t('email.forwardedBelow')}</div>
      )}
      {mail.inThread && <div className="text-sm text-muted-foreground">{t('email.inThread')}</div>}
    </div>
  );
}

/** The mail a reply or forward answers: who wrote it, its subject and first words, and where it opens. */
function Answering({ original }: { original: NonNullable<MailCardContext['original']> }) {
  const t = useT();
  return (
    <div className="space-y-1 rounded-2xl bg-secondary px-4 py-3 text-sm">
      <div className="text-muted-foreground">{t('email.answering')}</div>
      <div className="font-medium break-words">{original.from || t('common.someone')}</div>
      {original.subject && <div className="break-words">{original.subject}</div>}
      {/* Plain text: it is someone else's, and nothing in it is followed. */}
      {original.excerpt && <div className="break-words text-muted-foreground">{original.excerpt}</div>}
      {original.link && (
        <a
          href={original.link}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-primary underline-offset-4 hover:underline"
        >
          <ExternalLink className="size-3.5" /> {t('email.openThread')}
        </a>
      )}
    </div>
  );
}

/** What the person may change before sending: the signature, and one copy for each recipient. */
function MailChoices({
  mail,
  sender,
  signature,
  onSignature,
  copies,
  onCopies,
}: {
  mail: EmailPreview;
  sender?: MailSender;
  signature: boolean;
  onSignature(on: boolean): void;
  copies: boolean;
  onCopies(on: boolean): void;
  card?: MailCardContext;
}) {
  const t = useT();
  const hasSignature = mail.signature || !!sender?.signature || !!sender?.aliases?.some((x) => x.signature);
  const canCopy =
    mail.kind === 'send' &&
    !mail.draftId &&
    !mail.inThread &&
    mail.to.length > 1 &&
    mail.cc.length === 0 &&
    mail.bcc.length === 0;
  if (!hasSignature && !canCopy && !copies) return null;
  return (
    <div className="space-y-2 text-sm">
      {hasSignature && (
        <label className="flex items-center gap-2">
          <Switch checked={signature} onCheckedChange={onSignature} />
          {t('email.addSignature')}
        </label>
      )}
      {(canCopy || copies) && (
        <label className="flex items-center gap-2">
          <Switch checked={copies} onCheckedChange={onCopies} />
          {t('email.separateCopies')}
        </label>
      )}
      {copies && (
        <div className="text-muted-foreground">
          {t('email.separateCopiesNote', { count: mail.to.length })}
        </div>
      )}
    </div>
  );
}

/** Recipients that bounced for good or asked to stop: a mailing skips them; a single mail warns. */
function Flagged({
  flagged,
  copies,
  queryKey,
  connectionId,
}: {
  flagged: MailCardContext['flagged'];
  copies: boolean;
  /** The card's own query, read again once a bounce is lifted. */
  queryKey: readonly unknown[];
  /** The account the mail goes from, while the card waits: a bounce it holds can be lifted. */
  connectionId?: string;
}) {
  const t = useT();
  const qc = useQueryClient();
  // A bounce notice can be wrong or made up; the person who knows the address arrives lifts it.
  // An opt-out cannot be lifted: it is the recipient's own word.
  const lift = useMutation({
    mutationFn: (address: string) => api.liftBounce(connectionId!, address),
    onSuccess: () => qc.invalidateQueries({ queryKey }),
    onError: () => toast.error(t('email.flagged.liftFailed')),
  });
  return (
    <div className="space-y-1 rounded-2xl border border-destructive/40 px-4 py-3 text-sm">
      {flagged.map((f) => (
        <div key={f.address} className="flex items-start gap-2">
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-destructive" />
          <span className="min-w-0 break-words">
            {t(`email.flagged.${f.reason}`, { address: f.address })}{' '}
            <span className="text-muted-foreground">
              {t(copies ? 'email.flagged.skipped' : 'email.flagged.warn')}
            </span>
            {f.reason === 'bounce' && connectionId && (
              <>
                {' '}
                <button
                  type="button"
                  disabled={lift.isPending}
                  className="text-foreground underline underline-offset-4 disabled:opacity-50"
                  onClick={() => lift.mutate(f.address)}
                >
                  {t('email.flagged.lift')}
                </button>
              </>
            )}
          </span>
        </div>
      ))}
    </div>
  );
}

/** Everything the tool is given, hidden until asked for: fields the card does not show are in it too. */
function RawInput({ raw }: { raw: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        className="text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
        onClick={() => setOpen((v) => !v)}
      >
        {t(open ? 'email.hideRaw' : 'email.showRaw')}
      </button>
      {open && (
        <pre className="scroll-thin mt-2 max-h-64 overflow-auto rounded-xl bg-secondary px-3 py-2 text-xs break-words whitespace-pre-wrap">
          {raw}
        </pre>
      )}
    </div>
  );
}

/** Addresses typed on one line, apart at commas, semicolons and spaces. */
export const splitAddresses = (s: string) =>
  s
    .split(/[\s,;]+/)
    .map((x) => x.trim())
    .filter(Boolean);

interface DraftFields {
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  body: string;
}

/**
 * A mail draft a bot saved in a connected account, shown as the mail itself whatever the bot's
 * level: the person changes it here or in the mail app and sends it with their own press, with the
 * account's signature and any of its send-as addresses. Once sent, or shown again by a later card,
 * it folds to one line.
 */
export function MailDraftCard({ m }: { m: Message }) {
  const t = useT();
  const qc = useQueryClient();
  const ref = m.props.mailDraft as MailDraftRef;
  const live = !ref.sentAt && !ref.replaced;
  const { data, error, isPending, refetch } = useMailDraft(m.id, live);
  const { data: sender } = useMailSender(live ? ref.connectionId : undefined);
  const [editing, setEditing] = useState<DraftFields | null>(null);
  const [signature, setSignature] = useState(true);
  /** The send-as address picked on the card ('' for the default); null keeps the draft's own. */
  const [from, setFrom] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (f: DraftFields) =>
      api.saveMailDraft(m.id, {
        to: splitAddresses(f.to),
        cc: splitAddresses(f.cc),
        bcc: splitAddresses(f.bcc),
        subject: f.subject,
        body: f.body,
      }),
    onSuccess: (next) => {
      qc.setQueryData(['mail-draft', m.id], next);
      setEditing(null);
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const draft = data?.draft;
  const hasSignature = !!sender?.signature || !!sender?.aliases?.some((x) => x.signature);
  const own = draft?.from ?? '';
  const chosen = from ?? own;
  const send = useMutation({
    mutationFn: () =>
      api.sendMailDraft(m.id, {
        ...(signature && hasSignature && { includeSignature: true }),
        // The default address is named outright when it replaces one of the draft's own.
        ...(chosen !== own && { from: chosen || sender?.address || undefined }),
      }),
    onSuccess: () => {
      toast.success(t('mailDraft.sentToast'));
      void qc.invalidateQueries({ queryKey: ['mail-draft', m.id] });
    },
    onError: (e) => toast.error((e as Error).message),
  });

  if (!live || (data && !draft)) {
    const status = ref.sentAt ? 'sent' : ref.replaced ? 'replaced' : 'gone';
    return (
      <div className="flex max-w-(--bubble-width) min-w-0 items-center gap-3 rounded-3xl border bg-card px-5 py-3 text-[15px]">
        <Mail className="size-4 shrink-0 text-muted-foreground" />
        <span className="shrink-0 font-medium">{t('mailDraft.title')}</span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground">
          {t(`mailDraft.status.${status}`)}
        </span>
      </div>
    );
  }
  const head = (
    <div className="flex items-center gap-2 text-sm text-muted-foreground">
      <Mail className="size-4" /> {t('mailDraft.title')}
      {data?.connection && <span className="truncate">· {data.connection}</span>}
    </div>
  );
  if (!draft) {
    return (
      <div className="max-w-(--bubble-width) space-y-3 rounded-3xl border bg-card px-5 py-4">
        {head}
        {isPending ? (
          <div className="text-sm text-muted-foreground">{t('mailDraft.loading')}</div>
        ) : (
          <div className="space-y-2 text-sm">
            <div className="text-destructive">
              {(error as Error | null)?.message ?? t('mailDraft.loadFailed')}
            </div>
            <Button size="sm" variant="outline" className="rounded-full" onClick={() => void refetch()}>
              {t('mailDraft.retry')}
            </Button>
          </div>
        )}
      </div>
    );
  }
  const preview: EmailPreview = {
    kind: 'draft',
    to: draft.to,
    cc: draft.cc,
    bcc: draft.bcc,
    subject: draft.subject || null,
    text: draft.text,
    html: draft.html,
    replyAll: false,
    signature: signature && hasSignature,
    from: chosen || null,
    separateCopies: false,
    attachments: draft.attachments,
    draftId: null,
    inThread: draft.inThread,
    raw: '',
  };
  const addressed = draft.to.length + draft.cc.length + draft.bcc.length > 0;
  const busy = save.isPending || send.isPending;
  return (
    <div className="max-w-(--bubble-width) space-y-4 rounded-3xl border bg-card px-5 py-4">
      {head}
      {editing ? (
        <DraftForm fields={editing} onChange={setEditing} busy={busy} />
      ) : (
        <MailBody mail={preview} sender={sender} aliases={sender?.aliases} onFrom={setFrom} />
      )}
      {!editing && hasSignature && (
        <label className="flex items-center gap-2 text-sm">
          <Switch checked={signature} onCheckedChange={setSignature} />
          {t('email.addSignature')}
        </label>
      )}
      {!editing && data.flagged.length > 0 && (
        <Flagged
          flagged={data.flagged}
          copies={false}
          queryKey={['mail-draft', m.id]}
          connectionId={ref.connectionId}
        />
      )}
      {!editing && draft.html && (
        <div className="text-sm text-muted-foreground">{t('mailDraft.htmlNote')}</div>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {editing ? (
          <>
            <Button
              size="sm"
              variant="ghost"
              className="rounded-full"
              disabled={busy}
              onClick={() => setEditing(null)}
            >
              {t('common.cancel')}
            </Button>
            <Button size="sm" className="rounded-full" disabled={busy} onClick={() => save.mutate(editing)}>
              {t('common.save')}
            </Button>
          </>
        ) : (
          <>
            {draft.link && (
              <Button size="sm" variant="ghost" className="rounded-full" asChild>
                <a href={draft.link} target="_blank" rel="noopener noreferrer">
                  <ExternalLink /> {t('mailDraft.openInMail')}
                </a>
              </Button>
            )}
            {!draft.html && (
              <Button
                size="sm"
                variant="outline"
                className="rounded-full"
                disabled={busy}
                onClick={() =>
                  setEditing({
                    to: draft.to.join(', '),
                    cc: draft.cc.join(', '),
                    bcc: draft.bcc.join(', '),
                    subject: draft.subject,
                    body: draft.text ?? '',
                  })
                }
              >
                <Pencil /> {t('mailDraft.edit')}
              </Button>
            )}
            <Button
              size="sm"
              className="rounded-full"
              disabled={busy || !addressed}
              title={addressed ? undefined : t('mailDraft.needsRecipient')}
              onClick={() => send.mutate()}
            >
              <Send /> {t('mailDraft.send')}
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

/** The draft's fields while the person changes them; addresses go on one line each. */
function DraftForm({
  fields,
  onChange,
  busy,
}: {
  fields: DraftFields;
  onChange(f: DraftFields): void;
  busy: boolean;
}) {
  const t = useT();
  const line = (key: 'to' | 'cc' | 'bcc' | 'subject', label: string, placeholder?: string) => (
    <label className="flex items-center gap-3 py-1 text-[15px]">
      <span className="w-16 shrink-0 text-muted-foreground">{label}</span>
      <Input
        value={fields[key]}
        disabled={busy}
        placeholder={placeholder}
        onChange={(e) => onChange({ ...fields, [key]: e.target.value })}
        className="h-9"
      />
    </label>
  );
  return (
    <div className="space-y-1">
      {line('to', t('email.to'), t('mailDraft.addressHint'))}
      {line('cc', t('email.cc'))}
      {line('bcc', t('email.bcc'))}
      {line('subject', t('mailDraft.subject'))}
      <Textarea
        value={fields.body}
        disabled={busy}
        rows={10}
        aria-label={t('email.body')}
        onChange={(e) => onChange({ ...fields, body: e.target.value })}
        className="mt-2 text-[15px]"
      />
    </div>
  );
}

/**
 * HTML in a frame that runs no script and loads nothing from outside (no tracking pictures, no
 * fonts): the bot may have written the body after reading someone else's text, and the
 * signature's pictures come inside it from the server. The frame shares the app's origin only so
 * its height can be read; with scripts off it cannot reach out.
 */
function HtmlFrame({ html, title, maxHeight }: { html: string; title: string; maxHeight: number }) {
  const [height, setHeight] = useState(120);
  return (
    <iframe
      sandbox="allow-same-origin"
      referrerPolicy="no-referrer"
      srcDoc={htmlPreviewDocument(
        `<style>body{margin:0;font:15px/1.5 system-ui,sans-serif;color:#111;background:#fff;overflow-wrap:anywhere}img{max-width:100%;height:auto}</style>${html}`,
      )}
      title={title}
      onLoad={(e) => {
        const doc = e.currentTarget.contentDocument;
        if (!doc) return;
        const full = doc.documentElement.scrollHeight;
        // What fits shows whole: a fraction of a pixel would otherwise draw a scroll bar.
        if (full <= maxHeight) doc.documentElement.style.overflow = 'hidden';
        setHeight(Math.min(maxHeight, full));
      }}
      style={{ height }}
      // Square corners: the card is white too, and a rounded one would clip the first letter.
      className="w-full bg-white"
    />
  );
}
