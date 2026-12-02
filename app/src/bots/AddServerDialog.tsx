import {
  Bot,
  Check,
  ChevronRight,
  Copy,
  ExternalLink,
  Laptop,
  Loader2,
  Server,
  SquareTerminal,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useLocale, useT } from '@/i18n';
import { copyText } from '@/lib/clipboard';
import { account, openWebsite, type ServerEntry } from './account';
import { THIS_COMPUTER } from './connect';

/** Where the install script is fetched from: the same script the website's install page gives. */
const INSTALL_SCRIPT = 'https://raw.githubusercontent.com/esmworks/leafbot/main/docker/install.sh';

/** How often the list is read again while the command waits to be run on the server. */
export const JOIN_POLL_MS = 4_000;

/**
 * The one-line install with the code in a line before the script: the server joins the account when
 * the install ends. The code is not an argument, as `ps` and sudo's log would show it (see
 * `docker/install.sh`). The script speaks Turkish or English.
 */
export function installCommand(code: string, locale: string): string {
  const lang = locale === 'tr' ? 'tr' : 'en';
  return `{ echo LEAFBOT_INSTALL_CODE=${code}; curl -fsSL ${INSTALL_SCRIPT}; } | sudo bash -s -- --lang ${lang}`;
}

/**
 * The same command as shown in the dialog: broken over lines at its parts, so it reads whole without
 * scrolling and no word is split. Pasted as it is, it still runs; the copy button gives the one line.
 */
export function installLines(code: string, locale: string): string {
  const lang = locale === 'tr' ? 'tr' : 'en';
  return [
    `{ echo LEAFBOT_INSTALL_CODE=${code}; \\`,
    `  curl -fsSL \\`,
    `  ${INSTALL_SCRIPT}; \\`,
    `} | sudo bash -s -- --lang ${lang}`,
  ].join('\n');
}

export interface AddServerDialogProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  /** The servers listed now; one that joins while the command waits is the new one. */
  servers: ServerEntry[];
  /** Starts this computer's server and opens it; null where it cannot be started from here or already runs. */
  startHere: (() => Promise<void>) | null;
  /** Opens the setup bot of this computer's server; null where this computer runs none. */
  setupByBot: (() => void) | null;
  /**
   * Whether this page can get an install code from the account; a desktop app older than the call
   * cannot, and the website's install page gives the command instead.
   */
  makesCode: boolean;
  /** Reads the account's servers again. */
  refresh(): void;
  /** Moves the window to a server. */
  onOpen(server: ServerEntry): void;
}

/**
 * Adding a server, over whatever the window shows: on this computer, where it does not run one yet,
 * or on another machine with a one-time install command; the new server opens from here once it
 * joins. Nothing moves the window until the person chooses to.
 */
export function AddServerDialog(props: AddServerDialogProps) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      {/*
        Wide enough for the install command's longest line, and a step lighter than the page in the dark
        theme with a clearer edge, so the dialog stands apart from the conversation behind it.
      */}
      <DialogContent className="sm:max-w-2xl dark:border-white/15 dark:bg-popover">
        {/* Mounted while open, so each opening starts from the first step with a fresh code. */}
        {props.open && <Steps {...props} close={() => props.onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  );
}

type Step = 'choose' | 'starting' | 'command';

function Steps(props: AddServerDialogProps & { close(): void }) {
  const t = useT();
  const [step, setStep] = useState<Step>(props.startHere ? 'choose' : 'command');
  const [startFailed, setStartFailed] = useState(false);

  const startHere = async () => {
    if (!props.startHere) return;
    setStartFailed(false);
    setStep('starting');
    try {
      await props.startHere();
      props.close();
    } catch {
      setStartFailed(true);
    }
  };

  if (step === 'choose')
    return (
      <>
        <DialogHeader>
          <DialogTitle>{t('addServer.title')}</DialogTitle>
          <DialogDescription>{t('addServer.where')}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-2">
          <Choice
            icon={<Laptop />}
            title={t('addServer.here')}
            line={t('addServer.hereLine')}
            onClick={() => void startHere()}
          />
          <Choice
            icon={<Server />}
            title={t('addServer.elsewhere')}
            line={t('addServer.elsewhereLine')}
            onClick={() => setStep('command')}
          />
        </div>
      </>
    );

  if (step === 'starting')
    return (
      <>
        <DialogHeader>
          <DialogTitle>{t('addServer.here')}</DialogTitle>
          <DialogDescription className="sr-only">{t('addServer.startingLine')}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col items-center gap-2 py-4 text-center" role="status">
          {startFailed ? (
            <p className="text-sm text-destructive">{t('addServer.startFailed')}</p>
          ) : (
            <>
              <Loader2 className="size-6 animate-spin text-muted-foreground" />
              <p className="text-sm font-medium">{t('addServer.starting')}</p>
              <p className="text-sm text-muted-foreground">{t('addServer.startingLine')}</p>
            </>
          )}
        </div>
        {startFailed && (
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setStep('choose')}>
              {t('common.back')}
            </Button>
            <Button onClick={() => void startHere()}>{t('bots.retry')}</Button>
          </div>
        )}
      </>
    );

  const onBack = props.startHere ? () => setStep('choose') : null;
  return props.makesCode ? <Command {...props} onBack={onBack} /> : <PageOnly {...props} onBack={onBack} />;
}

