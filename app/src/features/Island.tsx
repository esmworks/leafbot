import { cardPlace, joinPicks, questionItems, splitPicks, type Approval, type Bot } from '@leafbot/shared';
import { useMutation } from '@tanstack/react-query';
import { Check, ChevronLeft, ChevronRight, ArrowUp, LoaderCircle, X } from 'lucide-react';
import { AnimatePresence, motion, MotionConfig, useReducedMotion } from 'motion/react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { BotAvatar } from '@/components/BotAvatar';
import { useLocale, useT } from '@/i18n';
import { desktop } from '@/lib/desktop';
import {
  afterAnswer,
  islandCardKind,
  islandLayout,
  islandShapeOf,
  newArrivals,
  WORK_WING,
  type IslandMode,
} from '@/lib/island';
import { cn } from '@/lib/utils';
import { useIslandCards, type IslandCard, type IslandWork } from './islandServers';
import { cardText } from './waitingCards';

/** How long a card that just arrived is shown in the small shape before it folds back. */
const PEEK_MS = 6000;
/** How long the shape says an answer went before it goes. */
const SENT_MS = 1400;

const SPRING = { type: 'spring', stiffness: 420, damping: 36, mass: 0.9 } as const;

/**
 * The desktop app's strip at the top of the screen. It is drawn in a transparent window over the
 * menu bar and stays out of sight while nothing waits. When a bot asks something, a small black
 * shape hangs from the top edge with who asks and how many wait; a new card shows its first line
 * for a moment. Clicked, it opens to the card itself, to be answered there: an option, an answer of
 * one's own, allowing or refusing a step, or opening the chat for anything more. It shows the cards
 * of all the person's servers, those of the server the window shows first (`islandServers.ts`). While
 * nothing waits but a bot is at work, the shape shows who works; clicked, it opens that bot's
 * conversation in the app, or a list to pick one from when several work. On a Mac with a camera
 * notch the shape grows around it and keeps its middle clear.
 */
