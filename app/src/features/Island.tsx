import { cardPlace, questionItems, type Approval, type Bot } from '@leafbot/shared';
import { Check, ChevronLeft, ChevronRight, ArrowUp } from 'lucide-react';
import { AnimatePresence, motion, MotionConfig, useReducedMotion } from 'motion/react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import { BotAvatar } from '@/components/BotAvatar';
import { useLocale, useT } from '@/i18n';
import { desktop } from '@/lib/desktop';
import { islandLayout, islandShapeOf, newArrivals, type IslandMode } from '@/lib/island';
import { useBots } from '@/lib/queries';
import { cn } from '@/lib/utils';
import { cardOf, cardText, useAnswerCard, useWaitingCards } from './waitingCards';

/** How long a card that just arrived is shown in the small shape before it folds back. */
const PEEK_MS = 6000;
/** How long the shape says an answer went before it goes. */
const SENT_MS = 1400;
/** A slow fetch besides the live one, for an event lost while the server restarted. */
const POLL_MS = 30_000;

const SPRING = { type: 'spring', stiffness: 420, damping: 36, mass: 0.9 } as const;

/**
 * The desktop app's strip at the top of the screen. It is drawn in a transparent window over the
 * menu bar and stays out of sight while nothing waits. When a bot asks something, a small black
 * shape hangs from the top edge with who asks and how many wait; a new card shows its first line
 * for a moment. Clicked, it opens to the card itself, to be answered there: an option, an answer of
 * one's own, allowing or refusing a step, or opening the chat for anything more. On a Mac with a
 * camera notch the shape grows around it and keeps its middle clear.
 */