/** Where no install code can be had here: the website's install page gives the command. */
function PageOnly({
  setupByBot,
  close,
  onBack,
}: AddServerDialogProps & { close(): void; onBack: (() => void) | null }) {
  const t = useT();
  return (
    <>
      <DialogHeader>
        <DialogTitle>{t('addServer.title')}</DialogTitle>
        <DialogDescription>{t('addServer.pageLine')}</DialogDescription>
      </DialogHeader>
      {setupByBot && <ByBot setupByBot={setupByBot} close={close} />}
      <div className="flex items-center justify-between gap-2">
        {onBack ? (
          <Button variant="ghost" onClick={onBack}>
            {t('common.back')}
          </Button>
        ) : (
          <span />
        )}
        <Button onClick={() => openWebsite('/setup')}>
          <ExternalLink />
          {t('addServer.openPage')}
        </Button>
      </div>
    </>
  );
}

/** The setup bot below the command, as the other way: closes the dialog, and the window moves to this computer. */
function ByBot({ setupByBot, close }: { setupByBot(): void; close(): void }) {
  const t = useT();
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-3 text-[13px] text-muted-foreground" aria-hidden="true">
        <span className="h-px flex-1 bg-border" />
        {t('addServer.or')}
        <span className="h-px flex-1 bg-border" />
      </div>
      <button
        type="button"
        onClick={() => {
          close();
          setupByBot();
        }}
        className="flex w-full items-center gap-3 rounded-lg px-2 py-2.5 text-start text-sm transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
      >
        <Bot className="size-[18px] shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1">
          <span className="font-medium">{t('addServer.byBot')}</span>{' '}
          <span className="text-muted-foreground">{t('addServer.byBotLine')}</span>
        </span>
        <ChevronRight className="size-4 shrink-0 text-muted-foreground rtl:rotate-180" />
      </button>
    </div>
  );
}

function Choice({
  icon,
  title,
  line,
  onClick,
}: {
  icon: React.ReactNode;
  title: string;
  line: string;
  onClick(): void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full items-center gap-3 rounded-xl border px-3 py-3 text-start transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
    >
      <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-secondary text-muted-foreground [&_svg]:size-5">
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium">{title}</span>
        <span className="block text-[13px] text-muted-foreground">{line}</span>
      </span>
      <ChevronRight className="size-4 shrink-0 text-muted-foreground rtl:rotate-180" />
    </button>
  );
}

type Code = { at: 'making' } | { at: 'failed' } | { at: 'ready'; code: string; known: ReadonlySet<string> };