export function Island() {
  const t = useT();
  const locale = useLocale((s) => s.locale);
  const still = useReducedMotion() ?? false;
  const shape = useMemo(() => islandShapeOf(location.search), []);
  const {
    cards: waiting,
    work,
    loaded,
    servers,
    quiet,
    answer: answerOn,
    openWork,
  } = useIslandCards(t('connection.thisComputer'));
  const [mode, setMode] = useState<IslandMode>('compact');
  // The open card, by its key: cards of the server the window shows come first, so one arriving
  // there moves the rest, and the card on screen must not change under the person. `index` is where
  // it was, for when it goes (answered elsewhere).
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [index, setIndex] = useState(0);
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

  const found = waiting.findIndex((c) => c.key === openKey);
  const at = found >= 0 ? found : Math.max(0, Math.min(index, waiting.length - 1));
  const current = waiting[at] ?? null;
  // A card that waits comes before the work, which is shown only while nothing waits.
  const atWork = waiting.length === 0 && work.length > 0;
  const shown = mode === 'sent' || waiting.length > 0 || atWork;

  useLayoutEffect(() => {
    const el = cardRef.current;
    if (mode !== 'open' || !el) return;
    const observer = new ResizeObserver(() => setCardHeight(el.offsetHeight));
    observer.observe(el);
    return () => observer.disconnect();
  }, [mode, current?.key]);

  // The page around the shape is see-through; the shell shows the window once that is so.
  useLayoutEffect(() => {
    document.documentElement.classList.add('island');
    void desktop?.islandPointer?.(false);
  }, []);

  // A card that arrives while the shape is small is shown for a moment; those there at the start are not.
  useEffect(() => {
    if (!loaded) return;
    const ids = waiting.map((c) => c.key);
    // A server reached for the first time brings the cards it already had, which are not news.
    const fresh = newArrivals(seen.current, ids).filter((key) => !quiet.has(key));
    seen.current = new Set(ids);
    if (!fresh.length) return;
    // Open on other cards, it stays open; the new one is among them. Left open on cards answered
    // elsewhere since, it starts again small rather than opening by itself.
    if (mode === 'open' && fresh.length < ids.length) return;
    setPeekId(fresh[fresh.length - 1]!);
    setMode('peek');
  }, [loaded, waiting, mode, quiet]);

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

  const answer = useMutation({
    mutationFn: ({
      card,
      ...d
    }: {
      card: IslandCard;
      decision: 'allow' | 'deny';
      answer?: string;
      answers?: string[];
    }) => answerOn(card, d),
    onSuccess: (_, { card }) => {
      setFailed(false);
      // The next card is the one that took the answered one's place.
      const rest = waiting.filter((c) => c.key !== card.key);
      const next = Math.max(0, Math.min(at, rest.length - 1));
      setOpenKey(rest[next]?.key ?? null);
      setIndex(next);
      if (rest.length === 0) {
        setMode('sent');
        void desktop?.islandRelease?.();
      }
    },
    onError: () => setFailed(true),
  });

  // The list of bots at work folds once the last one is done: left open, it would open again by
  // itself when a bot next starts.
  const [wasAtWork, setWasAtWork] = useState(atWork);
  if (atWork !== wasAtWork) {
    setWasAtWork(atWork);
    if (!atWork && mode === 'open' && !current) setMode('compact');
  }

  const open = () => {
    setOpenKey(waiting[0]?.key ?? null);
    setIndex(0);
    setFailed(false);
    setMode('open');
  };
  const fold = () => {
    setMode('compact');
    void desktop?.islandRelease?.();
  };
  // One bot at work opens its conversation; several, or one whose conversation is not known yet, the list.
  const showWork = () => {
    if (work.length === 1 && openWork(work[0]!)) fold();
    else {
      setFailed(false);
      setMode('open');
    }
  };
  const openWorkInApp = (w: IslandWork) => {
    if (openWork(w)) fold();
  };
  const move = (by: number) => {
    setFailed(false);
    const next = Math.max(0, Math.min(waiting.length - 1, at + by));
    setOpenKey(waiting[next]?.key ?? null);
    setIndex(next);
  };
  // On its own server, which the window moves to first when it shows another.
  const openInApp = (c: IslandCard) => {
    fold();
    void desktop?.islandOpen?.(c.serverId, cardPlace(c.a).threadId);
  };
  const decide = (card: IslandCard, decision: 'allow' | 'deny') => answer.mutate({ card, decision });
  const reply = (card: IslandCard, d: { answer?: string; answers?: string[] }) =>
    answer.mutate({ card, decision: 'allow', ...d });

  useEffect(() => {
    if (mode !== 'open') return;
    const onKey = (e: KeyboardEvent) => {
      const typing = document.activeElement === inputRef.current;
      if (e.key === 'Escape') {
        e.preventDefault();
        if (typing && inputRef.current?.value) inputRef.current.blur();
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
      // A question's own keys are taken by its card (`QuestionSteps`).
      const kind = islandCardKind(current.a.kind);
      const n = Number(e.key);
      if (kind === 'tool' && (n === 1 || n === 2)) {
        e.preventDefault();
        decide(current, n === 1 ? 'allow' : 'deny');
      } else if (kind === 'open' && e.key === 'Enter') {
        e.preventDefault();
        openInApp(current);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const layout = islandLayout(mode, shape, atWork && mode === 'compact');
  const peek = waiting.find((c) => c.key === peekId) ?? waiting[waiting.length - 1];
  const peekName = peek?.bot?.name ?? t('common.bot');
  const faces = uniqueBots(waiting).slice(0, 3);
  const workBots = work.flatMap((w) => (w.bot ? [w.bot] : []));
  const label = atWork
    ? t('island.workingSummary', { count: work.length })
    : t('island.summary', { count: waiting.length });
  const faceSize = Math.max(16, Math.min(22, shape.bar - 12));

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
              // The corners meet the screen's top edge on either side, inside the ltr wrapper above, so
              // start and end are its left and right in every language.
              className={cn(
                'pointer-events-auto relative bg-black text-[13px] text-white antialiased select-none',
                'before:absolute before:top-0 before:-start-2.5 before:size-2.5 before:bg-[radial-gradient(circle_at_0_100%,transparent_9.5px,#000_10px)]',
                'after:absolute after:top-0 after:-end-2.5 after:size-2.5 after:bg-[radial-gradient(circle_at_100%_100%,transparent_9.5px,#000_10px)]',
                mode === 'open' && 'shadow-[0_18px_50px_-12px_rgba(0,0,0,0.6)]',
              )}
              style={{ fontFamily: 'system-ui, -apple-system, sans-serif' }}
            >
              {/* Clips the content to the shape while it changes size; the corners at the top edge stay outside. */}
              <div className="h-full w-full overflow-hidden rounded-[inherit]">
                {mode === 'open' && current ? (
                  <div ref={cardRef}>
                    <OpenCard
                      a={current.a}
                      bot={current.bot}
                      server={servers > 1 ? current.server.name : null}
                      at={at}
                      count={waiting.length}
                      bar={shape.bar}
                      notch={shape.notch}
                      locale={locale}
                      inputRef={inputRef}
                      busy={answer.isPending}
                      failed={failed}
                      onMove={move}
                      onDecide={(d) => decide(current, d)}
                      onReply={(d) => reply(current, d)}
                      onOpen={() => openInApp(current)}
                      onLater={fold}
                    />
                  </div>
                ) : mode === 'open' && atWork ? (
                  <div ref={cardRef}>
                    <WorkList work={work} servers={servers} bar={shape.bar} onOpen={openWorkInApp} />
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={mode === 'sent' ? undefined : atWork ? showWork : open}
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
                      ) : atWork ? (
                        <>
                          {/* Beside a camera notch, kept to its side of it. */}
                          <span
                            className="flex min-w-0 flex-1 items-center gap-2"
                            style={shape.notch ? { maxWidth: WORK_WING - 12 } : undefined}
                          >
                            {work.length === 1 ? (
                              <>
                                {workBots[0] && <Faces bots={workBots} size={faceSize} />}
                                <span className="min-w-0 truncate font-semibold">
                                  {work[0]!.bot?.name ?? t('common.bot')}
                                </span>
                              </>
                            ) : (
                              <>
                                <Faces bots={workBots.slice(0, 3)} size={faceSize} apart />
                                {work.length > 3 && (
                                  <span className="shrink-0 text-xs text-white/70 tabular-nums">
                                    +{work.length - 3}
                                  </span>
                                )}
                              </>
                            )}
                          </span>
                          <Working label={t('island.working')} />
                        </>
                      ) : (
                        <>
                          <Faces bots={faces} size={faceSize} />
                          {!shape.notch && peek && mode !== 'peek' && (
                            <span className="mx-2 min-w-0 flex-1 truncate text-center text-xs text-white/70">
                              {peekName}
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
                        <span className="shrink-0 font-semibold">{peekName}</span>
                        <span className="min-w-0 truncate text-white/70" dir="auto">
                          {peekLine(peek.a, peekName, locale, (summary) => t('quick.login', { summary }))}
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
  server,
  at,
  count,
  bar,
  notch,
  locale,
  inputRef,
  busy,
  failed,
  onMove,
  onDecide,
  onReply,
  onOpen,
  onLater,
}: {
  a: Approval;
  bot: Bot | undefined;
  /** The server the card comes from, named while the strip shows more than one. */
  server: string | null;
  at: number;
  count: number;
  bar: number;
  notch: boolean;
  locale: Parameters<typeof cardText>[2];
  inputRef: React.RefObject<HTMLInputElement | null>;
  busy: boolean;
  failed: boolean;
  onMove(by: number): void;
  onDecide(d: 'allow' | 'deny'): void;
  onReply(d: { answer?: string; answers?: string[] }): void;
  onOpen(): void;
  onLater(): void;
}) {
  const t = useT();
  const botName = bot?.name ?? t('common.bot');
  const kind = islandCardKind(a.kind);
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
          {server && <span className="ms-1.5 text-xs text-white/40">{server}</span>}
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
        {kind === 'question' ? (
          <QuestionSteps key={a.id} a={a} busy={busy} inputRef={inputRef} onReply={onReply} />
        ) : (
          <p dir="auto" className="text-[15px] leading-snug break-words whitespace-pre-wrap text-white">
            {text}
          </p>
        )}

        {kind === 'tool' && (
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
            kind === 'open'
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

/**
 * A question card answered in the strip, one question at a time: an option is a click or its
 * number, an answer of one's own is typed, a question that takes several picks ticks them and goes
 * on with a button. A secret is typed out of sight and never shown back. Each question is answered
 * before the card is sent, and an earlier one can be gone back to.
 */
function QuestionSteps({
  a,
  busy,
  inputRef,
  onReply,
}: {
  a: Approval;
  busy: boolean;
  inputRef: React.RefObject<HTMLInputElement | null>;
  onReply(d: { answer?: string; answers?: string[] }): void;
}) {
  const t = useT();
  const { title, items } = useMemo(() => questionItems(a), [a]);
  const [step, setStep] = useState(0);
  const [answers, setAnswers] = useState<string[]>(() => items.map(() => ''));
  const [draft, setDraft] = useState('');
  // A secret pasted over several lines (a private key), kept whole: the field would drop the line breaks.
  const [pasted, setPasted] = useState('');
  const item = items[step]!;
  const many = items.length > 1;
  const given = answers[step] ?? '';
  const options = item.secret ? [] : item.options.slice(0, 9);
  const picks = item.multi ? splitPicks(given) : [];

  // A question with nothing to pick is answered by typing, so the field is ready for it; one with
  // options leaves the field, so their numbers pick them.
  useEffect(() => {
    if (!options.length) inputRef.current?.focus();
    else if (document.activeElement === inputRef.current) inputRef.current?.blur();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);

  // A typed draft never follows to another question, so a secret one cannot show in plain sight;
  // an answer of one's own comes back into the field to be changed.
  const go = (to: number) => {
    const back = items[to]!;
    const kept = answers[to] ?? '';
    setStep(to);
    setPasted('');
    setDraft(!back.secret && !back.multi && !back.options.includes(kept) ? kept : '');
  };
  const settle = (value: string) => {
    const { answers: next, next: open } = afterAnswer(answers, step, value);
    setAnswers(next);
    if (open !== null) go(open);
    else onReply(many ? { answers: next } : { answer: next[0]! });
  };
  const setPicks = (next: string[]) => setAnswers(answers.map((x, i) => (i === step ? joinPicks(next) : x)));
  const choose = (o: string) => {
    if (busy) return;
    if (!item.multi) return settle(o);
    setPicks(picks.includes(o) ? picks.filter((p) => p !== o) : [...picks, o]);
  };
  const write = () => {
    if (busy) return;
    const value = pasted || draft.trim();
    if (item.multi) {
      // Words written beside the ticked options join them; with nothing typed, it goes on.
      if (value && !picks.includes(value)) setPicks([...picks, value]);
      else if (!value && given) settle(given);
      setDraft('');
      return;
    }
    if (value) settle(value);
    else if (given) settle(given);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (document.activeElement === inputRef.current || busy || e.metaKey || e.ctrlKey || e.altKey) return;
      const n = Number(e.key);
      if (n >= 1 && n <= options.length) {
        e.preventDefault();
        choose(options[n - 1]!);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (item.multi && given) settle(given);
        else inputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const placeholder = item.secret
    ? t(given ? 'question.secretGiven' : 'question.secretPlaceholder')
    : t(options.length ? 'island.writePlaceholder' : 'question.placeholder');
  const last = afterAnswer(answers, step, given || ' ').next === null;

  return (
    <>
      {title && (
        <p dir="auto" className="mb-1 text-xs text-white/55">
          {title}
        </p>
      )}
      <p dir="auto" className="text-[15px] leading-snug break-words whitespace-pre-wrap text-white">
        {item.question}
      </p>
      {item.context && (
        <p dir="auto" className="mt-1 text-[13px] leading-snug break-words whitespace-pre-wrap text-white/55">
          {item.context}
        </p>
      )}
      <div className="mt-3 space-y-1">
        {options.map((o, i) => {
          const on = item.multi ? picks.includes(o) : given === o;
          return (
            <button
              key={o}
              type="button"
              disabled={busy}
              aria-pressed={item.multi ? on : undefined}
              onClick={() => choose(o)}
              className={cn(
                'group flex w-full items-center gap-3 rounded-xl px-3 py-2 text-start transition-colors disabled:opacity-50',
                on ? 'bg-white/[0.16]' : 'bg-white/[0.06] hover:bg-white/[0.12]',
              )}
            >
              <KeyCap>{i + 1}</KeyCap>
              <span dir="auto" className="min-w-0 flex-1 break-words">
                {o}
              </span>
              {on && <Check className="size-4 shrink-0 text-white/80" />}
            </button>
          );
        })}
        {item.multi &&
          picks
            .filter((p) => !item.options.includes(p))
            .map((p) => (
              <button
                key={p}
                type="button"
                disabled={busy}
                aria-pressed
                onClick={() => setPicks(picks.filter((x) => x !== p))}
                className="flex w-full items-center gap-3 rounded-xl bg-white/[0.16] px-3 py-2 text-start disabled:opacity-50"
              >
                <span dir="auto" className="min-w-0 flex-1 break-words">
                  {p}
                </span>
                <Check className="size-4 shrink-0 text-white/80" />
              </button>
            ))}
        <form
          className="mt-2 flex items-center gap-2 rounded-xl bg-white/[0.06] py-1 ps-3 pe-1 focus-within:bg-white/[0.1]"
          onSubmit={(e) => {
            e.preventDefault();
            write();
          }}
        >
          {pasted ? (
            <span className="flex min-w-0 flex-1 items-center gap-1.5 py-1.5 text-white/70">
              {t('question.secretLines', { count: pasted.trim().split(/\r?\n/).length })}
              <button
                type="button"
                onClick={() => setPasted('')}
                aria-label={t('question.secretClear')}
                title={t('question.secretClear')}
                className="flex size-5 items-center justify-center rounded-md text-white/60 hover:bg-white/[0.1] hover:text-white"
              >
                <X className="size-3.5" />
              </button>
            </span>
          ) : (
            <input
              ref={inputRef}
              dir="auto"
              type={item.secret ? 'password' : 'text'}
              autoComplete={item.secret ? 'off' : undefined}
              value={draft}
              disabled={busy}
              onChange={(e) => setDraft(e.target.value)}
              onPaste={(e) => {
                const text = e.clipboardData.getData('text');
                if (!item.secret || !/\r?\n/.test(text.trim())) return;
                e.preventDefault();
                setDraft('');
                setPasted(text);
              }}
              placeholder={placeholder}
              className="min-w-0 flex-1 bg-transparent py-1.5 text-white outline-none placeholder:text-white/40"
            />
          )}
          <button
            type="submit"
            disabled={busy || !(pasted || draft.trim() || (!item.multi && given))}
            aria-label={t('island.send')}
            title={t('island.send')}
            className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-white text-black transition-opacity disabled:opacity-25"
          >
            <ArrowUp className="size-4" />
          </button>
        </form>
      </div>
      {(many || item.multi) && (
        <div className="mt-3 flex items-center gap-2">
          {many && (
            <span className="flex gap-1.5">
              {items.map((_, i) => (
                <span
                  key={i}
                  className={cn(
                    'size-1.5 rounded-full',
                    i === step ? 'bg-white' : answers[i] ? 'bg-white/50' : 'bg-white/20',
                  )}
                />
              ))}
            </span>
          )}
          <span className="flex-1" />
          {many && step > 0 && (
            <button
              type="button"
              disabled={busy}
              onClick={() => go(step - 1)}
              className="rounded-lg px-2 py-1 text-white/70 transition-colors hover:bg-white/[0.08] hover:text-white disabled:opacity-50"
            >
              {t('question.back')}
            </button>
          )}
          {item.multi && (
            <button
              type="button"
              disabled={busy || !given}
              onClick={() => settle(given)}
              className="rounded-lg bg-white px-3 py-1 font-medium text-black transition-opacity hover:opacity-90 disabled:opacity-25"
            >
              {t(last ? 'question.send' : 'question.next')}
            </button>
          )}
        </div>
      )}
    </>
  );
}

/** The bots that wait, each once (a bot of each server on its own), the one that asked first first. */
function uniqueBots(waiting: IslandCard[]): Bot[] {
  const out = new Map<string, Bot>();
  for (const c of waiting) {
    const key = `${c.serverId}:${c.a.botId}`;
    if (c.bot && !out.has(key)) out.set(key, c.bot);
  }
  return [...out.values()];
}

/**
 * The bots' faces: overlapping, each ringed in the shape's black, where room is short; `apart`, side
 * by side, where there is room, since the ring cuts into a face of the same color as a black wedge.
 */
function Faces({ bots, size, apart }: { bots: Bot[]; size: number; apart?: boolean }) {
  return (
    <span className={cn('flex shrink-0 items-center', apart && 'gap-1')}>
      {bots.map((b, i) => (
        <span
          key={b.id}
          // A block of its own: left inline, the line's room for descenders lifts the face above the text.
          className={cn('flex rounded-full', !apart && 'ring-2 ring-black')}
          style={apart ? undefined : { marginInlineStart: i ? -size / 3 : 0, zIndex: bots.length - i }}
        >
          <BotAvatar avatar={b.avatar} material={b.material} color={b.color} seed={b.id} size={size} />
        </span>
      ))}
    </span>
  );
}

/** That bots are at work: a turning ring and the word. */
function Working({ label }: { label: string }) {
  return (
    <span className="flex shrink-0 items-center gap-1.5 text-xs font-semibold text-emerald-300">
      <LoaderCircle aria-hidden className="size-3.5 animate-spin motion-reduce:animate-none" />
      {label}
    </span>
  );
}

/** The bots at work, each opening its conversation in the app; one whose conversation is not known yet cannot. */
function WorkList({
  work,
  servers,
  bar,
  onOpen,
}: {
  work: IslandWork[];
  /** How many servers the strip shows; past one, each bot's server is named. */
  servers: number;
  bar: number;
  onOpen(w: IslandWork): void;
}) {
  const t = useT();
  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.15, delay: 0.05 }}
      className="flex max-h-[456px] flex-col"
    >
      {/* The row in the menu bar; with a notch its middle stays empty, under the camera. */}
      <div className="flex shrink-0 items-center px-4" style={{ height: Math.max(bar, 36) }}>
        <Working label={t('island.working')} />
      </div>
      <div className="min-h-0 overflow-y-auto px-2 pb-2">
        {work.map((w) => (
          <button
            key={w.key}
            type="button"
            disabled={!w.threadId}
            onClick={() => onOpen(w)}
            title={w.threadId ? t('island.open') : undefined}
            className="flex w-full items-center gap-2.5 rounded-xl px-2 py-2 text-start transition-colors hover:bg-white/[0.08] disabled:hover:bg-transparent"
          >
            {w.bot && (
              <BotAvatar
                avatar={w.bot.avatar}
                material={w.bot.material}
                color={w.bot.color}
                seed={w.bot.id}
                size={22}
              />
            )}
            <span className="min-w-0 flex-1 truncate">
              <span className="font-semibold">{w.bot?.name ?? t('common.bot')}</span>
              {servers > 1 && <span className="ms-1.5 text-xs text-white/40">{w.server.name}</span>}
            </span>
            <LoaderCircle
              aria-hidden
              className="size-3.5 shrink-0 animate-spin text-emerald-300 motion-reduce:animate-none"
            />
          </button>
        ))}
      </div>
    </motion.div>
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