export function Island() {
  const t = useT();
  const locale = useLocale((s) => s.locale);
  const still = useReducedMotion() ?? false;
  const shape = useMemo(() => islandShapeOf(location.search), []);
  const { data: bots = [] } = useBots();
  const byId = useMemo(() => new Map(bots.map((b) => [b.id, b])), [bots]);
  const { waiting, loaded, refetch } = useWaitingCards(POLL_MS);
  const [mode, setMode] = useState<IslandMode>('compact');
  const [index, setIndex] = useState(0);
  const [draft, setDraft] = useState('');
  const [peekId, setPeekId] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const seen = useRef<Set<string> | null>(null);
  const shapeRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const over = useRef(false);
  // The open card's own height, measured as it lays out, which the shape grows to. Left to
  // measure "auto" itself, the animation took the card's height while it was still being put in
  // and jumped to the real one at the end.
  const cardRef = useRef<HTMLDivElement>(null);
  const [cardHeight, setCardHeight] = useState<number | null>(null);

  const current = waiting[Math.min(index, waiting.length - 1)] ?? null;
  const shown = mode === 'sent' || waiting.length > 0;

  useLayoutEffect(() => {
    const el = cardRef.current;
    if (mode !== 'open' || !el) return;
    const observer = new ResizeObserver(() => setCardHeight(el.offsetHeight));
    observer.observe(el);
    return () => observer.disconnect();
  }, [mode, current?.id]);

  // The page around the shape is see-through; the shell shows the window once that is so.
  useLayoutEffect(() => {
    document.documentElement.classList.add('island');
    void desktop?.islandPointer?.(false);
  }, []);

  // Live: a card asked or answered anywhere is fetched at once.
  useEffect(() => {
    const s = io({ path: '/socket.io', transports: ['websocket'], withCredentials: true });
    s.on('hello', () => void refetch());
    // A server that drops the connection itself (shutting down) is not retried by Socket.IO.
    s.on('disconnect', (reason: string) => {
      if (reason === 'io server disconnect') s.connect();
    });
    s.on('refresh', (e: { scope?: string }) => {
      if (e?.scope === 'approvals') void refetch();
    });
    return () => {
      s.removeAllListeners();
      s.close();
    };
  }, [refetch]);

  // A card that arrives while the shape is small is shown for a moment; those there at the start are not.
  useEffect(() => {
    if (!loaded) return;
    const ids = waiting.map((a) => a.id);
    const fresh = newArrivals(seen.current, ids);
    seen.current = new Set(ids);
    if (!fresh.length) return;
    // Open on other cards, it stays open; the new one is among them. Left open on cards answered
    // elsewhere since, it starts again small rather than opening by itself.
    if (mode === 'open' && fresh.length < ids.length) return;
    setPeekId(fresh[fresh.length - 1]!);
    setMode('peek');
  }, [loaded, waiting, mode]);

  useEffect(() => {
    if (mode !== 'peek') return;
    const timer = setTimeout(() => setMode('compact'), PEEK_MS);
    return () => clearTimeout(timer);
  }, [mode, peekId]);

  useEffect(() => {
    if (mode !== 'sent') return;
    const timer = setTimeout(() => setMode('compact'), SENT_MS);
    return () => clearTimeout(timer);
  }, [mode]);

  // The window takes clicks only over the shape. The shell passes the pointer's moves on while
  // it lets clicks through, so the page can tell when it comes over the shape.
  useEffect(() => {
    const tell = (now: boolean) => {
      if (over.current === now) return;
      over.current = now;
      void desktop?.islandPointer?.(now);
    };
    const onMove = (e: MouseEvent) => tell(!!shapeRef.current?.contains(e.target as Node));
    const onLeave = () => tell(false);
    window.addEventListener('mousemove', onMove);
    document.addEventListener('mouseleave', onLeave);
    return () => {
      window.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseleave', onLeave);
    };
  }, []);
  useEffect(() => {
    if (!shown && over.current) {
      over.current = false;
      void desktop?.islandPointer?.(false);
    }
  }, [shown]);

  // Clicking elsewhere folds it, as a menu closes.
  useEffect(
    () => desktop?.onIslandBlur?.(() => setMode((m) => (m === 'open' || m === 'peek' ? 'compact' : m))),
    [],
  );

  const answer = useAnswerCard(
    () => {
      setDraft('');
      setFailed(false);
      if (waiting.length <= 1) {
        setMode('sent');
        void desktop?.islandRelease?.();
      }
    },
    () => setFailed(true),
  );

  const open = () => {
    setIndex(0);
    setFailed(false);
    setMode('open');
  };
  const fold = () => {
    setMode('compact');
    void desktop?.islandRelease?.();
  };
  const move = (by: number) => {
    setDraft('');
    setFailed(false);
    setIndex((i) => Math.max(0, Math.min(waiting.length - 1, i + by)));
  };
  const openInApp = (a: Approval) => {
    fold();
    void desktop?.openThread?.(cardPlace(a).threadId);
  };
  const choose = (a: Approval, option: string) =>
    answer.mutate({ id: a.id, decision: 'allow', answer: option });
  const decide = (a: Approval, decision: 'allow' | 'deny') => answer.mutate({ id: a.id, decision });
  const send = (a: Approval) => {
    if (draft.trim()) answer.mutate({ id: a.id, decision: 'allow', answer: draft.trim() });
  };

  useEffect(() => {
    if (mode !== 'open') return;
    const onKey = (e: KeyboardEvent) => {
      const typing = document.activeElement === inputRef.current;
      if (e.key === 'Escape') {
        e.preventDefault();
        if (typing && draft) inputRef.current?.blur();
        else fold();
        return;
      }
      if (typing || !current || answer.isPending || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        // The shape is laid out left to right in every language, its arrows with it.
        move(e.key === 'ArrowRight' ? 1 : -1);
        return;
      }
      const card = cardOf(current);
      const n = Number(e.key);
      if (card.kind === 'tool' && (n === 1 || n === 2)) {
        e.preventDefault();
        decide(current, n === 1 ? 'allow' : 'deny');
      } else if (card.kind === 'question' && n >= 1 && n <= card.options) {
        e.preventDefault();
        const option = questionItems(current).items[0]?.options[n - 1];
        if (option !== undefined) choose(current, option);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (card.kind === 'question') inputRef.current?.focus();
        else openInApp(current);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const layout = islandLayout(mode, shape);
  const peek = waiting.find((a) => a.id === peekId) ?? waiting[waiting.length - 1];
  const faces = uniqueBots(waiting, byId).slice(0, 3);
  const label = t('island.summary', { count: waiting.length });

  return (
    <MotionConfig transition={still ? { duration: 0 } : SPRING}>
      <div className="pointer-events-none flex h-full w-full items-start justify-center" dir="ltr">
        <AnimatePresence>
          {shown && (
            <motion.div
              key="shape"
              ref={shapeRef}
              initial={{ width: layout.width * 0.6, height: shape.bar * 0.6, opacity: 0 }}
              animate={{
                width: layout.width,
                // Until the card is measured (the same frame) the shape keeps its small height.
                height: layout.height ?? cardHeight ?? shape.bar,
                opacity: 1,
                borderBottomLeftRadius: layout.radius,
                borderBottomRightRadius: layout.radius,
              }}
              exit={{ width: layout.width * 0.6, height: shape.bar * 0.6, opacity: 0 }}
              className={cn(
                'pointer-events-auto relative bg-black text-[13px] text-white antialiased select-none',
                'before:absolute before:top-0 before:-left-2.5 before:size-2.5 before:bg-[radial-gradient(circle_at_0_100%,transparent_9.5px,#000_10px)]',
                'after:absolute after:top-0 after:-right-2.5 after:size-2.5 after:bg-[radial-gradient(circle_at_100%_100%,transparent_9.5px,#000_10px)]',
                mode === 'open' && 'shadow-[0_18px_50px_-12px_rgba(0,0,0,0.6)]',
              )}
              style={{ fontFamily: 'system-ui, -apple-system, sans-serif' }}
            >
              {/* Clips the content to the shape while it changes size; the corners at the top edge stay outside. */}
              <div className="h-full w-full overflow-hidden rounded-[inherit]">
                {mode === 'open' && current ? (
                  <div ref={cardRef}>
                    <OpenCard
                      a={current}
                      bot={byId.get(current.botId)}
                      at={Math.min(index, waiting.length - 1)}
                      count={waiting.length}
                      bar={shape.bar}
                      notch={shape.notch}
                      locale={locale}
                      draft={draft}
                      setDraft={setDraft}
                      inputRef={inputRef}
                      busy={answer.isPending}
                      failed={failed}
                      onMove={move}
                      onChoose={(o) => choose(current, o)}
                      onDecide={(d) => decide(current, d)}
                      onSend={() => send(current)}
                      onOpen={() => openInApp(current)}
                      onLater={fold}
                    />
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={mode === 'sent' ? undefined : open}
                    aria-label={mode === 'sent' ? t('island.sent') : label}
                    title={mode === 'sent' ? undefined : label}
                    className="flex h-full w-full flex-col overflow-hidden text-start outline-none"
                  >
                    <div
                      className="flex w-full shrink-0 items-center justify-between px-3"
                      style={{ height: shape.bar }}
                    >
                      {mode === 'sent' ? (
                        <>
                          <Check className="size-4 text-emerald-400" />
                          <span className="text-xs text-white/70">{t('island.sent')}</span>
                        </>
                      ) : (
                        <>
                          <Faces bots={faces} size={Math.max(16, Math.min(22, shape.bar - 12))} />
                          {!shape.notch && peek && mode !== 'peek' && (
                            <span className="mx-2 min-w-0 flex-1 truncate text-center text-xs text-white/70">
                              {byId.get(peek.botId)?.name ?? t('common.bot')}
                            </span>
                          )}
                          <Count n={waiting.length} />
                        </>
                      )}
                    </div>
                    {mode === 'peek' && peek && (
                      <motion.div
                        initial={{ opacity: 0, y: -4 }}
                        animate={{ opacity: 1, y: 0 }}
                        className="flex min-w-0 items-center gap-1.5 px-4 pb-3 text-[13px]"
                      >
                        <span className="shrink-0 font-semibold">
                          {byId.get(peek.botId)?.name ?? t('common.bot')}
                        </span>
                        <span className="min-w-0 truncate text-white/70" dir="auto">
                          {peekLine(peek, byId.get(peek.botId)?.name ?? t('common.bot'), locale, (summary) =>
                            t('quick.login', { summary }),
                          )}
                        </span>
                      </motion.div>
                    )}
                  </button>
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </MotionConfig>
  );
}

function OpenCard({
  a,
  bot,
  at,
  count,
  bar,
  notch,
  locale,
  draft,
  setDraft,
  inputRef,
  busy,
  failed,
  onMove,
  onChoose,
  onDecide,
  onSend,
  onOpen,
  onLater,
}: {
  a: Approval;
  bot: Bot | undefined;
  at: number;
  count: number;
  bar: number;
  notch: boolean;
  locale: Parameters<typeof cardText>[2];
  draft: string;
  setDraft(v: string): void;
  inputRef: React.RefObject<HTMLInputElement | null>;
  busy: boolean;
  failed: boolean;
  onMove(by: number): void;
  onChoose(option: string): void;
  onDecide(d: 'allow' | 'deny'): void;
  onSend(): void;
  onOpen(): void;
  onLater(): void;
}) {
  const t = useT();
  const botName = bot?.name ?? t('common.bot');
  const card = cardOf(a);
  const question = a.kind === 'question' ? questionItems(a).items[0] : undefined;
  const text = cardText(a, botName, locale, (summary) => t('quick.login', { summary }));
  const verb =
    a.kind === 'tool' ? t('island.wants') : a.kind === 'login' ? t('island.signIn') : t('island.asks');

  return (
    <motion.div
      key={a.id}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.15, delay: 0.05 }}
      className="flex max-h-[456px] flex-col"
    >
      {/* The row in the menu bar; with a notch its middle stays empty, under the camera. */}
      <div className="flex shrink-0 items-center gap-2 px-4" style={{ height: Math.max(bar, 36) }}>
        {bot && (
          <BotAvatar avatar={bot.avatar} material={bot.material} color={bot.color} seed={bot.id} size={22} />
        )}
        <span className={cn('min-w-0 truncate', notch && 'max-w-[140px]')}>
          <span className="font-semibold">{botName}</span> <span className="text-white/55">{verb}</span>
        </span>
        <span className="flex-1" />
        {count > 1 && (
          <span className="flex shrink-0 items-center gap-0.5 text-xs text-white/60 tabular-nums">
            <IconButton label={t('island.previous')} disabled={at === 0} onClick={() => onMove(-1)}>
              <ChevronLeft className="size-4" />
            </IconButton>
            {at + 1} / {count}
            <IconButton label={t('island.next')} disabled={at >= count - 1} onClick={() => onMove(1)}>
              <ChevronRight className="size-4" />
            </IconButton>
          </span>
        )}
      </div>

      <div className="min-h-0 overflow-y-auto px-4 pt-1 pb-3">
        <p dir="auto" className="text-[15px] leading-snug break-words whitespace-pre-wrap text-white">
          {text}
        </p>

        {card.kind === 'question' && question && (
          <div className="mt-3 space-y-1">
            {question.options.slice(0, 9).map((o, i) => (
              <button
                key={o}
                type="button"
                disabled={busy}
                onClick={() => onChoose(o)}
                className="group flex w-full items-center gap-3 rounded-xl bg-white/[0.06] px-3 py-2 text-start transition-colors hover:bg-white/[0.12] disabled:opacity-50"
              >
                <KeyCap>{i + 1}</KeyCap>
                <span dir="auto" className="min-w-0 break-words">
                  {o}
                </span>
              </button>
            ))}
            <form
              className="mt-2 flex items-center gap-2 rounded-xl bg-white/[0.06] py-1 ps-3 pe-1 focus-within:bg-white/[0.1]"
              onSubmit={(e) => {
                e.preventDefault();
                onSend();
              }}
            >
              <input
                ref={inputRef}
                dir="auto"
                value={draft}
                disabled={busy}
                onChange={(e) => setDraft(e.target.value)}
                placeholder={t('island.writePlaceholder')}
                className="min-w-0 flex-1 bg-transparent py-1.5 text-white outline-none placeholder:text-white/40"
              />
              <button
                type="submit"
                disabled={busy || !draft.trim()}
                aria-label={t('island.send')}
                title={t('island.send')}
                className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-white text-black transition-opacity disabled:opacity-25"
              >
                <ArrowUp className="size-4" />
              </button>
            </form>
          </div>
        )}

        {card.kind === 'tool' && (
          <div className="mt-3 grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => onDecide('deny')}
              className="flex items-center justify-center gap-2 rounded-xl bg-white/[0.08] px-3 py-2 transition-colors hover:bg-white/[0.14] disabled:opacity-50"
            >
              <KeyCap>2</KeyCap>
              {t('approval.deny')}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => onDecide('allow')}
              className="flex items-center justify-center gap-2 rounded-xl bg-white px-3 py-2 font-medium text-black transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              <KeyCap dark>1</KeyCap>
              {t('approval.allowOnce')}
            </button>
          </div>
        )}

        {failed && <p className="mt-2 text-xs text-red-400">{t('island.failed')}</p>}
      </div>

      <div className="flex shrink-0 items-center gap-2 border-t border-white/[0.08] px-4 py-2.5">
        <button
          type="button"
          onClick={onLater}
          className="rounded-lg px-2 py-1 text-white/60 transition-colors hover:bg-white/[0.08] hover:text-white"
        >
          {t('island.later')}
        </button>
        <span className="flex-1" />
        <button
          type="button"
          onClick={onOpen}
          className={cn(
            'rounded-lg px-3 py-1.5 transition-colors',
            card.kind === 'open'
              ? 'bg-white font-medium text-black hover:opacity-90'
              : 'text-white/80 hover:bg-white/[0.08] hover:text-white',
          )}
        >
          {t('island.open')}
        </button>
      </div>
    </motion.div>
  );
}

/** The bots that wait, each once, the one that asked first first. */
function uniqueBots(waiting: Approval[], byId: Map<string, Bot>): Bot[] {
  const out: Bot[] = [];
  for (const a of waiting) {
    const bot = byId.get(a.botId);
    if (bot && !out.includes(bot)) out.push(bot);
  }
  return out;
}

function Faces({ bots, size }: { bots: Bot[]; size: number }) {
  return (
    <span className="flex shrink-0 items-center">
      {bots.map((b, i) => (
        <span
          key={b.id}
          className="rounded-full ring-2 ring-black"
          style={{ marginInlineStart: i ? -size / 3 : 0, zIndex: bots.length - i }}
        >
          <BotAvatar avatar={b.avatar} material={b.material} color={b.color} seed={b.id} size={size} />
        </span>
      ))}
    </span>
  );
}

/** How many wait, with a light that breathes while they do. */
function Count({ n }: { n: number }) {
  return (
    <span className="flex shrink-0 items-center gap-1.5 text-xs font-semibold text-amber-300 tabular-nums">
      <span className="relative flex size-2">
        <span className="absolute inset-0 animate-ping rounded-full bg-amber-400/60 motion-reduce:hidden" />
        <span className="relative size-2 rounded-full bg-amber-400" />
      </span>
      {n}
    </span>
  );
}

function KeyCap({ children, dark }: { children: React.ReactNode; dark?: boolean }) {
  return (
    <kbd
      className={cn(
        'inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-md px-1 font-sans text-[11px] tabular-nums',
        dark ? 'bg-black/10 text-black/60' : 'bg-white/[0.1] text-white/60',
      )}
    >
      {children}
    </kbd>
  );
}

function IconButton({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled: boolean;
  onClick(): void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="flex size-6 items-center justify-center rounded-md text-white/70 hover:bg-white/[0.1] hover:text-white disabled:opacity-25"
    >
      {children}
    </button>
  );
}

/**
 * The card's first line after the bot's name, which the peek shows on its own: a step a tool would
 * take is worded with the name at its start ("Kahya wants to…").
 */
function peekLine(...[a, botName, locale, login]: Parameters<typeof cardText>): string {
  const line = cardText(a, botName, locale, login).split('\n', 1)[0] ?? '';
  return line.startsWith(botName) ? line.slice(botName.length).trimStart() : line;
}