function Command({
  servers,
  setupByBot,
  refresh,
  onOpen,
  close,
  onBack,
}: AddServerDialogProps & { close(): void; onBack: (() => void) | null }) {
  const t = useT();
  const locale = useLocale((s) => s.locale);
  const [code, setCode] = useState<Code>({ at: 'making' });
  const [copied, setCopied] = useState<boolean | null>(null);
  const serversNow = useRef(servers);
  useEffect(() => {
    serversNow.current = servers;
  }, [servers]);
  /** Drops the answer of the code asked for last, when a newer one is asked for. */
  const dropLast = useRef<(() => void) | null>(null);

  const ask = useCallback(() => {
    let live = true;
    // The servers listed when the code is made: one listed later is the server it joined.
    const known = new Set(serversNow.current.map((s) => s.id));
    account.installCode('Leaf Bot').then(
      (c) => live && setCode({ at: 'ready', code: c, known }),
      () => live && setCode({ at: 'failed' }),
    );
    return () => {
      live = false;
    };
  }, []);
  // Once per opening; a new command is asked for with its button.
  useEffect(() => {
    const drop = ask();
    dropLast.current = drop;
    return drop;
  }, [ask]);
  const make = () => {
    dropLast.current?.();
    setCode({ at: 'making' });
    setCopied(null);
    dropLast.current = ask();
  };

  const joined =
    code.at === 'ready' ? servers.find((s) => !code.known.has(s.id) && s.id !== THIS_COMPUTER) : undefined;
  const waiting = code.at === 'ready' && !joined;
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(refresh, JOIN_POLL_MS);
    return () => clearInterval(timer);
  }, [waiting, refresh]);

  if (joined)
    return (
      <>
        <DialogHeader>
          <DialogTitle>{t('addServer.title')}</DialogTitle>
          <DialogDescription className="sr-only">{t('addServer.joinedLine')}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col items-center gap-2 py-4 text-center" role="status">
          <span className="flex size-11 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
            <Check className="size-5" />
          </span>
          <p className="text-base font-medium">{t('addServer.joined', { name: joined.name })}</p>
          <p className="text-sm text-muted-foreground">{t('addServer.joinedLine')}</p>
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={close}>
            {t('common.close')}
          </Button>
          <Button
            onClick={() => {
              close();
              onOpen(joined);
            }}
          >
            {t('addServer.open')}
          </Button>
        </div>
      </>
    );

  const command = code.at === 'ready' ? installCommand(code.code, locale) : null;
  return (
    <>
      <DialogHeader>
        <DialogTitle>{t('addServer.title')}</DialogTitle>
        <DialogDescription>{t('addServer.commandLine')}</DialogDescription>
      </DialogHeader>
      {/* Set into the dialog, darker than it, as a terminal reads. */}
      <div className="overflow-hidden rounded-xl border bg-muted dark:bg-background">
        <div className="flex items-center justify-between gap-2 border-b py-2 ps-3.5 pe-2">
          <span className="flex items-center gap-2 text-[13px] text-muted-foreground">
            <SquareTerminal className="size-4" />
            {t('addServer.terminal')}
          </span>
          {command && (
            <Button variant="outline" size="sm" onClick={() => void copyText(command).then(setCopied)}>
              {copied ? <Check /> : <Copy />}
              {copied ? t('addServer.copied') : t('addServer.copy')}
            </Button>
          )}
        </div>
        {code.at === 'making' && (
          <p className="flex items-center gap-2 px-3.5 py-4 text-sm text-muted-foreground" role="status">
            <Loader2 className="size-4 animate-spin" />
            {t('addServer.making')}
          </p>
        )}
        {code.at === 'failed' && (
          <div className="flex items-center justify-between gap-2 px-3.5 py-3">
            <p className="text-sm text-destructive" role="alert">
              {t('addServer.codeFailed')}
            </p>
            <Button variant="secondary" size="sm" onClick={make}>
              {t('bots.retry')}
            </Button>
          </div>
        )}
        {code.at === 'ready' && (
          <>
            {/* Wraps rather than scrolls where the window is narrower than the longest line. */}
            <pre className="px-3.5 py-3.5 font-mono text-xs leading-relaxed break-all whitespace-pre-wrap text-foreground select-all">
              {installLines(code.code, locale)}
            </pre>
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t px-3.5 py-2">
              <p className="flex items-center gap-2 text-sm" role="status">
                <span className="size-2 animate-pulse rounded-full bg-amber-500" />
                {t('addServer.waiting')}
              </p>
              <p className="flex items-center gap-2 text-[13px] text-muted-foreground">
                {copied === false ? t('addServer.copyFailed') : t('addServer.once')}
                <Button variant="link" size="sm" className="h-auto p-0 text-[13px]" onClick={make}>
                  {t('addServer.newCommand')}
                </Button>
              </p>
            </div>
          </>
        )}
      </div>
      {setupByBot && <ByBot setupByBot={setupByBot} close={close} />}
      <div className="flex items-center justify-between gap-2 border-t pt-4">
        {onBack ? (
          <Button variant="ghost" size="sm" onClick={onBack}>
            {t('common.back')}
          </Button>
        ) : (
          <span />
        )}
        <Button variant="ghost" size="sm" onClick={() => openWebsite('/setup')}>
          <ExternalLink />
          {t('addServer.website')}
        </Button>
      </div>
    </>
  );
}
