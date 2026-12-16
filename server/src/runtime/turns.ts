import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { Readable } from 'node:stream';
import {
  describeAction,
  INTL_LOCALE,
  LOCALES,
  planProviderOf,
  selectsTools,
  toolPicker,
  type Bot,
  type BotActionHow,
  type Effort,
  type LiveText,
  outsideIn,
  type OutsideTrigger,
  PERSON_BROWSER,
  PERSON_COMPUTER,
  PERSON_PHONE,
  applyMailCardEdits,
} from '@leafbot/shared';
import { and, asc, desc, eq, gt, inArray, isNull, lt, sql } from 'drizzle-orm';
import type { Ctx } from '../context';
import { schema } from '../db';
import { atLeast } from '../services/access';
import { redactSecrets } from '../services/secrets';
import { saveUpload } from '../uploads';
import {
  endsSilent,
  isSilentReply,
  maybeSilentReply,
  SILENT_REPLY,
  withoutSilentEnd,
  toolPermName,
  type Engine,
  type PermissionAnswer,
  type TurnOutcome,
} from '../engine/types';
import { translator, type T } from '../i18n';
import type { SpendStop } from '../services/usage';
import {
  allowRulesFor,
  askRuleFor,
  askRuleMatches,
  blockRuleFor,
  cappedMode,
  decide,
  modeFor,
  READ_ONLY_TOOLS,
  reportOnlyTurn,
  reportsTo,
} from '../services/approvals';
import { carriesToken, scrubCanary, type CanaryHit } from '../services/canary';
import { publicHost } from '../services/skill-link';
import type { PlanItem } from '../engine/types';
import { isUniqueViolation, newId, readableError, truncate } from '../util';
import { submitsOnMac } from '../computer/person';
import { refusingEngine } from '../engine/acp';
import { hostFetches, hostSecret as hostSecretOf } from './host-shell';
import { markedOutside, outsideRead, outsideSource, resembledSite } from './outside';
import { worthReview } from '../services/reviewer';
import { MAX_SOURCES } from '../services/canary';
import { ownerWords, requestedBy } from './owner-words';
import { MemoryGate, type Seat } from './memory';
import { maxTurnsCap } from '../services/settings';
import { answerElicitation } from '../connections/elicit';
import { askPerson } from '../tools';
import { outgoingFile } from '../tools/files';
import { sandboxFor, workspacePaths } from '../workspace';
import { placeOf } from '../services/memory';
import { buildSystemPrompt, HANDOFF_MESSAGES, handoffPrompt, nowLine, postedText } from './prompt';
import { catastrophic, readsOnlyLine } from './safety';
import { confinedWrite, ownBoxStep } from './own-box';
import { SubagentCards } from './subagent-cards';
import { isRehearsalRead } from './rehearsal';
import { KeptSteps } from './kept-steps';
import { TurnWatchdog, type Stall } from './watchdog';
import type { Services } from '../services';
import { OWNER_ID } from '../users';

export type TurnRow = typeof schema.turns.$inferSelect;
export type TurnSource = TurnRow['source'];
/** What folding an idle conversation came to; `skipped` when it could not be tried now. */
export type FoldResult = 'skipped' | 'folded' | 'failed';

const PRIORITY: Record<TurnSource, number> = {
  user: 0,
  reaction: 1,
  routine: 1,
  followup: 1,
  ticket: 1,
  bot: 2,
  upkeep: 3,
};

/** What let a step that changes something through, for the bot's list of what it did. */
type LetThrough = { how: BotActionHow; rule?: string; approvalId?: string };

/** What Claude Code asks before a sandboxed command reaches a host the sandbox does not list. */
const SANDBOX_NETWORK = 'SandboxNetworkAccess';
/** The host of an address a tool was given; empty when it is not one. */
function urlHost(url: unknown): string {
  try {
    return typeof url === 'string' ? new URL(url).hostname : '';
  } catch {
    return '';
  }
}

/** Built-in tools that only read from the web. */
const WEB_READS = ['WebSearch', 'WebFetch', SANDBOX_NETWORK];
/** The app's own tool that opens a page in the bot's browser, by the name a permission request uses. */
const BROWSER_OPEN = toolPermName({ name: 'browser_open' });

/** Turns the person started from the app, who is likely there to answer a card. */
/** How model servers say a request does not fit the context window (local servers included). */
export const CONTEXT_FULL =
  /context[ _](length|window)|maximum context|too many tokens|exceeds? the (model'?s? )?(context|maximum)|n_ctx|prompt is too long|\b413\b|(request|payload|entity) too large/i;

/** Whether a failed run says the conversation no longer fits the model. */
function contextFull(outcome: { message: string; contextFull?: boolean }): boolean {
  return !!outcome.contextFull || CONTEXT_FULL.test(outcome.message);
}

/** Where a conversation keeps the pages of the MCP app views shown in it. */
export const APP_DIR = '.apps';

/**
 * The call result a view gets back when it opens, kept small: the structured part goes first, then
 * long texts are cut, so a big result does not bloat every load of the conversation.
 */
export function viewResult(result: { content?: unknown; structuredContent?: unknown; isError?: boolean }) {
  const max = 200_000;
  let r: Record<string, unknown> = { ...result };
  if (JSON.stringify(r).length > max) {
    const { structuredContent: _drop, ...rest } = r;
    r = rest;
  }
  if (JSON.stringify(r).length > max && Array.isArray(r.content)) {
    r.content = (r.content as Record<string, unknown>[])
      .filter((c) => c.type === 'text')
      .map((c) => ({ type: 'text', text: String(c.text ?? '').slice(0, 20_000) }));
  }
  return r;
}

/** Why a stalled turn was stopped, naming the tool that never ended when there was one. */
export function stallText(stall: Stall, t: T): string {
  const minutes = Math.max(1, Math.round(stall.ms / 60_000));
  if (stall.cause === 'silent') return t('turn.stalled', { minutes });
  // `mcp__server__name` reads as the tool's own name.
  const tool = stall.tool.split('__').at(-1) || stall.tool;
  return t('turn.stalledTool', { minutes, tool });
}

/** Why a turn did not start: the spending limit it would go past, and where to change it. */
export function spendText(stop: SpendStop, name: string, t: T): string {
  const key =
    stop.scope === 'server'
      ? stop.period === 'day'
        ? 'turn.spendLimitDay'
        : 'turn.spendLimit'
      : stop.scope === 'person'
        ? 'turn.personSpendLimit'
        : stop.period === 'day'
          ? 'turn.botSpendLimitDay'
          : 'turn.botSpendLimit';
  return t(key, { name, spent: stop.spentUsd.toFixed(2), limit: stop.limitUsd.toFixed(2) });
}

/** Whether the text names a skill as `$name`, as a word of its own. */
export function taggedSkill(text: string, name: string): boolean {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[\\s(])\\$${escaped}(?![\\w-])`).test(text);
}

/** A Claude model's family as the advisor setting names it: `claude-opus-5-5` and `opus[1m]` are `opus`. */
export function claudeFamily(model: string): string {
  return model
    .toLowerCase()
    .replace(/^claude-/, '')
    .split(/[-[]/)[0]!;
}

/**
 * The advisor a bot's runs may consult, from the setting of its engine: a Claude alias for Claude's
 * own advisor tool, `provider/model` for the tool of bots on other providers. None when the bot's own
 * model is that one (for Claude, of that family), which would only advise itself. `botModel` is the
 * bot's own, not a routine step's: the session's runs then all ask the same, and for Claude the CLI
 * keeps the advisor's past answers and the cached conversation from run to run.
 */
export function advisorFor(
  engine: string,
  botModel: string,
  settings: { claudeAdvisorModel: string; piAdvisorModel: string },
): { advisorModel?: string } {
  if (engine === 'claude') {
    const setting = settings.claudeAdvisorModel;
    return setting && claudeFamily(botModel) !== setting ? { advisorModel: setting } : {};
  }
  if (engine === 'pi') {
    const setting = settings.piAdvisorModel;
    return setting && setting !== botModel ? { advisorModel: setting } : {};
  }
  return {};
}

export const attended = (source: TurnSource) => source === 'user' || source === 'reaction';

interface Running {
  turn: TurnRow;
  controller: AbortController;
  done: Promise<void>;
  /** Waiting messages the person asked to hand to this turn while it runs. */
  steers: { turnId: string; messageId: string; prompt: string; outside: OutsideTrigger | null }[];
  /** Hand-overs still being written down; the turn waits for them before it ends. */
  handing: Promise<void>[];
  /** Words held until the turn has said its last (see `afterTurn`). */
  after: (() => Promise<void>)[];
  /** Set once the held words are being written: later ones go in at once. */
  ended: boolean;
  /** What the turn has shown of its reply so far, for a client that missed some of it. */
  live?: () => string;
}

export type TurnFinishedHook = (turn: TurnRow, outcome: TurnOutcome) => Promise<void>;

const interrupted = (
  message: string,
  o: { byPerson?: boolean; restarted?: boolean; resume?: boolean } = {},
): TurnOutcome => ({
  ok: false,
  kind: 'interrupted',
  message,
  text: '',
  sessionId: null,
  ...(o.byPerson && { byPerson: true }),
  ...(o.restarted && { restarted: true }),
  ...(o.resume && { resume: true }),
});

/**
 * Whether a turn's request is itself a run again of one cut short, in any language: the app's may
 * have changed since it was written.
 */
const resumedBefore = (prompt: string) =>
  LOCALES.some((l) => prompt.startsWith(translator(l)('prompt.resumeCut', { text: '' })));

/**
 * Whether a turn can run again from the note its stop left: a person's request, or a routine's
 * run, which goes on in the same run. Another bot's request is its sender's to ask again.
 */
const retriable = (turn: TurnRow) =>
  turn.source === 'user' ||
  (turn.source === 'routine' && !!turn.routineRunId && !turn.rehearsalId && !turn.jobId);

/** Conversations whose turns go on by themselves after a restart; see `resumable`. */
const RESUMED_KINDS = new Set(['user', 'room', 'routine', 'ticket']);

/**
 * Runs engine turns: one per thread, at most N at once, user turns first.
 * Queued turns live in the database so they survive restarts.
 */

/** A message stopped by the usage limit runs again this long after the limit resets. */
export const LIMIT_RETRY_DELAY_MS = 30_000;

/** Why a turn was stopped when its bot was paused, as its controller's abort reason. */
const PAUSED = 'paused';
/** The bot was archived while it worked: its running turn ends and says so. */
const ARCHIVED = 'archived';
/**
 * Why a turn was stopped when the server shut down (a deploy, a restart), as its controller's abort
 * reason: the turn ends as cut short by the restart, not as stopped by someone, so a bot that asked
 * for it knows to ask again and a scheduled run can be tried once more.
 */
const SHUTDOWN = 'shutdown';

/** The longest a stop waits for the turns it stopped to end before it goes on. */
const SETTLE_MS = 10_000;
/** How full a session must be, of the fold window, before it is folded while idle. */
const IDLE_FULL = 0.7;
/** How long a conversation must have been quiet before it is folded. */
const IDLE_AFTER_MS = 30 * 60_000;
/** How often quiet conversations are looked for, and how many are folded at each look. */
const SWEEP_MS = 5 * 60_000;
/** How soon turns held back for memory are looked at again; a finished turn looks at once. */
const ROOM_RECHECK_MS = 5_000;
const SWEEP_MAX = 3;
/** Conversations looked at for each sweep, past those that cannot be folded now. */
const SWEEP_LOOK = 50;
/** A fold the engine has not finished by then is stopped, so the conversation is not held. */
const FOLD_MS = 5 * 60_000;
/** Conversations a person talks in; the bot's own work and rooms are left to fold as they run. */
const FOLDED_KINDS = ['user', 'team'] as const;
/**
 * Keeps a connection's answer that is too long for the model in the conversation's folder, under
 * tool-results/, where the bot can read or search it with its own tools.
 */
function keepToolResult(threadDir: string) {
  return async (name: string, text: string) => {
    const dir = join(threadDir, 'tool-results');
    await mkdir(dir, { recursive: true });
    const safe = name.replace(/[^\w.-]+/g, '_').slice(0, 60);
    const file = join(dir, `${safe}-${new Date().toISOString().replace(/[:.]/g, '-')}.txt`);
    await writeFile(file, text, { mode: 0o600 });
    return file;
  };
}

/**
 * Keeps a file a connection's tool fetched (a mail's attachment) in the conversation folder, as a
 * file the person sends is kept: the bot reads it with its file tools, the library lists it, and
 * it goes with the conversation. The name comes from someone else's mail, so it is made a plain
 * one and never replaces a file there.
 */
function keepToolFile(threadDir: string) {
  return async (name: string, data: Buffer) => {
    await mkdir(threadDir, { recursive: true });
    const saved = await saveUpload(threadDir, name, Readable.from([data]));
    return join(threadDir, saved.name);
  };
}

/** The steps kept for one turn, and what of each step's input is kept. */
const MAX_KEPT_STEPS = 60;
const STEP_DETAIL_CHARS = 200;

/** The reads a turn asked by someone with no account here makes without a card. */
const GUEST_READS: ReadonlySet<string> = new Set([
  'skill_read',
  'memory_search',
  'bots_list',
  'models_list',
  'bot_profile',
]);

/**
 * The app's own tools that go on without a card in a run that only looks and reports (a report-only
 * routine's, or a check-in's). Every other tool of the app that is not a plain read is refused there: most are
 * "internal" only in the sense that they need no card at the bot's level (a table's rows, a ticket,
 * a browser click or typed text, a message in a chat, another bot's or a new conversation's work), and
 * a run held to reading must not change those. What stays is the bot's own bookkeeping (its notes,
 * follow-ups, run values, a quick reply, its plan), looking at pages and the screen, and the ways to
 * show the person what it found (a file, a page, a picture, a deck); none changes anything of theirs.
 */
const REPORT_ONLY_TOOLS: ReadonlySet<string> = new Set([
  'memory_search',
  'memory_write',
  'memory_update',
  'memory_forget',
  'memory_flag',
  'followup_add',
  'followup_drop',
  'promise_track',
  'quick_replies',
  'plan_update',
  'routine_set',
  'routine_failed',
  'routine_stop',
  'app_suggest',
  'send_file',
  'show_page',
  'page_to_image',
  'page_to_video',
  'slides_create',
  'browser_open',
  'browser_snapshot',
  'browser_scroll',
  'browser_history',
  'browser_tabs',
  'browser_screenshot',
  'browser_wait',
  'browser_hover',
  'browser_network',
  'browser_console',
  'computer_screenshot',
  'computer_scroll',
  'command_status',
]);

export class TurnManager {
  private running = new Map<string, Running>();
  /** Conversations being folded while idle, by id; a turn there waits until the fold is over. */
  private folding = new Map<
    string,
    { botId: string | null; controller: AbortController; done: Promise<void> }
  >();
  private upkeep: ReturnType<typeof setInterval> | null = null;
  private sweeping = false;
  private hooks: TurnFinishedHook[] = [];
  /** What hears of a rehearsal's turn ending; the other hooks never see one. */
  private rehearsalHooks: TurnFinishedHook[] = [];
  private signedOutHooks: ((botId: string) => void)[] = [];
  private scheduling: Promise<void> = Promise.resolve();
  private stopped = false;
  /** Holds a new turn back while the memory has no room for it; null where the server does not. */
  gate: MemoryGate | null;
  /** Conversations whose next turn waits for memory, with their bot; shown as such to their people. */
  private held = new Map<string, string>();
  private recheck: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private ctx: Ctx,
    private services: Services,
    private engineFor: (bot: Bot) => Engine,
  ) {
    this.gate = ctx.config.memoryGate
      ? new MemoryGate({ turnBytes: ctx.config.turnMemoryMb * 1024 * 1024 })
      : null;
    // A card no turn waits on (a WhatsApp draft) is asked and answered with no turn event: its
    // conversation kept showing "waiting for your approval" after the person answered it, until a
    // run happened to start there.
    ctx.bus.on('refresh', (e) => {
      if (e.scope === 'approvals' && !this.stopped)
        void this.restateCards().catch((err: unknown) => console.warn('turn state', err));
    });
  }

  onRehearsalFinished(hook: TurnFinishedHook) {
    this.rehearsalHooks.push(hook);
  }

  onFinished(hook: TurnFinishedHook) {
    this.hooks.push(hook);
  }

  /**
   * Called when a turn finds the Claude sign-in expired, even if a backup model then carries the
   * turn: the finished outcome would only show the backup's result.
   */
  onSignedOut(hook: (botId: string) => void) {
    this.signedOutHooks.push(hook);
  }

  /** Mark turns that were running when the server stopped. */
  async recover() {
    const t = await this.services.settings.translator();
    const stale = await this.ctx.db
      .update(schema.turns)
      .set({ status: 'interrupted', finishedAt: new Date(), error: t('turn.serverRestarted') })
      .where(eq(schema.turns.status, 'running'))
      .returning();
    await this.endLeft(stale, t, true);
    await this.services.approvals.expireAllPending();
    await this.resumeLeft();
    await this.resumeRetries();
    this.schedule();
  }

  /** Waiting retries of messages the usage limit stopped, by the error message that announced them. */
  private retries = new Map<string, ReturnType<typeof setTimeout>>();
  /** Turns that are themselves such a retry; they are not retried again. */
  private retried = new Set<string>();
  /**
   * Claude accounts resting after a limit, a lost sign-in or an empty balance, until when (ms): a
   * bot with backup accounts starts its next turns on one that is not resting.
   */
  private accountRests = new Map<string, number>();

  /**
   * The person's message stopped by the usage limit runs again by itself once the limit resets, so
   * it is not lost; deleting the error line calls the retry off.
   */
  private scheduleRetry(messageId: string, turn: TurnRow, at: Date) {
    clearTimeout(this.retries.get(messageId));
    // setTimeout holds at most about 24 days; a later reset is picked up at the next start.
    const wait = Math.min(Math.max(0, at.getTime() - Date.now()), 2 ** 31 - 1);
    const timer = setTimeout(() => {
      this.retries.delete(messageId);
      void this.retryNow(messageId, turn).catch((err) => console.warn('limit retry', err));
    }, wait);
    timer.unref?.();
    this.retries.set(messageId, timer);
  }

  private async retryNow(messageId: string, turn: TurnRow) {
    if (this.stopped) return;
    const note = await this.services.threads.message(messageId).catch(() => null);
    if (!note || !note.props.retryAt) return;
    const { retryAt: _done, ...props } = note.props;
    await this.services.threads.updateMessage(messageId, { props: { ...props, retried: true } });
    const again = await this.enqueue({
      threadId: turn.threadId,
      botId: turn.botId,
      source: 'user',
      prompt: turn.prompt,
      userId: turn.userId,
    });
    this.retried.add(again.id);
  }

  /**
   * The person's "Stop" on a turn cut at the bot's limit for one turn: the card keeps its words but
   * stops offering to go on. False when the message is not such a card, or was answered already.
   */
  async dismissSpendStop(messageId: string): Promise<boolean> {
    const note = await this.services.threads.message(messageId);
    if (note.role !== 'error' || note.props.spendLimit !== true) return false;
    if (note.props.dismissed || note.props.retried) return false;
    await this.services.threads.updateMessage(note.id, { props: { ...note.props, dismissed: true } });
    return true;
  }

  /**
   * Runs the person's request again, from the note its failed or stopped turn left; a routine's
   * stopped turn goes on in its run, which opens again. Only for the conversation's latest turn,
   * with nothing running or waiting there: a request run again after later ones would answer out of
   * order. Null when that is not the case.
   */
  async retry(messageId: string): Promise<TurnRow | null> {
    const note = await this.services.threads.message(messageId);
    const ended = note.role === 'error' || (note.role === 'system' && note.props.kind === 'interrupted');
    if (!ended || !note.turnId || note.props.retried) return null;
    const [turn] = await this.ctx.db.select().from(schema.turns).where(eq(schema.turns.id, note.turnId));
    if (!turn || !retriable(turn) || this.isRunning(turn.threadId)) return null;
    // A routine's failed turn is the run's failure, tried again from the routine; only a stop goes on.
    if (turn.source === 'routine' && note.role !== 'system') return null;
    const [later] = await this.ctx.db
      .select({ id: schema.turns.id })
      .from(schema.turns)
      .where(
        and(
          eq(schema.turns.threadId, turn.threadId),
          // Compared in the database: the row's Date keeps only milliseconds of its microsecond
          // time, so the turn itself would count as a later one.
          gt(
            schema.turns.createdAt,
            sql`(select ${schema.turns.createdAt} from ${schema.turns} where ${schema.turns.id} = ${turn.id})`,
          ),
        ),
      )
      .limit(1);
    if (later) return null;
    if (turn.source === 'routine') {
      if (!(await this.services.routines.reopenCut(turn.routineRunId!))) return null;
      return this.continueRun(note.id, turn);
    }
    // A retry set for when the usage limit lifts is this one now.
    const timer = this.retries.get(note.id);
    if (timer) clearTimeout(timer);
    this.retries.delete(note.id);
    const { retryAt: _, ...props } = note.props;
    await this.services.threads.updateMessage(note.id, { props: { ...props, retried: true } });
    // A stopped turn may have done part of the work: the session still holds it, and the bot is
    // told to look at it first instead of doing it all again.
    const t = await this.services.settings.translator();
    const cut = note.role === 'system' && !resumedBefore(turn.prompt);
    return this.enqueue({
      threadId: turn.threadId,
      botId: turn.botId,
      source: 'user',
      prompt: cut ? t('prompt.resumeCut', { text: turn.prompt }) : turn.prompt,
      userId: turn.userId,
    });
  }

  /**
   * Whether a turn the server's stop cut short goes on by itself once it is back: a person's
   * request or a routine's run, in a conversation whose engine session holds what the turn did
   * so far, so the bot can look at it instead of doing it again. Not another bot's request (its
   * sender is told to ask again), not a chat app's (the person there is told to write again), not
   * a rehearsal, and not a turn that was itself such a run again: a turn that stops the server each
   * time would otherwise run for good.
   */
  private async resumable(turn: TurnRow): Promise<boolean> {
    if (turn.source !== 'user' && turn.source !== 'routine') return false;
    // A guest's request is not taken up again without them.
    if (turn.jobId || turn.rehearsalId || turn.guest || resumedBefore(turn.prompt)) return false;
    const thread = await this.services.threads.row(turn.threadId).catch(() => null);
    if (!thread || !RESUMED_KINDS.has(thread.kind)) return false;
    const session =
      thread.kind === 'room'
        ? (await this.services.rooms.session(thread.id, turn.botId)).id
        : thread.engineSessionId;
    if (!session) return false;
    const [held] = await this.ctx.db
      .select({ threadId: schema.channelRequests.threadId })
      .from(schema.channelRequests)
      .where(eq(schema.channelRequests.threadId, turn.threadId))
      .limit(1);
    if (held) return false;
    if (turn.routineRunId) {
      const [run] = await this.ctx.db
        .select({ status: schema.routineRuns.status })
        .from(schema.routineRuns)
        .where(eq(schema.routineRuns.id, turn.routineRunId));
      if (run?.status !== 'running' && run?.status !== 'waiting') return false;
    }
    return true;
  }

  /**
   * After a restart: the turns the stop cut short and marked to go on (see `resumable`) run again
   * in their session, told to look first at what was done. Each goes on once; one that cannot is
   * left as a stopped turn, its note saying so, and its routine's run is ended by the routines' own
   * recovery.
   */
  private async resumeLeft() {
    const notes = await this.ctx.db
      .select()
      .from(schema.messages)
      .where(and(eq(schema.messages.role, 'system'), sql`${schema.messages.props} ? 'resume'`))
      .orderBy(asc(schema.messages.createdAt));
    const t = await this.services.settings.translator();
    // A stop that came while the turn was being closed can leave it two notes; it goes on once.
    const taken = new Set<string>();
    for (const n of notes) {
      const { resume: _, ...props } = n.props as Record<string, unknown>;
      await this.services.threads.updateMessage(n.id, { props });
      let resumed = false;
      if (n.turnId && !taken.has(n.turnId)) {
        taken.add(n.turnId);
        try {
          resumed = await this.resumeTurn(n.id, n.turnId);
        } catch (err) {
          console.warn(`Resuming turn ${n.turnId} after the restart failed: ${String(err)}`);
        }
      }
      if (!resumed) await this.services.threads.updateMessage(n.id, { text: t('turn.interruptedByRestart') });
    }
  }

  /** Whether the turn went on again. */
  private async resumeTurn(noteId: string, turnId: string): Promise<boolean> {
    const [turn] = await this.ctx.db.select().from(schema.turns).where(eq(schema.turns.id, turnId));
    if (!turn) return false;
    const bot = await this.services.bots.get(turn.botId).catch(() => null);
    if (!bot || bot.archivedAt) return false;
    // A person's request goes as the note's own retry would: only while nothing came after it.
    if (turn.source === 'user') return !!(await this.retry(noteId));
    if (!turn.routineRunId) return false;
    const [run] = await this.ctx.db
      .select({ status: schema.routineRuns.status })
      .from(schema.routineRuns)
      .where(eq(schema.routineRuns.id, turn.routineRunId));
    if (run?.status !== 'running' && run?.status !== 'waiting') return false;
    // The run already has a turn going on with it.
    const [going] = await this.ctx.db
      .select({ id: schema.turns.id })
      .from(schema.turns)
      .where(
        and(
          eq(schema.turns.routineRunId, turn.routineRunId),
          inArray(schema.turns.status, ['queued', 'running']),
        ),
      )
      .limit(1);
    if (going) return false;
    await this.continueRun(noteId, turn);
    return true;
  }

  /**
   * A routine's stopped turn goes on in its open run and session, told to look first at what was
   * done; its step, if the run has steps, is this turn's now.
   */
  private async continueRun(noteId: string, turn: TurnRow): Promise<TurnRow> {
    const note = await this.services.threads.message(noteId);
    await this.services.threads.updateMessage(noteId, { props: { ...note.props, retried: true } });
    const t = await this.services.settings.translator();
    const again = await this.enqueue({
      threadId: turn.threadId,
      botId: turn.botId,
      source: turn.source,
      prompt: resumedBefore(turn.prompt) ? turn.prompt : t('prompt.resumeCut', { text: turn.prompt }),
      routineRunId: turn.routineRunId,
      outside: turn.outside,
      modeCap: turn.modeCap,
      userId: turn.userId,
    });
    await this.ctx.db
      .update(schema.routineStepRuns)
      .set({ turnId: again.id })
      .where(eq(schema.routineStepRuns.turnId, turn.id));
    return again;
  }

  /** After a restart: the retries still waiting are set again. */
  private async resumeRetries() {
    const notes = await this.ctx.db
      .select()
      .from(schema.messages)
      .where(and(eq(schema.messages.role, 'error'), sql`${schema.messages.props} ? 'retryAt'`));
    for (const n of notes) {
      const at = new Date(String((n.props as { retryAt?: unknown }).retryAt));
      if (!n.turnId || Number.isNaN(at.getTime())) continue;
      const [turn] = await this.ctx.db
        .select()
        .from(schema.turns)
        .where(eq(schema.turns.id, n.turnId))
        .limit(1);
      if (turn) this.scheduleRetry(n.id, turn, at);
    }
  }

  async enqueue(t: {
    threadId: string;
    botId: string;
    source: TurnSource;
    prompt: string;
    jobId?: string | null;
    routineRunId?: string | null;
    /** The rehearsal this turn is; see the `rehearsalId` column. */
    rehearsalId?: string | null;
    /** Outside text the turn that starts this one had read; this one starts with it read. */
    outside?: OutsideTrigger | null;
    /** The freest level the turn may act at, when a stricter bot starts it. */
    modeCap?: Bot['permissionMode'] | null;
    /** The person the turn works for; left out, it is worked out from what started it. */
    userId?: string | null;
    /** Asked by someone with no account here; see the `guest` column. */
    guest?: boolean;
    /**
     * The person's message the turn answers. It is tied to the turn before the turn can start, so
     * a turn that starts at once, or is joined to one already waiting (`gather`), takes it along.
     */
    messageId?: string;
    /**
     * The Chrome side panel the person wrote from, while it shares their Chrome: the turn may read
     * that Chrome. Noted before the turn can start, so its first step already has the tools.
     */
    chromePanel?: string;
  }): Promise<TurnRow> {
    const userId =
      t.userId !== undefined ? t.userId : await this.actingPerson(t.jobId ?? null, t.threadId, t.botId);
    const [row] = await this.ctx.db
      .insert(schema.turns)
      .values({
        id: newId(),
        threadId: t.threadId,
        botId: t.botId,
        source: t.source,
        status: 'queued',
        prompt: t.prompt,
        jobId: t.jobId ?? null,
        routineRunId: t.routineRunId ?? null,
        rehearsalId: t.rehearsalId ?? null,
        outside: t.outside ?? null,
        modeCap: t.modeCap ?? null,
        userId,
        guest: t.guest ?? false,
      })
      .returning();
    if (t.messageId) await this.services.threads.updateMessage(t.messageId, { turnId: row!.id });
    if (t.chromePanel) this.ctx.chromes?.noteTurn(row!.id, t.chromePanel);
    this.emitState(t.threadId, t.botId);
    this.schedule();
    return row!;
  }

  /**
   * Whom a turn nobody named works for: a bot asked by another bot works for whoever the asking
   * turn worked for, so a request passes on along a chain of bots; otherwise the person whose
   * conversation it is, and for the bot's own work (a routine, a ticket) the bot's owner.
   */
  private async actingPerson(jobId: string | null, threadId: string, botId: string): Promise<string> {
    if (jobId) {
      const [row] = await this.ctx.db
        .select({ userId: schema.turns.userId })
        .from(schema.jobs)
        .innerJoin(schema.turns, eq(schema.turns.id, schema.jobs.fromTurnId))
        .where(eq(schema.jobs.id, jobId))
        .limit(1);
      if (row?.userId) return row.userId;
    }
    const [thread] = await this.ctx.db
      .select({ userId: schema.threads.userId })
      .from(schema.threads)
      .where(eq(schema.threads.id, threadId))
      .limit(1);
    return thread?.userId ?? (await this.services.access.botOwner(botId));
  }

  /**
   * Stops the work a bot-to-bot request started: its running turn, and its turns not yet started.
   * With `threadId`, only those in that conversation, such as the target's, and not the sender's
   * turn that reads the answer.
   */
  async stopJob(jobId: string, threadId?: string): Promise<boolean> {
    const t = await this.services.settings.translator();
    let found = false;
    for (const r of this.running.values()) {
      if (r.turn.jobId === jobId && (!threadId || r.turn.threadId === threadId)) {
        this.stoppedByPerson.add(r.turn.id);
        r.controller.abort();
        found = true;
      }
    }
    const dropped = await this.ctx.db
      .update(schema.turns)
      .set({ status: 'interrupted', finishedAt: new Date(), error: t('turn.stoppedByUser') })
      .where(
        and(
          eq(schema.turns.jobId, jobId),
          eq(schema.turns.status, 'queued'),
          threadId ? eq(schema.turns.threadId, threadId) : undefined,
        ),
      )
      .returning();
    for (const turn of dropped) {
      this.emitState(turn.threadId, turn.botId);
      await this.runHooks(turn, interrupted(t('turn.stoppedByUser'), { byPerson: true }));
    }
    return found || dropped.length > 0;
  }

  /**
   * Messages the person sent while the bot was busy start one turn together, in their order, so
   * the bot answers them at once instead of one after another.
   */
  private async gather(turn: TurnRow): Promise<TurnRow> {
    const later = await this.ctx.db
      .select()
      .from(schema.turns)
      .where(
        and(
          eq(schema.turns.threadId, turn.threadId),
          // In a room other members wait in the same conversation; theirs stay theirs.
          eq(schema.turns.botId, turn.botId),
          eq(schema.turns.status, 'queued'),
          eq(schema.turns.source, 'user'),
        ),
      )
      .orderBy(asc(schema.turns.createdAt));
    if (!later.length) return turn;
    const prompt = [turn.prompt, ...later.map((t) => t.prompt)].join('\n\n');
    // One of them carrying someone else's words (a forward) makes the whole turn carry them.
    const outside = turn.outside ?? later.find((t) => t.outside)?.outside ?? null;
    // So does one asked by someone with no account here: the whole turn is theirs as much.
    const guest = turn.guest || later.some((t) => t.guest);
    const modeCap = guest ? cappedMode('ask', turn.modeCap) : turn.modeCap;
    const ids = later.map((t) => t.id);
    this.ctx.chromes?.carry(ids, turn.id);
    await this.ctx.db
      .update(schema.messages)
      .set({ turnId: turn.id })
      .where(and(eq(schema.messages.threadId, turn.threadId), inArray(schema.messages.turnId, ids)));
    await this.ctx.db.delete(schema.turns).where(inArray(schema.turns.id, ids));
    const [merged] = await this.ctx.db
      .update(schema.turns)
      .set({ prompt, outside, guest, modeCap })
      .where(eq(schema.turns.id, turn.id))
      .returning();
    return merged ?? { ...turn, prompt, outside, guest, modeCap };
  }

  /** Gives a turn that has not started a new prompt; false once it has. */
  async editQueued(turnId: string, prompt: string): Promise<boolean> {
    this.unsteer(turnId);
    const rows = await this.ctx.db
      .update(schema.turns)
      .set({ prompt })
      .where(and(eq(schema.turns.id, turnId), eq(schema.turns.status, 'queued')))
      .returning({ id: schema.turns.id });
    return rows.length > 0;
  }

  /** Drops a turn that has not started; false once it has. */
  async cancelQueued(turnId: string): Promise<boolean> {
    this.unsteer(turnId);
    const t = await this.services.settings.translator();
    const [row] = await this.ctx.db
      .update(schema.turns)
      .set({ status: 'interrupted', finishedAt: new Date(), error: t('turn.stoppedByUser') })
      .where(and(eq(schema.turns.id, turnId), eq(schema.turns.status, 'queued')))
      .returning();
    if (!row) return false;
    this.emitState(row.threadId, row.botId);
    return true;
  }

  /** Drops a thread's turns that have not started, leaving the running one be. */
  async dropQueued(threadId: string): Promise<number> {
    const t = await this.services.settings.translator();
    // A turn that hands over another bot's answer stays: that answer is not sent again.
    const dropped = await this.ctx.db
      .update(schema.turns)
      .set({ status: 'interrupted', finishedAt: new Date(), error: t('turn.stoppedByUser') })
      .where(
        and(
          eq(schema.turns.threadId, threadId),
          eq(schema.turns.status, 'queued'),
          isNull(schema.turns.jobId),
        ),
      )
      .returning();
    for (const r of this.running.values()) {
      r.steers = r.steers.filter((st) => !dropped.some((d) => d.id === st.turnId));
    }
    if (dropped[0]) this.emitState(threadId, dropped[0].botId);
    for (const turn of dropped)
      await this.runHooks(turn, interrupted(t('turn.stoppedByUser'), { byPerson: true }));
    return dropped.length;
  }

  /**
   * Turns the person told to stop and that are still ending, so what follows the end (a routine
   * run) can tell their stop from an interruption they did not ask for, such as a restart.
   */
  private stoppedByPerson = new Set<string>();

  /** Stop the running turn of a thread and drop its queued turns. */
  async interrupt(threadId: string): Promise<boolean> {
    const t = await this.services.settings.translator();
    const dropped = await this.ctx.db
      .update(schema.turns)
      .set({ status: 'interrupted', finishedAt: new Date(), error: t('turn.stoppedByUser') })
      .where(and(eq(schema.turns.threadId, threadId), eq(schema.turns.status, 'queued')))
      .returning();
    let found = dropped.length > 0;
    for (const r of this.running.values()) {
      if (r.turn.threadId === threadId) {
        this.stoppedByPerson.add(r.turn.id);
        r.controller.abort();
        found = true;
      }
    }
    this.folding.get(threadId)?.controller.abort();
    if (dropped[0]) this.emitState(threadId, dropped[0].botId);
    // A dropped turn never reaches `finish`; its routine run or job still has to end.
    for (const turn of dropped)
      await this.runHooks(turn, interrupted(t('turn.stoppedByUser'), { byPerson: true }));
    return found;
  }

  /** Stops one turn and waits until it has ended, its routine run or job included. */
  async stopTurn(turnId: string): Promise<void> {
    const entry = this.running.get(turnId);
    if (!entry) return;
    entry.controller.abort();
    await entry.done;
  }

  /**
   * Waits for the turns of a conversation that were told to stop to end, up to `ms`: a step under
   * way when the stop came (a request to another bot) is then on record for whoever stops what it
   * started.
   */
  async settle(threadId: string, ms = SETTLE_MS): Promise<void> {
    const ends = [...this.running.values()]
      .filter((r) => r.turn.threadId === threadId && r.controller.signal.aborted)
      .map((r) => r.done);
    if (!ends.length) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.allSettled(ends),
      new Promise((resolve) => {
        timer = setTimeout(resolve, ms);
        timer.unref?.();
      }),
    ]);
    clearTimeout(timer);
  }

  /**
   * Stops the running turns of bots that were just paused, saying so in their conversations. What
   * waits for them is left to `fill`: a person's message waits for the resume, the rest ends.
   */
  async stopBots(botIds: Iterable<string>, why: 'paused' | 'archived' = 'paused'): Promise<void> {
    const ids = new Set(botIds);
    const reason = why === 'archived' ? ARCHIVED : PAUSED;
    const ends: Promise<void>[] = [];
    for (const r of this.running.values()) {
      if (!ids.has(r.turn.botId)) continue;
      r.controller.abort(reason);
      ends.push(r.done);
    }
    for (const f of this.folding.values()) {
      if (!f.botId || !ids.has(f.botId)) continue;
      f.controller.abort(reason);
      ends.push(f.done);
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.allSettled(ends),
      new Promise((resolve) => {
        timer = setTimeout(resolve, SETTLE_MS);
        timer.unref?.();
      }),
    ]);
    clearTimeout(timer);
    this.schedule();
  }

  /** Turns marked running that nothing runs: said in their conversations, and their hooks run. */
  /** `restarted`: the server stopped under them, rather than the turns being found stuck while it ran. */
  private async endLeft(rows: TurnRow[], t: T, restarted: boolean) {
    for (const turn of rows) {
      const resume = restarted && (await this.resumable(turn));
      await this.services.threads.addMessage({
        threadId: turn.threadId,
        role: 'system',
        author: 'system',
        text: t(resume ? 'turn.resumeAfterRestart' : 'turn.interruptedByRestart'),
        // A person's request or a routine's run is marked as a stop, so it can go on from the note;
        // other work (a ticket, another bot's request) is not run again that way. `resume` marks
        // the turn to go on by itself, see `resumeLeft`.
        props: {
          ...(retriable(turn) && { kind: 'interrupted' }),
          ...(resume && { resume: true }),
        },
        turnId: turn.id,
      });
      this.emitState(turn.threadId, turn.botId);
      await this.runHooks(turn, interrupted(t('turn.serverRestarted'), { restarted, resume }));
    }
  }

  /** The turns this server is running now. */
  liveTurnIds(): Set<string> {
    return new Set(this.running.keys());
  }

  /**
   * Ends turns the database says are running but this server does not run (a crash that the
   * start did not see, a failure that skipped the finish), as a restart would. A turn running
   * here is never touched, even if it is among `ids`.
   */
  async endStuck(ids: string[]): Promise<number> {
    const left = ids.filter((id) => !this.running.has(id));
    if (!left.length) return 0;
    const t = await this.services.settings.translator();
    const stale = await this.ctx.db
      .update(schema.turns)
      .set({ status: 'interrupted', finishedAt: new Date(), error: t('turn.serverRestarted') })
      .where(and(inArray(schema.turns.id, left), eq(schema.turns.status, 'running')))
      .returning();
    await this.endLeft(stale, t, false);
    return stale.length;
  }

  isRunning(threadId: string) {
    return [...this.running.values()].some((r) => r.turn.threadId === threadId);
  }

  /** Whether a turn of the bot is under way, in any of its conversations. */
  botWorking(botId: string) {
    return [...this.running.values()].some((r) => r.turn.botId === botId);
  }

  /**
   * Folds the conversation's engine session into a summary now, while nobody waits on it, so the
   * next message does not first wait for the fold the engine would make at the limit. A message
   * that comes meanwhile waits for the fold and then runs on the folded session. Nothing is done
   * for a conversation with work running or waiting, a paused or archived bot, a bot past its
   * spending limit, or an engine that cannot fold. A fold the engine does not finish in a few
   * minutes is stopped.
   */
  async foldIdle(threadId: string): Promise<FoldResult> {
    if (this.stopped || this.folding.has(threadId) || this.isRunning(threadId)) return 'skipped';
    const controller = new AbortController();
    let release!: () => void;
    const hold = { botId: null as string | null, controller, done: new Promise<void>((r) => (release = r)) };
    // Held before anything is read: a turn queued from now on waits for the fold.
    this.folding.set(threadId, hold);
    const timer = setTimeout(() => controller.abort(), FOLD_MS);
    timer.unref?.();
    try {
      return await this.fold(threadId, hold);
    } catch (err) {
      console.warn(`Folding conversation ${threadId} failed: ${(err as Error).message}`);
      return 'failed';
    } finally {
      clearTimeout(timer);
      this.folding.delete(threadId);
      release();
      if (hold.botId) this.emitState(threadId, hold.botId);
      this.schedule();
    }
  }

  private async fold(
    threadId: string,
    hold: { botId: string | null; controller: AbortController },
  ): Promise<FoldResult> {
    const { threads, bots, settings } = this.services;
    const thread = await threads.row(threadId).catch(() => null);
    if (!thread?.engineSessionId || !(FOLDED_KINDS as readonly string[]).includes(thread.kind))
      return 'skipped';
    const bot = await bots.get(thread.botId).catch(() => null);
    if (!bot || bot.archivedAt) return 'skipped';
    if (await bots.isPaused(bot)) return 'skipped';
    if (await this.services.usage.reached(bot)) return 'skipped';
    const engine = this.engineFor(bot);
    if (!engine.compact) return 'skipped';
    // Work queued or started before the hold goes first; the fold waits for another quiet spell.
    const [waiting] = await this.ctx.db
      .select({ id: schema.turns.id })
      .from(schema.turns)
      .where(and(eq(schema.turns.threadId, threadId), inArray(schema.turns.status, ['queued', 'running'])))
      .limit(1);
    if (waiting || this.isRunning(threadId) || hold.controller.signal.aborted) return 'skipped';
    // Shown as at work, with its stop, while it holds the conversation.
    hold.botId = bot.id;
    this.emitState(threadId, bot.id);

    const all = await settings.all();
    const model =
      bot.model || (bot.engine === 'claude' ? all.defaultModel : '') || this.ctx.config.claudeModel;
    const paths = workspacePaths(this.ctx.config.dataDir, bot.id, thread.id, bot.groupId);
    const sandbox = sandboxFor(paths, {
      projectDir: bot.projectDir,
      internet: bot.internet,
      readOnly: bot.permissionMode === 'readonly',
    });
    const locale = (await settings.all(thread.userId ?? undefined)).language ?? (await settings.locale());
    const startedAt = new Date();
    const outcome = await engine.compact({
      threadId,
      botId: bot.id,
      model,
      sessionId: thread.engineSessionId,
      sessionCostUsd: thread.engineSessionCostUsd,
      compactWindow: all.claudeCompactWindow,
      ...advisorFor(bot.engine, model, all),
      sandbox,
      locale,
      signal: hold.controller.signal,
    });
    if (outcome.sessionCostUsd != null) await threads.setSessionCost(thread.id, outcome.sessionCostUsd);
    if (outcome.ok) {
      if (outcome.sessionId !== thread.engineSessionId)
        await threads.setSession(thread.id, outcome.sessionId);
      await threads.setSessionTokens(thread.id, outcome.contextTokens);
    }
    // Kept as a finished turn of its own, so the fold counts toward the bot's spending.
    const t = translator(locale);
    const turnId = newId();
    await this.ctx.db.insert(schema.turns).values({
      id: turnId,
      threadId: thread.id,
      botId: bot.id,
      source: 'upkeep',
      status: outcome.ok ? 'done' : hold.controller.signal.aborted ? 'interrupted' : 'error',
      prompt: '/compact',
      error: outcome.ok ? null : outcome.message,
      costUsd: outcome.costUsd,
      engine: bot.engine,
      model,
      createdAt: startedAt,
      startedAt,
      finishedAt: new Date(),
    });
    if (!outcome.ok) {
      console.warn(`Folding conversation ${threadId} failed: ${outcome.message}`);
      return 'failed';
    }
    await threads.addMessage({
      threadId: thread.id,
      role: 'system',
      author: 'system',
      text: t('turn.compactedIdle'),
      props: { kind: 'compacted' },
      turnId,
      quiet: true,
    });
    return 'folded';
  }

  /**
   * Folds the quiet conversations whose session is near the fold window, a few at a time and one
   * after another; on when the setting is.
   */
  async sweepIdle(now = new Date()): Promise<number> {
    if (this.stopped || this.sweeping) return 0;
    const all = await this.services.settings.all();
    if (!all.idleCompact || all.claudeCompactWindow <= 0) return 0;
    this.sweeping = true;
    try {
      const full = Math.floor(all.claudeCompactWindow * IDLE_FULL);
      const quietSince = new Date(now.getTime() - IDLE_AFTER_MS);
      const rows = await this.ctx.db
        .select({ id: schema.threads.id })
        .from(schema.threads)
        .where(
          and(
            inArray(schema.threads.kind, [...FOLDED_KINDS]),
            sql`${schema.threads.engineSessionId} is not null`,
            sql`${schema.threads.engineSessionTokens} >= ${full}`,
            // Quiet: no turn waiting, running, or finished since.
            sql`not exists (select 1 from ${schema.turns} where ${schema.turns.threadId} = ${schema.threads.id}
              and (${schema.turns.status} in ('queued', 'running') or ${schema.turns.finishedAt} > ${quietSince.toISOString()}::timestamptz))`,
            // Folded once since the last turn, whether it worked: a fold that fails is not paid for
            // again on every sweep, only after the conversation has moved on.
            sql`coalesce((select ${schema.turns.source} from ${schema.turns}
              where ${schema.turns.threadId} = ${schema.threads.id}
              order by ${schema.turns.createdAt} desc limit 1), '') <> 'upkeep'`,
          ),
        )
        .orderBy(desc(schema.threads.engineSessionTokens))
        .limit(SWEEP_LOOK);
      let folded = 0;
      let tried = 0;
      // Those that cannot be folded now (a paused bot, say) do not take the turn of the others.
      for (const r of rows) {
        if (this.stopped || tried >= SWEEP_MAX) break;
        const result = await this.foldIdle(r.id);
        if (result !== 'skipped') tried++;
        if (result === 'folded') folded++;
      }
      return folded;
    } finally {
      this.sweeping = false;
    }
  }

  /** Looks for quiet conversations to fold every few minutes until shutdown. */
  startUpkeep() {
    if (this.upkeep || this.stopped) return;
    this.upkeep = setInterval(() => {
      void this.sweepIdle().catch((err: unknown) => console.warn(`Idle fold: ${String(err)}`));
    }, SWEEP_MS);
    this.upkeep.unref?.();
  }

  private emits = new Set<Promise<void>>();

  async shutdown() {
    this.stopped = true;
    if (this.upkeep) clearInterval(this.upkeep);
    this.upkeep = null;
    if (this.recheck) clearTimeout(this.recheck);
    this.recheck = null;
    for (const timer of this.retries.values()) clearTimeout(timer);
    this.retries.clear();
    for (const f of this.folding.values()) f.controller.abort();
    // A fill already under way may still start a turn; let it, so the abort below reaches it.
    await this.scheduling;
    for (const r of this.running.values()) r.controller.abort(SHUTDOWN);
    await Promise.allSettled([
      ...[...this.running.values()].map((r) => r.done),
      ...[...this.folding.values()].map((f) => f.done),
    ]);
    await Promise.allSettled([...this.emits]);
  }

  /** How many turns are running now. */
  runningCount() {
    return this.running.size;
  }

  /** Turns that run at once now: the person's number, within the cap, or the server's own. */
  async maxTurns() {
    const chosen = await this.services.settings.get('maxTurns');
    return chosen
      ? Math.min(chosen, maxTurnsCap(this.ctx.config.memoryGate))
      : this.ctx.config.maxConcurrentTurns;
  }

  /** Conversations whose next turn waits for memory now, with their bot. */
  heldForMemory(): ReadonlyMap<string, string> {
    return this.held;
  }

  /**
   * Marks the conversations whose next turn the memory held back this time, tells the ones that
   * changed, and looks again shortly while any wait: nothing else may wake the queue, since a
   * held turn's own start is what would have.
   */
  private holdForMemory(now: Map<string, string>) {
    for (const [threadId, botId] of this.held)
      if (!now.has(threadId)) {
        this.held.delete(threadId);
        this.emitState(threadId, botId);
      }
    for (const [threadId, botId] of now)
      if (!this.held.has(threadId)) {
        this.held.set(threadId, botId);
        this.emitState(threadId, botId);
      }
    // A browser no bot has used for a while holds memory a waiting turn could start with. The bots
    // running a turn and those whose turn waits keep theirs: they will work in it.
    if (now.size) {
      const working = new Set([...[...this.running.values()].map((r) => r.turn.botId), ...now.values()]);
      void this.ctx.browser
        .closeUnused(working)
        .then((closed) => {
          if (closed && !this.stopped) this.schedule();
        })
        .catch((err: unknown) => console.warn('browser close', err));
    }
    if (!this.held.size || this.recheck || this.stopped) return;
    this.recheck = setTimeout(() => {
      this.recheck = null;
      this.schedule();
    }, ROOM_RECHECK_MS);
    this.recheck.unref?.();
  }

  /** Wait until nothing is running or queued (tests). */
  async idle(timeoutMs = 20_000) {
    const start = Date.now();
    for (;;) {
      await this.scheduling;
      const queued = await this.ctx.db
        .select({ id: schema.turns.id })
        .from(schema.turns)
        .where(inArray(schema.turns.status, ['queued', 'running']))
        .limit(1);
      if (!queued.length && this.running.size === 0 && this.folding.size === 0) return;
      if (Date.now() - start > timeoutMs) throw new Error('Turns did not finish in time');
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  schedule() {
    this.scheduling = this.scheduling.then(() => this.fill()).catch((err) => console.error('scheduler', err));
  }

  private async fill() {
    if (this.stopped) return;
    const max = await this.maxTurns();
    const free = max - this.running.size;
    // A full queue says nothing of the memory: what waited for it waits for a slot now.
    if (free <= 0) return this.holdForMemory(new Map());
    const queued = await this.ctx.db
      .select()
      .from(schema.turns)
      .where(eq(schema.turns.status, 'queued'))
      .orderBy(asc(schema.turns.createdAt))
      .limit(200);
    queued.sort(
      (a, b) => PRIORITY[a.source] - PRIORITY[b.source] || a.createdAt.getTime() - b.createdAt.getTime(),
    );
    const busy = new Set([...[...this.running.values()].map((r) => r.turn.threadId), ...this.folding.keys()]);
    const held = await this.holdPaused(queued);
    const waiting = new Map<string, string>();
    let slots = free;
    for (const t of queued) {
      if (slots <= 0 || this.stopped) break;
      if (held.has(t.id) || busy.has(t.threadId)) continue;
      busy.add(t.threadId);
      // The turns behind it wait too, in order, for as many slots as are free. A conversation
      // being folded runs an engine as well, so it counts among the runs under way.
      const seat = waiting.size ? null : (this.gate?.admit(this.running.size + this.folding.size) ?? null);
      if (waiting.size || (this.gate && !seat)) {
        waiting.set(t.threadId, t.botId);
        slots--;
        continue;
      }
      // A turn that does not start after all gives its room back at once.
      let launched = false;
      try {
        const [started] = await this.ctx.db
          .update(schema.turns)
          .set({ status: 'running', startedAt: new Date() })
          .where(and(eq(schema.turns.id, t.id), eq(schema.turns.status, 'queued')))
          .returning();
        if (!started) continue;
        slots--;
        const turn = started.source === 'user' ? await this.gather(started) : started;
        await this.services.threads.startedOn(turn.id, turn.threadId);
        this.launch(turn, seat);
        launched = true;
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
      } finally {
        if (!launched) seat?.release();
      }
    }
    this.holdForMemory(waiting);
  }

  /**
   * The queued turns of paused bots, which do not start now. A person's own message in one of the
   * bot's conversations waits for the resume; any other work (a routine, another bot's request, a
   * room's round) ends at once, so nothing that waits on it hangs.
   */
  private async holdPaused(queued: TurnRow[]): Promise<Set<string>> {
    if (!queued.length) return new Set();
    const paused = await this.services.bots.pausedIds();
    const theirs = queued.filter((q) => paused.has(q.botId));
    if (!theirs.length) return new Set();
    const rooms = new Set(
      (
        await this.ctx.db
          .select({ id: schema.threads.id })
          .from(schema.threads)
          .where(
            and(
              inArray(schema.threads.id, [...new Set(theirs.map((q) => q.threadId))]),
              eq(schema.threads.kind, 'room'),
            ),
          )
      ).map((r) => r.id),
    );
    const ending = theirs.filter((q) => !attended(q.source) || rooms.has(q.threadId));
    if (ending.length) {
      const t = await this.services.settings.translator();
      const ended = await this.ctx.db
        .update(schema.turns)
        .set({ status: 'interrupted', finishedAt: new Date(), error: t('turn.botPaused') })
        .where(
          and(
            inArray(
              schema.turns.id,
              ending.map((q) => q.id),
            ),
            eq(schema.turns.status, 'queued'),
          ),
        )
        .returning();
      for (const turn of ended) {
        this.emitState(turn.threadId, turn.botId);
        await this.runHooks(turn, interrupted(t('turn.botPaused')));
      }
    }
    return new Set(theirs.map((q) => q.id));
  }

  /** Runs a started turn; its seat in the memory gate, if any, is given back when it ends. */
  private launch(turn: TurnRow, seat: Seat | null = null) {
    const controller = new AbortController();
    const entry: Running = {
      turn,
      controller,
      done: Promise.resolve(),
      steers: [],
      handing: [],
      after: [],
      ended: false,
    };
    this.running.set(turn.id, entry);
    this.emitState(turn.threadId, turn.botId);
    entry.done = this.execute(turn, controller)
      .catch(async (err) => {
        console.error('turn failed', err);
        await this.finish(turn, {
          ok: false,
          kind: 'engine',
          message: (err as Error).message,
          text: '',
          sessionId: null,
        }).catch(() => {});
      })
      .then(async () => {
        await Promise.allSettled(entry.handing);
        // Before the next turn here starts, so it reads them (see `withPosts`).
        entry.ended = true;
        for (let fn = entry.after.shift(); fn; fn = entry.after.shift()) {
          await fn().catch((err: unknown) => console.warn('after turn', err));
        }
      })
      .finally(() => {
        this.running.delete(turn.id);
        seat?.release();
        // What was not handed over stays waiting and gets its own turn.
        for (const s of entry.steers) void this.services.threads.markSteering(s.messageId, false);
        this.emitState(turn.threadId, turn.botId);
        this.schedule();
      });
  }

  /**
   * Hands a message still waiting for its turn to the turn running in that conversation: the bot
   * reads it at its next step instead of after it finishes. False when nothing runs there.
   */
  async steer(
    threadId: string,
    turnId: string,
    messageId: string,
    /**
     * Handed over on its own as the person sends it: only to a turn the person's own message
     * started. A routine's run or another bot's request is not theirs to change unasked.
     */
    auto = false,
  ): Promise<boolean> {
    const entry = [...this.running.values()].find((r) => r.turn.threadId === threadId);
    // A turn told to stop, or already saying its last, reads nothing more: the message gets its own.
    if (!entry || entry.ended || entry.controller.signal.aborted) return false;
    if (auto && !attended(entry.turn.source)) return false;
    const [queued] = await this.ctx.db
      .select()
      .from(schema.turns)
      .where(and(eq(schema.turns.id, turnId), eq(schema.turns.status, 'queued')))
      .limit(1);
    if (!queued || !this.running.has(entry.turn.id)) return false;
    // In a room the turn running may be another member's.
    if (queued.botId !== entry.turn.botId) return false;
    // Words of someone with no account here do not join a turn that may do more than theirs.
    if (queued.guest && !entry.turn.guest) return false;
    // Nor do a person's words join a run that only looks and reports: what they ask would be refused
    // there, so it waits for its own turn, which is not held to reading.
    if (reportOnlyTurn(entry.turn) !== reportOnlyTurn(queued)) return false;
    if (!entry.steers.some((s) => s.turnId === turnId)) {
      entry.steers.push({ turnId, messageId, prompt: queued.prompt, outside: queued.outside });
    }
    await this.services.threads.markSteering(messageId, true);
    return true;
  }

  /**
   * Holds `write` until the turn running in the conversation has posted its reply; false when
   * none runs there, and the caller writes at once. A reply is posted only when its turn ends, so
   * a note written while the bot is still at work would land above an answer written without it.
   */
  afterTurn(threadId: string, write: () => Promise<void>): boolean {
    const entry = [...this.running.values()].find((r) => r.turn.threadId === threadId && !r.ended);
    if (!entry) return false;
    entry.after.push(write);
    return true;
  }

  /** A waiting message changed or taken back is no longer handed over. */
  private unsteer(turnId: string) {
    for (const r of this.running.values()) {
      const gone = r.steers.filter((s) => s.turnId === turnId);
      if (!gone.length) continue;
      r.steers = r.steers.filter((s) => s.turnId !== turnId);
      // Otherwise it would show as being handed over for good.
      for (const s of gone) void this.services.threads.markSteering(s.messageId, false);
    }
  }

  /** The handed-over messages, taken once; each becomes part of the running turn. */
  private takeSteers(entry: Running, t: T): string[] {
    const taken = entry.steers;
    entry.steers = [];
    for (const s of taken) {
      entry.handing.push(
        (async () => {
          await this.ctx.db
            .update(schema.turns)
            .set({ status: 'done', finishedAt: new Date() })
            .where(and(eq(schema.turns.id, s.turnId), eq(schema.turns.status, 'queued')));
          await this.services.threads.updateMessage(s.messageId, { turnId: entry.turn.id });
          await this.services.threads.markSteering(s.messageId, false);
          await this.services.threads.startedOn(entry.turn.id, entry.turn.threadId);
        })().catch((err) => console.warn('steer', err)),
      );
    }
    return taken.map((s) => t('prompt.steered', { text: s.prompt }));
  }

  private async execute(turn: TurnRow, controller: AbortController) {
    const { threads, bots, memory, approvals } = this.services;
    // A rehearsal works as the routine's real run would: with its model and, for a routine that
    // reports to a Slack channel, as a team conversation that uses only what the team shares.
    const [rehearsing] = turn.rehearsalId
      ? await this.ctx.db
          .select({
            model: schema.routines.model,
            compared: schema.routineRehearsals.model,
            slackChannel: schema.routines.slackChannel,
          })
          .from(schema.routineRehearsals)
          .innerJoin(schema.routines, eq(schema.routines.id, schema.routineRehearsals.routineId))
          .where(eq(schema.routineRehearsals.id, turn.rehearsalId))
      : [];
    const threadRow = await threads.row(turn.threadId);
    const thread = rehearsing?.slackChannel ? { ...threadRow, kind: 'team' as const } : threadRow;
    const botRow = await bots.get(turn.botId);
    // A turn held to reading (a report-only routine's, or a check-in) is built as for a bot that may
    // only read, not just checked at each step: its tools, its sandbox and what it may hand to
    // another bot follow that level too. A bot already at it, or a cap that is not that strict,
    // leaves the bot as it is.
    const bot: typeof botRow =
      reportOnlyTurn(turn) && botRow.permissionMode !== 'readonly'
        ? { ...botRow, permissionMode: 'readonly' }
        : botRow;
    // Spending is checked as a turn starts; one already running finishes.
    const stop = await this.services.usage.reached(bot);
    if (stop) throw new Error(spendText(stop, bot.name, await this.services.settings.translator()));
    const paths = workspacePaths(this.ctx.config.dataDir, bot.id, thread.id, bot.groupId);
    const sandbox = sandboxFor(paths, {
      projectDir: bot.projectDir,
      internet: bot.internet,
      readOnly: bot.permissionMode === 'readonly',
    });
    // Whom the turn works for: their profile and notes go in, and the bots it may ask are theirs.
    const person = turn.userId ?? thread.userId ?? bot.ownerUserId ?? OWNER_ID;
    // A team conversation (a Slack channel's) works for who asked, with their level and cards, but
    // uses only what the team shares: no one's profile, own notes, apps or sign-ins.
    // A WhatsApp chat a bot answers for the person (one given to it, or the front door) is someone
    // else's words, written by someone with no account here: like a team conversation it uses no
    // one's own data, and the front door has no tool but suggesting a bot for the chat.
    const contact = thread.kind === 'user' ? await this.services.whatsapp.contactOf(thread.id) : null;
    const door = contact?.role === 'door';
    // A room someone else was put in is shared like a team conversation: what one person keeps
    // for themselves never goes in front of the others there.
    const shared = thread.kind === 'room' && (await this.services.access.sharedRoom(thread.id));
    const own = thread.kind === 'team' || contact || shared ? null : person;
    // Only the person whose WhatsApp is linked gets its tools; nobody else's turn looks further.
    const whatsappOwner = await this.services.whatsapp.ownerId();
    // Nothing works for someone who may no longer sign in: not their routines, their chat apps,
    // nor a request a bot passed on for them.
    const [who] = await this.ctx.db
      .select({ disabledAt: schema.users.disabledAt })
      .from(schema.users)
      .where(eq(schema.users.id, person))
      .limit(1);
    if (!who || who.disabledAt) {
      throw new Error((await this.services.settings.translator())('turn.personDisabled'));
    }
    // Each person's own monthly limit, set by those who look after the server; the owner has none.
    const personStop = await this.services.usage.reachedByPerson(person);
    if (personStop) {
      throw new Error(spendText(personStop, bot.name, await this.services.settings.translator()));
    }
    const reached = new Set(
      await this.services.access.botIds(await this.services.access.viewerOf(person), 'chat'),
    );
    const allBots = await bots.list();
    // A team conversation hands no work to other bots: theirs would be done for the person.
    const peers = own ? allBots.filter((b) => bots.canMessage(bot, b) && reached.has(b.id)) : [];
    const settings = own ? await this.services.settings.all(own) : await this.services.settings.team();
    const timezone = settings.timezone;
    // The person's own language; the server's until they choose one.
    const locale = settings.language ?? (await this.services.settings.locale());
    const t = translator(locale);
    const skills = door ? [] : await this.services.skills.forBot(bot.id, own);
    const email = door ? null : await this.services.email.addressOf(bot.id);
    const apiSources = door ? [] : await this.services.apiSources.forBot(bot.id);
    // A team conversation that is a Slack thread: known from the conversation itself, so the prompt
    // and the tool list are the same on every turn of it.
    const slackThread = thread.kind === 'team' && (await this.services.slack.isTeamThread(thread.id));
    const teamsThread = thread.kind === 'team' && (await this.services.teams.isTeamThread(thread.id));
    // In a room every member keeps its own session, and its prompt is the room's new lines.
    const inRoom = thread.kind === 'room';
    // Only a turn the person's own message or emoji started has them there to answer a card. A
    // room member another bot named, or a new round of the room, is the bots' doing.
    const present = attended(turn.source);
    // The turn's routine run: what outside text started it, and the model the routine names.
    // A rehearsal runs only the routine's own instruction, so it has no step model; one comparing
    // models runs on the one it was given.
    const [routineRun] = rehearsing
      ? [
          {
            trigger: null,
            model: rehearsing.compared || rehearsing.model,
            stepModel: null,
            botId: turn.botId,
          },
        ]
      : turn.routineRunId
        ? await this.ctx.db
            .select({
              trigger: schema.routineRuns.trigger,
              model: schema.routines.model,
              stepModel: schema.routineRuns.stepModel,
              botId: schema.routines.botId,
            })
            .from(schema.routineRuns)
            .innerJoin(schema.routines, eq(schema.routines.id, schema.routineRuns.routineId))
            .where(eq(schema.routineRuns.id, turn.routineRunId))
        : [];
    // Outside text the turn reads (a mail, a webhook's body or post, a watched page, an app's new
    // answer, a report written from one): its run's, what the prompt hands over below, and what
    // the session it goes on in has read. The session keeps the mark, and the text reaches the bot
    // marked as data; the bot's level stays its own.
    // A turn another bot's run handed over (a request, an answer, a room member naming it) comes
    // with what that run had read; so does a person's message carrying someone else's words.
    let reads: OutsideTrigger | null = routineRun?.trigger ?? turn.outside ?? null;
    // Whether a mail was among it, whatever came first: the reply rule of `memory_write` asks.
    let mailRead = reads === 'email';
    const note = (x: OutsideTrigger | null | undefined) => {
      if (x === 'email') mailRead = true;
      if (x && !reads) reads = x;
    };
    if (turn.source === 'user') {
      const own = await this.ctx.db
        .select({ props: schema.messages.props })
        .from(schema.messages)
        .where(and(eq(schema.messages.turnId, turn.id), eq(schema.messages.role, 'user')));
      for (const m of own) note(outsideIn(m.props as Record<string, unknown>));
    }
    // Read at every step, so the outside text a tool brings in on the way counts from then on.
    const outside = () => (present ? null : reads);
    /**
     * Writes down that the turn read outside text: on the turn, so whatever it hands on carries
     * it; on the thread's session, so a later turn there carries it; on the routine run, so its
     * report does.
     */
    const persist = async () => {
      if (!reads) return;
      await this.ctx.db
        .update(schema.turns)
        .set({ outside: reads })
        .where(and(eq(schema.turns.id, turn.id), isNull(schema.turns.outside)));
      if (!inRoom) {
        await this.ctx.db
          .update(schema.threads)
          .set({ outsideSession: reads })
          .where(and(eq(schema.threads.id, thread.id), isNull(schema.threads.outsideSession)));
      }
      // The run's report is then written from outside text too, and is marked so where it goes.
      if (turn.routineRunId) {
        await this.ctx.db
          .update(schema.routineRuns)
          .set({ trigger: reads })
          .where(and(eq(schema.routineRuns.id, turn.routineRunId), isNull(schema.routineRuns.trigger)));
      }
    };
    /** A tool brought outside text into the run: from here on it is read. */
    const readOutside = async (x: OutsideTrigger) => {
      if (x === 'email') mailRead = true;
      if (reads) return;
      reads = x;
      await persist().catch((err) => console.warn('outside mark', err));
    };
    // The bot's tool selection narrows what it is given; the rest never reaches the model.
    const pickTool = door
      ? (name: string) => name === toolPermName({ name: 'whatsapp_suggest_route' })
      : toolPicker(bot.toolSelection);
    // Whether it can look earlier talk up, which the prompts point it to.
    const recall = pickTool(toolPermName({ name: 'conversations_search' }));
    // The board is offered where the bot may open tickets: in a person's own conversation, to
    // someone with an account here, with the board's tools in its tool selection.
    const board =
      own && !turn.guest && pickTool(toolPermName({ name: 'ticket_create' }))
        ? {
            open: (
              await this.services.tickets.list({
                status: ['todo', 'in_progress', 'blocked'],
                assigneeBotId: bot.id,
              })
            ).sort((a, b) => a.number - b.number),
          }
        : undefined;
    // The bot's private line; the same every turn.
    const canaryToken = this.services.canary.token(bot.id);
    // The owner let this bot's commands out of the sandbox onto their computer: only in their own
    // work there, never a guest's, a team's or a contact's, nor a rehearsal or a bot that may only
    // read. A coding agent runs its own commands and is not changed by it. A bot kept off the
    // internet keeps its sandbox: out of it nothing could hold its commands to that. Nor a bot
    // anyone else reaches: what they write into it (its instructions, skills, notes, a talk that
    // leaves a note behind) would steer the commands run as the owner.
    const hostShell =
      !!bot.hostShell &&
      bot.internet &&
      this.ctx.config.onUserComputer &&
      own === OWNER_ID &&
      bot.ownerUserId === OWNER_ID &&
      !turn.guest &&
      !turn.rehearsalId &&
      bot.permissionMode !== 'readonly' &&
      bot.engine !== 'acp' &&
      (await this.services.access.ownerAlone(bot));
    const systemPrompt = buildSystemPrompt({
      bot,
      goal: thread.goal,
      paths,
      cwd: sandbox.cwd,
      // A bot with memory off sees none, not even the person's shared notes.
      memory: bot.memory
        ? await memory.visibleTo(
            bot.id,
            own,
            await placeOf(this.ctx, thread),
            // What every bot should know is not for a stranger, nor for a WhatsApp contact.
            !turn.guest && !contact,
          )
        : { user: [], bot: [], room: [], common: [] },
      profile: {
        name: settings.userName,
        addressAs: settings.addressAs,
        occupation: settings.occupation,
        focus: settings.focus,
        about: settings.aboutMe,
      },
      peers,
      timezone,
      locale,
      browser: !door && this.ctx.browser.available && bot.internet,
      onUserComputer: this.ctx.config.onUserComputer,
      hostShell,
      routines: own ? await this.services.routines.list(bot.isManager ? undefined : bot.id) : [],
      team: !own,
      // Known from the conversation itself, so it is the same on every turn of it.
      slack: slackThread,
      teams: teamsThread,
      contact: contact?.role,
      skills,
      room: inRoom ? await this.services.rooms.context(thread.id, bot, settings.userName, t) : undefined,
      email,
      recall,
      board,
      canary: canaryToken,
    });
    // The steps of the turn as they are kept on its row (see `keepStep` below), each marked once
    // it is known to have been refused or to have failed.
    const kept = new KeptSteps(MAX_KEPT_STEPS);
    const steps = kept.list;
    const allTools = [
      ...this.services.tools.forTurn({
        onToolError: (name, input) => kept.mark(toolPermName({ name }), input, 'failed'),
        bot,
        thread,
        turn,
        signal: controller.signal,
        t,
        skills,
        email,
        emailCodes: !!email && (await this.services.email.codesAllowed(bot.id)),
        apiSources,
        slackThread,
        teamsThread,
        hasTables: await this.services.tables.any(bot.id),
        mayEditBot: atLeast(
          await this.services.access.level(await this.services.access.viewerOf(person), bot.id),
          'edit',
        ),
        // Claude keeps its plan with its own to-do tool; other engines get this one.
        plan: bot.engine === 'pi' ? (items) => showPlan(items) : undefined,
        outside: () => reads,
        mailRead: () => mailRead,
        readOutside,
        whatsappOwner,
        whatsappReader: whatsappOwner === person && (await this.services.routines.whatsappBots()).has(bot.id),
        contact: contact?.role,
        shared,
      }),
      ...(await this.services.connections.toolsFor(
        bot.id,
        own,
        t,
        controller.signal,
        (form, connection) =>
          answerElicitation(form, connection, {
            t,
            rehearsal: !!turn.rehearsalId,
            ask: (title, items) =>
              askPerson(this.services, {
                bot,
                thread,
                turn,
                signal: controller.signal,
                timeoutMs: present ? undefined : this.ctx.config.unattendedApprovalMs,
                title,
                items,
              }),
          }),
        keepToolResult(paths.threadDir),
        async (view) => {
          // The view's page waits in the conversation folder; the card names it by id.
          const appId = newId();
          await mkdir(join(paths.threadDir, APP_DIR), { recursive: true });
          await writeFile(join(paths.threadDir, APP_DIR, `${appId}.html`), view.page.html);
          await threads.addMessage({
            threadId: thread.id,
            role: 'system',
            author: `bot:${bot.id}`,
            text: t('app.viewShown', { name: view.connection }),
            props: {
              app: {
                id: appId,
                connectionId: view.connectionId,
                tool: view.tool,
                connect: view.page.connect,
                resources: view.page.resources,
                input: view.input,
                result: viewResult(view.result),
              },
            },
            turnId: turn.id,
          });
        },
        async (c) => {
          // Someone with no account here cannot sign in to the team's connections.
          if (turn.guest) return false;
          await threads.addMessage({
            threadId: thread.id,
            role: 'system',
            author: `bot:${bot.id}`,
            text: t(c.auth === 'token' ? 'connection.needsKeyCardText' : 'connection.signInAgainCard', {
              name: c.name,
            }),
            props: { connectionSignIn: c.id },
            turnId: turn.id,
          });
          // A routine's later runs would only stop at the same card, and nobody may be looking at
          // its conversation: the routine waits for the sign-in and the person is told elsewhere.
          if (turn.source === 'routine' && turn.routineRunId && !turn.rehearsalId) {
            await this.services.routines
              .signInLost(turn.routineRunId, { id: c.id, name: c.name })
              .catch((err: unknown) => console.warn(`Routine sign-in wait not kept: ${String(err)}`));
          }
          return true;
        },
        keepToolFile(paths.threadDir),
        async (path) => outgoingFile(this.ctx.config.dataDir, bot, thread.id, path, t),
        // A mail draft the bot saved shows as the mail itself, which the person changes and sends.
        async (draft) => {
          if (turn.rehearsalId) return;
          await this.services.mailDrafts.show({
            threadId: thread.id,
            botId: bot.id,
            turnId: turn.id,
            t,
            ...draft,
          });
        },
      )),
    ];
    const connectionNames = await this.services.connections.names();
    // What this turn has read from outside, as people name it, for an alarm to say. The marks
    // above keep only the first kind; this keeps each place.
    const readFrom = new Set<string>();
    const noteSource = (label: string) => {
      if (readFrom.size < MAX_SOURCES) readFrom.add(label);
    };
    // A trip-wire fired: the first one stops the turn, and every later step is refused.
    let tripped: { hit: CanaryHit; tool: string } | null = null;
    let tripping: Promise<void> | null = null;
    const trip = (hit: CanaryHit, toolName: string): Promise<void> => {
      if (tripped) return tripping ?? Promise.resolve();
      // Set before anything is awaited, so steps running side by side see it at once.
      tripped = { hit, tool: toolName };
      controller.abort();
      // What the turn began with or read in an earlier turn of its session, unless a more exact
      // line below already names it.
      const earlier = reads ? t(`outside.trigger.${reads}`) : null;
      const exact = [...readFrom];
      const sources = [
        ...(earlier && !exact.some((x) => x.startsWith(earlier)) ? [earlier] : []),
        ...exact,
      ].slice(0, MAX_SOURCES);
      tripping = this.services.canary
        .trip({
          bot,
          thread,
          turnId: turn.id,
          person,
          hit,
          tool: toolName === 'reply' ? 'reply' : (toolName.split('__').at(-1) ?? toolName),
          sources,
          t,
        })
        .then(
          () => undefined,
          (err: unknown) => console.warn(`Could not record a trip-wire: ${String(err)}`),
        );
      return tripping;
    };
    // The files this turn's file tools change, looked at just before each step and once more when the
    // turn ends, so the person can take the turn back.
    // A rehearsal changes nothing, so it leaves nothing to take back.
    const files = turn.rehearsalId
      ? { before: async () => undefined, finish: async () => undefined }
      : await this.services.changes.watch(
          { turnId: turn.id, threadId: thread.id, botId: bot.id, userId: person },
          sandbox.cwd,
          sandbox.writable,
        );
    /** The reason to refuse a step when it trips a wire (or one already did); null to go on. */
    // The steps of the turn as they are kept on its row, for reading later how the bot goes about
    // a kind of task. What a step was given is cut short and loses anything that looks like a secret.
    const keepStep = (ask: { toolName: string; input: Record<string, unknown> }) => {
      if (steps.length >= MAX_KEPT_STEPS) return;
      const tool = ask.toolName.split('__').at(-1) || ask.toolName;
      const server = allTools.find((x) => toolPermName(x) === ask.toolName)?.server;
      const said = describeAction(ask.toolName, ask.input, {
        bot: bot.name,
        locale,
        service: server ? connectionNames.get(server) : undefined,
      });
      const detail = said.detail
        ? redactSecrets(truncate(said.detail, STEP_DETAIL_CHARS), t('memory.redacted')).text
        : '';
      kept.keep(ask.toolName, ask.input, { tool, step: said.step, ...(detail && { detail }) });
    };
    const screen = async (ask: { toolName: string; input: Record<string, unknown> }) => {
      if (tripped) return t('turn.canaryRefused');
      const hit = await this.services.canary.screen({
        bot,
        own,
        toolName: ask.toolName,
        input: ask.input,
        tool: allTools.find((x) => toolPermName(x) === ask.toolName),
      });
      if (!hit) {
        // Not refused: a file tool may change a file next, so it is looked at as it is now.
        await files.before(ask.toolName, ask.input).catch(() => undefined);
        return null;
      }
      await trip(hit, ask.toolName);
      return t('turn.canaryRefused');
    };
    // What a connected app or a web page returns reaches the model marked as data, not instructions,
    // and the run has read outside text from then on.
    const tools = allTools
      .filter((x) => pickTool(toolPermName(x)))
      .map((x) => {
        const source = outsideSource(x, connectionNames, t);
        const kind = outsideRead(x, !!source, present);
        const marked = markedOutside(x, source, t);
        if (!kind && !source) return marked;
        return {
          ...marked,
          handler: async (args: Record<string, unknown>) => {
            const r = await marked.handler(args);
            if (x.mail) mailRead = true;
            noteSource(source ?? t(`outside.trigger.${kind!}`));
            if (kind) await readOutside(kind);
            return r;
          },
        };
      });
    // Internal app tools, and connection tools marked read, run without a card; `ask` rules can
    // still require one.
    // Someone with no account here reads freely only the bot's own skills and notes: the team's
    // apps, mail, tables and the web each wait for a card, since the answer goes back to them.
    // Only looking and reporting: a tool that needs no card at a level is still not free here.
    const reportOnly = reportOnlyTurn(turn);
    const readOnlyTools = new Set(
      tools
        .filter((t) =>
          turn.guest
            ? !t.server && (t.internal || GUEST_READS.has(t.name))
            : t.readOnly || (t.internal && (!reportOnly || REPORT_ONLY_TOOLS.has(t.name))),
        )
        .map(toolPermName),
    );
    /** The tools that only read; every other one let through marks the turn as `changed`. */
    const readingTools = new Set(tools.filter((x) => x.readOnly).map(toolPermName));
    let changed = false;
    // With the internet on, searching and reading pages are reads like opening one in the browser.
    if (bot.internet && !turn.guest) for (const name of WEB_READS) readOnlyTools.add(name);
    // Apps the bot counts on that are not connected now: it says so instead of guessing why their
    // tools are gone. Per turn, so the system prompt stays the same and keeps its cache.
    const down = await this.services.connections.unavailableFor(bot.id, own);
    const appsDown = down.length
      ? t('prompt.appsDown', {
          apps: down.map((c) => `${c.name} (${t(`prompt.appDown.${c.status}`)})`).join(', '),
        })
      : '';
    // A manager hears, with each message, which of its team's bots wait on the person: it can bring
    // them up and answer them when told to. Only who waits and since when; the cards' own words may
    // come from outside text, so the manager reads them with cards_waiting, which keeps track of that.
    // Never in a guest's turn or one not the person's own: the cards are theirs.
    const teamWaiting =
      bot.isManager && own && !turn.guest
        ? await this.teamWaiting(bot.id, own, t).catch((err: unknown) => {
            console.warn('team cards', err);
            return '';
          })
        : '';

    // Who asked for the work: the person's message, their routine, or nobody just now; read once,
    // when it first matters.
    let asker: Promise<'message' | 'routine' | null> | null = null;
    const askedBy = () => (asker ??= requestedBy(this.ctx, turn));
    // What the person themselves said for this work, read once when a step first needs it.
    let ownWords: Promise<string[]> | null = null;

    let streamed = '';
    let shown = 0;
    // A client that missed pieces (a reconnect, a page opened mid-reply) reads the text shown so far.
    const self = this.running.get(turn.id);
    if (self) self.live = () => streamed.slice(0, shown);
    // A tool ran since the last words: what the bot writes next is its next step.
    let stepped = false;
    // The run started over: the next words shown replace the earlier attempt's on screen.
    let restart = false;
    // Whether a step that changes something (not a read) was let through in this turn.
    let acted = false;
    // Commands run in this server's sandbox, also for a bot with a desktop: waking a whole desktop
    // for an `ls` or a short script kept it up for nothing. The desktop's run_command stays for
    // what only it has (its programs, git to GitHub with the team's key). Where the sandbox cannot
    // start here, a bot with a desktop runs every command there instead, as it has no other shell.
    // The server's own folders, which the sandbox keeps from every command: its data and the Claude
    // login (the default one too, which holds every conversation's session).
    const ownFolders = [
      this.ctx.config.dataDir,
      process.env.CLAUDE_CONFIG_DIR ?? '',
      join(homedir(), '.claude'),
    ].filter(Boolean);
    // The bot's own folders lie inside that data; they are its to work in.
    const botFolders = [sandbox.cwd, ...sandbox.additionalDirectories, ...sandbox.writable];
    const shell: 'computer' | 'sandbox' | 'host' = hostShell
      ? 'host'
      : this.ctx.computer && !bot.projectDir && bot.internet && this.ctx.shellUnavailable?.()
        ? 'computer'
        : 'sandbox';
    // The card the person answered yes on before this bot first used their Mac in this turn; later
    // steps on it go by that answer (see `onMac` below).
    let macApproval: string | null = null;
    // The same for the person's phone: one yes in a turn lets the bot go on reading it in that turn.
    let phoneApproval: string | null = null;
    // The same for the person's Chrome: one yes in a turn lets the bot go on reading its tabs.
    let chromeApproval: string | null = null;
    const canUseTool = async (raw: {
      toolName: string;
      input: Record<string, unknown>;
    }): Promise<PermissionAnswer & { let?: LetThrough }> => {
      // A command on the bot's desktop is the same to the user as Bash here: same card wording,
      // and the same "always ask" / "always allow" rules apply.
      const ask =
        raw.toolName === 'mcp__leafbot__run_command'
          ? { toolName: 'Bash', input: { command: raw.input.command } }
          : raw;
      // A tool the bot's selection leaves out is never run, even when the engine offers it by itself.
      if (raw.toolName !== SANDBOX_NETWORK && !pickTool(raw.toolName)) {
        return { behavior: 'deny', message: t('turn.toolOff') };
      }
      // A block rule refuses the call in every mode, before any other rule or card.
      const blocked = blockRuleFor(await approvals.rules(bot.id), ask.toolName, ask.input);
      if (blocked) return { behavior: 'deny', message: t('turn.blocked', { rule: blocked.pattern }) };
      // ask_user handles its own card; a rehearsal asks no one, so it is only written down below.
      if (ask.toolName === 'mcp__leafbot__ask_user' && !turn.rehearsalId) return { behavior: 'allow' };
      // A sandboxed command reaching a host: the internet switch decides, never a card. This
      // computer and the private network stay closed either way.
      if (ask.toolName === SANDBOX_NETWORK) {
        if (!bot.internet) return { behavior: 'deny', message: t('turn.internetOff') };
        const host = typeof ask.input.host === 'string' ? ask.input.host : '';
        return (await publicHost(host))
          ? { behavior: 'allow' }
          : { behavior: 'deny', message: t('turn.privateHost', { host }) };
      }
      // Some commands no mode, rule or card lets through.
      if (
        ask.toolName === 'Bash' &&
        typeof ask.input.command === 'string' &&
        catastrophic(ask.input.command)
      ) {
        return { behavior: 'deny', message: t('turn.safetyFloor') };
      }
      // A command out of the sandbox that names a place where keys are kept (.ssh, .aws, .env…)
      // asks at every level, each time, with no "always allow": it would run as the owner.
      const hostSecret =
        shell === 'host' &&
        ask.toolName === 'Bash' &&
        typeof ask.input.command === 'string' &&
        !!hostSecretOf(ask.input.command, ownFolders, botFolders, { port: this.ctx.config.port });
      // The person's own Mac: the first look or touch in a turn asks at every level, with no "always
      // allow", since a bot sees whatever is on their screen and acts with their rights. Once they
      // said yes, looking, moving and plain typing go on in this piece of work without another
      // card; a key or text that could run or send something asks each time (see below).
      const onMac = (ask.toolName.split('__').at(-1) ?? '').startsWith(PERSON_COMPUTER);
      // The person's own phone (their calendar, contacts, where they are): the first read in a turn
      // asks at every level, with no "always allow", since it is their private data and not the bot's.
      const onPhone = (ask.toolName.split('__').at(-1) ?? '').startsWith(PERSON_PHONE);
      // The person's own Chrome (the pages open there, signed in as them): the same as the phone.
      const onChrome = (ask.toolName.split('__').at(-1) ?? '').startsWith(PERSON_BROWSER);
      // Listening to a call sends other people's voices to the speech-to-text service: asked every
      // time at every level, with no "always allow"; they are the person's to agree to.
      const onCall = ask.toolName.split('__').at(-1) === 'call_listen';
      // On the person's own computer a coding agent's own step runs outside the bot's sandbox, with
      // their rights, and the app knows of it only what the agent says: none of the shortcuts that
      // rely on the sandbox apply, and anything past reading asks at every level, with no "always
      // allow". On a server for others the agent starts only inside the OS sandbox, held to the
      // bot's folders and its plan's sign-in (app.ts), so its steps go by the bot's level and rules
      // like any sandboxed command. Its calls to the app's own tools come through the app's MCP
      // server and go by the usual rules either way.
      const agentStep =
        bot.engine === 'acp' && this.ctx.config.onUserComputer && !ask.toolName.startsWith('mcp__');
      const agentAct = agentStep && ask.toolName !== 'Read' && ask.toolName !== 'Grep';
      // Reads and talking to the person are free at every level, after outside text too: that text
      // reaches the bot marked as data, and the steps that matter ask at every level.
      let free = readOnlyTools;
      const appTool = tools.find((t) => toolPermName(t) === ask.toolName);
      const gated = !!appTool?.gated && (await appTool.gated(ask.input));
      if (gated) {
        free = new Set(free);
        free.delete(ask.toolName);
      }
      // Reading a page is a plain read only on the public internet: an address on this computer or
      // the private network goes by the bot's permission level, as any other step.
      if (
        ask.toolName === 'WebFetch' &&
        free.has(ask.toolName) &&
        !(await publicHost(urlHost(ask.input.url)))
      ) {
        free = new Set(free);
        free.delete(ask.toolName);
      }
      // Read for every call: "Hep izin ver" on an earlier card of this turn must count here, and so
      // must an approval level the person changed while the bot works.
      const rules = await approvals.rules(bot.id);
      const level = await bots.get(bot.id).then(
        (b) => b.permissionMode,
        () => bot.permissionMode,
      );
      const mode = modeFor(cappedMode(level, turn.modeCap));
      // Someone with no account here asked: the rules the person set do not count for them.
      const locked = turn.guest;
      // A stricter bot started this turn and holds it to its own level: "always allow" would raise
      // this bot's level, not the turn's, so the card does not offer it, and another card's answer
      // does not pass this one.
      const capped = mode !== modeFor(level);
      if (
        onMac &&
        macApproval &&
        !turn.rehearsalId &&
        mode !== 'readonly' &&
        !askRuleMatches(rules, ask.toolName, ask.input) &&
        !submitsOnMac(ask.toolName, ask.input)
      ) {
        return { behavior: 'allow', let: { how: 'card', approvalId: macApproval } };
      }
      if (
        onPhone &&
        phoneApproval &&
        !turn.rehearsalId &&
        mode !== 'readonly' &&
        !askRuleMatches(rules, ask.toolName, ask.input)
      ) {
        return { behavior: 'allow', let: { how: 'card', approvalId: phoneApproval } };
      }
      if (
        onChrome &&
        chromeApproval &&
        !turn.rehearsalId &&
        mode !== 'readonly' &&
        !askRuleMatches(rules, ask.toolName, ask.input)
      ) {
        return { behavior: 'allow', let: { how: 'card', approvalId: chromeApproval } };
      }
      // A page address that imitates a site the person uses (a copy made to take a sign-in or a
      // payment) is theirs to open, at every level; the card says which site it looks like and
      // offers no "always allow".
      const copied =
        ask.toolName === BROWSER_OPEN || ask.toolName === 'WebFetch'
          ? resembledSite(
              ask.input.url,
              await (ownWords ??= ownerWords(this.ctx, turn)),
              (await this.services.vault.list(person)).map((l) => l.site),
            )
          : null;
      if (copied) {
        free = new Set(free);
        free.delete(ask.toolName);
      }
      // A rehearsal does what only reads and writes down every other step as one it would take.
      // No card is asked, whatever the level or the rules: a step that would need one is a step
      // it would take.
      if (turn.rehearsalId) {
        const plain = isRehearsalRead({
          toolName: ask.toolName,
          appTool,
          free,
          gated,
          copied: !!copied,
          asked: askRuleMatches(rules, ask.toolName, ask.input),
          readingLine:
            ask.toolName === 'Bash' &&
            typeof ask.input.command === 'string' &&
            readsOnlyLine(
              ask.input.command,
              sandbox.cwd,
              [
                sandbox.cwd,
                paths.threadDir,
                paths.botFiles,
                paths.groupFiles,
                dirname(dirname(paths.threadDir)),
              ].filter((d): d is string => !!d),
              [
                join(dirname(dirname(paths.threadDir)), 'threads'),
                join(dirname(dirname(paths.threadDir)), 'home'),
              ],
            ),
        });
        // A bot that may only read is refused such a step in a real run, so it is not a step it
        // would take.
        if (!plain && mode === 'readonly') return { behavior: 'deny', message: t('turn.readOnly') };
        const said = describeAction(ask.toolName, ask.input, {
          bot: bot.name,
          locale,
          service: appTool?.server ? connectionNames.get(appTool.server) : undefined,
        });
        await this.services.rehearsals.note(turn.rehearsalId, {
          kind: plain ? 'ran' : 'would',
          tool: ask.toolName.split('__').at(-1) ?? ask.toolName,
          // As the card shows it: what the bot wants to do, and under it what it is sent.
          summary: plain
            ? said.detail
              ? `${said.step}: ${said.detail}`
              : said.step
            : said.detail
              ? `${said.want}\n${said.detail}`
              : said.want,
        });
        return plain ? { behavior: 'allow' } : { behavior: 'deny', message: t('turn.rehearsalSkipped') };
      }
      // A plain read of the bot's own folders needs no card, at any level: an unattended routine
      // must not wait on one to read its own notes. On its desktop too, which sees these folders
      // at the same paths and runs commands in the same conversation folder. The bot's folder
      // counts without its other conversations, which may be other people's, and without the
      // desktop's home, where its programs keep sign-ins.
      const botRoot = dirname(dirname(paths.threadDir));
      if (
        !agentStep &&
        ask.toolName === 'Bash' &&
        typeof ask.input.command === 'string' &&
        !askRuleMatches(rules, ask.toolName, ask.input) &&
        readsOnlyLine(
          ask.input.command,
          sandbox.cwd,
          [sandbox.cwd, paths.threadDir, paths.botFiles, paths.groupFiles, botRoot].filter(
            (d): d is string => !!d,
          ),
          [join(botRoot, 'threads'), join(botRoot, 'home')],
        )
      ) {
        return { behavior: 'allow' };
      }
      // On a server of its own, not the person's computer, the bot's machine is its own: building,
      // testing, installing packages, local git work and writing in its own folders change nothing
      // of theirs and need no card. Pushing, sending, a connected app, anything that reaches another
      // host and the group's shared folder still go by the level. Not for a step the person turned
      // down just now.
      if (
        !agentStep &&
        !this.ctx.config.onUserComputer &&
        mode === 'ask' &&
        !locked &&
        !askRuleMatches(rules, ask.toolName, ask.input) &&
        ownBoxStep(
          ask.toolName,
          ask.input,
          sandbox.cwd,
          sandbox.writable.filter((d) => d !== paths.groupFiles),
        ) &&
        !(await approvals.refusedLately(bot.id, ask.toolName, ask.input))
      ) {
        return { behavior: 'allow', let: { how: 'level' } };
      }
      // On the person's own computer the line is narrower: a bot that asks first writes and edits
      // files in its own folders without a card, and nothing more. No model judges it; the path
      // alone decides, so it costs no wait. Commands still ask, as they run with the person's own
      // rights; so does the group's shared folder, which other bots read, and so does a project
      // folder the bot was pointed at, which is the person's own.
      if (
        !agentStep &&
        this.ctx.config.onUserComputer &&
        mode === 'ask' &&
        !locked &&
        !askRuleMatches(rules, ask.toolName, ask.input) &&
        confinedWrite(
          ask.toolName,
          ask.input,
          [paths.botFiles, paths.threadDir].filter((d) => sandbox.writable.includes(d)),
        ) &&
        !(await approvals.refusedLately(bot.id, ask.toolName, ask.input))
      ) {
        return { behavior: 'allow', let: { how: 'review' } };
      }
      const decided = decide({
        mode,
        toolName: ask.toolName,
        input: ask.input,
        rules,
        readOnlyTools: free,
        guest: locked,
      });
      // Out of the sandbox a command runs as the owner. Once the turn has read outside text (a page,
      // a mail, another bot's words), that text could be steering the bot, so the bot's level alone
      // no longer lets a command through there: only an "always allow" rule the owner made does,
      // and the card offers no "always allow", which would raise the bot to full access.
      const hostLevel =
        shell === 'host' &&
        ask.toolName === 'Bash' &&
        !!reads &&
        decided === 'allow' &&
        !allowRulesFor(rules, ask.toolName, ask.input);
      const verdict =
        (copied || onMac || onPhone || onChrome || onCall || agentAct || hostSecret || hostLevel) &&
        decided === 'allow'
          ? 'ask'
          : decided;
      if (verdict === 'allow') {
        // A read goes without a line in the bot's list of what it changed.
        if (free.has(ask.toolName) || READ_ONLY_TOOLS.has(ask.toolName)) return { behavior: 'allow' };
        const allowedBy = mode === 'auto' ? null : allowRulesFor(rules, ask.toolName, ask.input);
        return {
          behavior: 'allow',
          let: allowedBy
            ? { how: 'rule', rule: allowedBy.map((r) => r.pattern).join(', ') }
            : { how: 'level' },
        };
      }
      if (verdict === 'block')
        return { behavior: 'deny', message: t('turn.blocked', { rule: ask.toolName }) };
      if (verdict === 'deny') {
        return {
          behavior: 'deny',
          message: t(
            !reportOnlyTurn(turn)
              ? 'turn.readOnly'
              : turn.source === 'followup'
                ? 'turn.checkInOnly'
                : 'turn.reportOnly',
          ),
        };
      }
      // In work the person asked for, they said no to this very step and have not written since:
      // another card would only ask them the same thing again. A routine's later run still asks.
      if (
        (await askedBy()) === 'message' &&
        (await approvals.refusedLately(bot.id, ask.toolName, ask.input))
      ) {
        return { behavior: 'deny', message: t('turn.refusedLately') };
      }
      // The card names an "always ask" rule that covers this call, in every mode: "always allow"
      // cannot outdo it, so the card does not offer that. A bot allowed to go ahead by itself
      // stops only for such a rule.
      const askedRule = askRuleFor(rules, ask.toolName, ask.input);
      const askRule = askedRule?.pattern;
      const held = askRule ? (mode === 'auto' ? { heldBy: askRule } : { askRule }) : {};
      // The rule wants a second person's yes: the step is refused at once when nobody could give it,
      // not left waiting for a yes that cannot come. Full access does not skip it either.
      const second = askedRule?.secondPerson ? { named: askedRule.secondUserId ?? null } : undefined;
      if (second && !(await approvals.hasSecond(bot.id, second.named))) {
        return { behavior: 'deny', message: t('turn.secondNobody') };
      }
      // A key or text on the person's Mac notes where the keyboard is before the card takes it away.
      const prep = onMac ? await appTool?.beforeCard?.(ask.input).catch(() => undefined) : undefined;
      if (prep?.refuse) return { behavior: 'deny', message: prep.refuse };
      const result = await approvals.ask({
        threadId: thread.id,
        botId: bot.id,
        turnId: turn.id,
        kind: 'tool',
        toolName: ask.toolName,
        input: ask.input,
        summary: describeAction(ask.toolName, ask.input, {
          bot: bot.name,
          locale,
          service: appTool?.server ? connectionNames.get(appTool.server) : undefined,
        }).want,
        signal: controller.signal,
        timeoutMs: present ? undefined : this.ctx.config.unattendedApprovalMs,
        // A copy of a site gets no "always allow", nor an answer from another card's rule; nor does
        // the person's Mac.
        outside:
          locked ||
          capped ||
          !!copied ||
          onMac ||
          onPhone ||
          onChrome ||
          onCall ||
          agentAct ||
          hostSecret ||
          hostLevel,
        second,
        onCreated: async (a) => {
          const { message: card } = await threads.addMessage({
            threadId: thread.id,
            role: 'approval',
            author: `bot:${bot.id}`,
            text: a.summary,
            props: {
              approvalId: a.id,
              ...held,
              ...(second ? { needsSecond: true } : {}),
              ...(locked ||
              capped ||
              onMac ||
              onPhone ||
              onChrome ||
              onCall ||
              agentAct ||
              hostSecret ||
              hostLevel
                ? { noAlways: true }
                : {}),
              ...(copied ? { resembles: copied.charAt(0).toUpperCase() + copied.slice(1) } : {}),
            },
            turnId: turn.id,
          });
          this.emitState(thread.id, bot.id);
          // A mail going out or data leaving gets a second model's look while the card waits; it
          // never holds the step up, and writes a line on the card only when something looks wrong.
          if (bot.reviewer && !turn.rehearsalId && worthReview(ask.toolName, ask.input, appTool)) {
            this.services.reviewer.review({
              bot,
              messageId: card.id,
              step: { toolName: ask.toolName, input: ask.input, summary: a.summary, request: turn.prompt },
              locale,
              signal: controller.signal,
            });
          }
        },
      });
      this.emitState(thread.id, bot.id);
      const answer = approvals.toAnswer(result, t);
      if (onMac && answer.behavior === 'allow' && result.approvalId) macApproval = result.approvalId;
      // A mail the person changed on its card (the signature, the sender, separate copies) goes out
      // as changed; the card keeps what went.
      let edited: Record<string, unknown> | undefined;
      if (answer.behavior === 'allow' && result.mail && appTool?.mail && result.approvalId) {
        edited = applyMailCardEdits(ask.toolName, ask.input, result.mail);
        if (edited) await approvals.keepInput(result.approvalId, edited).catch(() => undefined);
      }
      if (answer.behavior === 'allow') prep?.onYes?.();
      if (onPhone && answer.behavior === 'allow' && result.approvalId) phoneApproval = result.approvalId;
      if (onChrome && answer.behavior === 'allow' && result.approvalId) chromeApproval = result.approvalId;
      return answer.behavior === 'allow'
        ? {
            ...answer,
            ...(edited && { updatedInput: edited }),
            let: { how: 'card', approvalId: result.approvalId },
          }
        : answer;
    };

    // A coding agent on the computer runs outside the bot's sandbox, with the owner's own logins.
    // Who may use it is decided as for any other bot: its sharing and approval rules. Whoever adds
    // a coding agent to a shared bot chooses to let the people it is shared with run it on this
    // computer, and each step the agent asks about that goes past reading asks at every level, with
    // a card that goes where the bot's cards go (the one who asked, or whoever may change the bot).
    const engine =
      bot.engine === 'acp' && cappedMode(bot.permissionMode, turn.modeCap) === 'readonly'
        ? // The app cannot hold an agent with its own tools to only reading: not a bot kept to it, nor
          // a turn held to it (a report-only routine, a check-in, a stricter bot handing work).
          refusingEngine('engine.acpReadOnly')
        : this.engineFor(bot);
    const roomPrompt = (fresh: boolean) =>
      this.services.rooms.prompt({ roomId: thread.id, bot, turn, fresh, t, note });
    const started = turn.startedAt ?? turn.createdAt;
    const isPost = (m: { props: Record<string, unknown> }) =>
      Boolean(m.props.posted || m.props.routineReport || m.props.whatsappDraft || m.props.mailDraftNote);
    // A turn that starts a new session in a thread with a past hands the recent exchange over.
    const handoff = async (summary?: string) => {
      if (inRoom) return roomPrompt(true);
      // Posts that landed while the turn waited to start come along too (see `withPosts`).
      const messages = (await threads.messages(thread.id, { limit: 2 * HANDOFF_MESSAGES })).filter(
        (m) => new Date(m.createdAt) <= (isPost(m) ? started : turn.createdAt),
      );
      // Outside text among them is read again by the new session.
      for (const m of messages) note(outsideIn(m.props));
      return handoffPrompt({
        messages,
        prompt: asked,
        ...(summary && { summary }),
        recall,
        names: new Map([
          ...(settings.userName ? [['user', settings.userName] as const] : []),
          ...allBots.map((b) => [`bot:${b.id}`, b.name] as const),
        ]),
        locale,
      });
    };
    // Skills the person named with `$name` are read before the work starts.
    const tagged = skills.filter((k) => taggedSkill(turn.prompt, k.name));
    const asked = tagged.length
      ? `${t('prompt.skillTagged', { names: tagged.map((k) => k.name).join(', ') })}\n\n${turn.prompt}`
      : turn.prompt;
    // Webhook posts, routine reports and what became of a WhatsApp draft land in the conversation
    // without a turn, so a live session never saw them; the ones since the bot last ran here come
    // with this message. A handoff carries them already. Counted from when turns started, not when
    // they were asked: a note held until the last turn's reply (`afterTurn`) is written after a
    // message queued meanwhile, and that message's turn is the one that must read it.
    const withPosts = async (prompt: string) => {
      const [before] = await this.ctx.db
        .select({ startedAt: schema.turns.startedAt })
        .from(schema.turns)
        .where(and(eq(schema.turns.threadId, thread.id), lt(schema.turns.startedAt, started)))
        .orderBy(desc(schema.turns.startedAt))
        .limit(1);
      const posts = (await threads.messages(thread.id, { limit: 50 }))
        .filter((m) => {
          const at = new Date(m.createdAt);
          return isPost(m) && at <= started && (!before?.startedAt || at > before.startedAt);
        })
        .slice(-5);
      if (!posts.length) return prompt;
      // A webhook post, or a report from a run outside text started, is someone else's words.
      for (const m of posts) note(outsideIn(m.props));
      return `${t('prompt.postedSince', { posts: posts.map((m) => postedText(m, t)).join('\n\n') })}\n\n${prompt}`;
    };
    // A session the turn goes on in keeps what outside text it had read; the turn's own is added,
    // and a new one starts from what its prompt hands over. A room member's session is not the
    // thread's: what it read comes from the room's lines (see `rooms.prompt`).
    const settle = async (prompt: string, resumed: boolean) => {
      if (!inRoom) {
        if (resumed) note(thread.outsideSession);
        if (!resumed || reads !== thread.outsideSession) await threads.setOutsideSession(thread.id, reads);
      }
      await persist();
      return prompt;
    };
    // The bot's plan is one message per turn, rewritten as the plan changes.
    let planMessage: Promise<string> | null = null;
    // A card in the chat for the subagents the bot starts together, kept up to date as they work.
    const subagentCards = new SubagentCards(t, async (props, id) => {
      if (id) {
        await threads.updateMessage(id, { props });
        return id;
      }
      const r = await threads.addMessage({
        threadId: thread.id,
        role: 'system',
        author: `bot:${bot.id}`,
        text: '',
        props,
        turnId: turn.id,
      });
      return r.message.id;
    });
    const showPlan = async (items: PlanItem[]) => {
      try {
        if (!planMessage) {
          planMessage = threads
            .addMessage({
              threadId: thread.id,
              role: 'system',
              author: `bot:${bot.id}`,
              text: '',
              props: { plan: items },
              turnId: turn.id,
            })
            .then((r) => r.message.id);
          await planMessage;
        } else {
          await threads.updateMessage(await planMessage, { props: { plan: items } });
        }
      } catch (err) {
        console.warn('plan', err);
      }
    };
    const saved = inRoom
      ? await this.services.rooms.session(thread.id, bot.id)
      : { id: thread.engineSessionId, costUsd: thread.engineSessionCostUsd };
    let session = saved.id;
    // What the session had cost by its last run: the engine prices this run as what it adds.
    let sessionCost = saved.costUsd;
    const saveSession = (id: string | null) =>
      inRoom ? this.services.rooms.setSession(thread.id, bot.id, id) : threads.setSession(thread.id, id);
    const saveSessionCost = (costUsd: number) =>
      inRoom
        ? this.services.rooms.setSessionCost(thread.id, bot.id, costUsd)
        : threads.setSessionCost(thread.id, costUsd);
    // A routine may name a cheaper or stronger model for its runs, and a step of it one for itself,
    // on the bot's own engine. A step another bot does names one of that bot's, or none: the
    // routine's model is for its own bot's engine.
    const botModel =
      bot.model || (bot.engine === 'claude' ? settings.defaultModel : '') || this.ctx.config.claudeModel;
    const model =
      routineRun?.stepModel || (routineRun?.botId === turn.botId ? routineRun.model : '') || botModel;
    const advisor = advisorFor(bot.engine, botModel, settings);
    const shortPromptCache =
      bot.engine === 'claude' &&
      turn.source === 'routine' &&
      thread.kind === 'routine' &&
      !!turn.routineRunId &&
      !turn.rehearsalId &&
      !turn.jobId &&
      (await this.services.routines.shortCacheFits(turn.routineRunId));
    await this.ctx.db
      .update(schema.turns)
      .set({ engine: bot.engine, model })
      .where(eq(schema.turns.id, turn.id));
    // The tool running now, for the "Working" line; told only when it changes.
    const runningTools = new Map<string, string>();
    let shownTool: string | null = null;
    const showTool = (tool: { id: string; name: string; running: boolean }) => {
      if (tool.running) runningTools.set(tool.id, tool.name);
      else runningTools.delete(tool.id);
      const now = [...runningTools.values()].at(-1) ?? null;
      if (now === shownTool) return;
      shownTool = now;
      this.ctx.bus.tool({ threadId: thread.id, tool: now });
    };
    // A turn the engine leaves silent for too long is stopped, and says why, instead of keeping the
    // conversation busy until someone notices.
    const watchdog = new TurnWatchdog({
      limits: this.ctx.config.stall,
      waiting: () => approvals.waitingOn(turn.id),
      onStall: () => controller.abort(),
    });
    // The same call failing the same way, again after the bot was told: the turn ends with why.
    let looped: { tool: string; count: number } | null = null;
    // What the last run on the bot's own model was asked, for a second try of the same request.
    let lastPrompt = '';
    // Messages handed into the last run mid-way. They count as answered once taken, so a second try
    // of the request carries them, or a run cut before the model read them would leave them unanswered.
    let handedSteers: string[] = [];
    // The Claude account this turn's runs use: the bot's own (unset), or a backup account that took
    // over from it. Backup accounts are tried in order, each once, before the backup model.
    const ownAccount =
      bot.engine === 'claude' ? ((await this.services.claudeAuth.accountFor(bot.id))?.id ?? null) : null;
    const backupAccounts = bot.engine === 'claude' ? (bot.backupAccounts ?? []) : [];
    let account: string | undefined;
    if (backupAccounts.length && ownAccount && this.resting(ownAccount)) {
      const ready = backupAccounts.find((id) => !this.resting(id));
      if (ready) {
        account = ready;
        await threads.addMessage({
          threadId: thread.id,
          role: 'system',
          author: 'system',
          text: t('turn.restingAccount', {
            from: await this.accountName(ownAccount, t),
            to: await this.accountName(ready, t),
          }),
          props: { kind: 'backupAccount' },
          turnId: turn.id,
          quiet: true,
        });
      }
    }
    /** `backup`: a run on the backup model, which leaves the thread's own session alone. */
    const run = async (prompt: string, backup?: string) => {
      if (!backup) lastPrompt = prompt;
      handedSteers = [];
      // The account of this run: a plan answer that comes after the turn moved to another account
      // still belongs to this one.
      const runAccount = account;
      const outcome = await (backup ? this.engineFor({ ...bot, engine: 'pi' }) : engine).run({
        turnId: turn.id,
        threadId: thread.id,
        botId: bot.id,
        ...(account && !backup && { account }),
        model: backup ?? model,
        ...(!backup && bot.engine === 'acp' && bot.agentModel && { agentModel: bot.agentModel }),
        // The bot's own effort wins over the setting for every bot; the setting is Claude's alone.
        ...(!backup && (bot.effort || (bot.engine === 'claude' && settings.effort))
          ? { effort: (bot.effort || settings.effort) as Effort }
          : {}),
        compactWindow: settings.claudeCompactWindow,
        ...(shortPromptCache && !backup && { shortPromptCache }),
        ...(settings.maxSteps > 0 && { maxSteps: settings.maxSteps }),
        // The bot's limit for one turn holds across its runs: one that takes over from another
        // (a new session, the backup model) gets what is left of it.
        ...(bot.turnLimitUsd && { maxBudgetUsd: Math.max(bot.turnLimitUsd - spent, 0.01) }),
        // The backup only stands in until the limit lifts; it runs plain, without an advisor of its own.
        ...(!backup && advisor),
        prompt,
        context: [nowLine(new Date(), timezone, locale), appsDown, teamWaiting].filter(Boolean).join('\n'),
        sessionId: backup ? null : session,
        sessionCostUsd: backup ? null : sessionCost,
        systemPrompt,
        locale,
        sandbox,
        shell,
        tools,
        ...((door || selectsTools(bot.toolSelection)) && { pickTool }),
        // The engine looks at every call it sees once, before any card: each one let through is a
        // step of the turn. The look again inside the card below keeps none, or a step would count twice.
        screen: async (ask) => {
          const refused = await screen(ask);
          if (!refused) keepStep(ask);
          return refused;
        },
        canUseTool: async (ask) => {
          // Before anything else, so a step that trips a wire makes no card and no line in the
          // list of what the bot did.
          const refused = await screen(ask);
          if (refused) return { behavior: 'deny', message: refused };
          const { let: letThrough, ...answer } = await canUseTool(ask);
          if (answer.behavior === 'deny') kept.mark(ask.toolName, ask.input, 'refused');
          // A step that changes something goes into the bot's list, with what let it through.
          if (answer.behavior === 'allow' && letThrough) {
            const step = ask.toolName === 'mcp__leafbot__run_command' ? 'Bash' : ask.toolName;
            const input = step === 'Bash' ? { command: ask.input.command } : ask.input;
            const server = tools.find((x) => toolPermName(x) === ask.toolName)?.server;
            const said = describeAction(step, input, {
              bot: bot.name,
              locale,
              service: server ? connectionNames.get(server) : undefined,
            });
            await this.services.actions
              .record({
                botId: bot.id,
                threadId: thread.id,
                turnId: turn.id,
                toolName: step,
                summary: said.detail ? `${said.step}: ${said.detail}` : said.step,
                how: letThrough.how,
                rule: letThrough.rule ?? null,
                approvalId: letThrough.approvalId ?? null,
                outside: !!outside(),
              })
              .catch((err: unknown) => console.warn(`Could not keep a bot's step: ${String(err)}`));
          }
          // A page, a search or a host a command reaches answers with text from outside.
          if (answer.behavior === 'allow' && WEB_READS.includes(ask.toolName)) {
            const host = ask.toolName === 'WebSearch' ? '' : urlHost(ask.input.url ?? ask.input.host);
            noteSource(host ? `${t('outside.trigger.web')}: ${host}` : t('outside.trigger.web'));
            await readOutside('web');
          }
          // So does a command out of the sandbox that fetches something: no proxy of the turn's own
          // sees the hosts it reaches, so the command's words decide.
          else if (
            answer.behavior === 'allow' &&
            shell === 'host' &&
            ask.toolName === 'Bash' &&
            typeof ask.input.command === 'string' &&
            hostFetches(ask.input.command)
          ) {
            noteSource(t('outside.trigger.web'));
            await readOutside('web');
          }
          if (
            answer.behavior === 'allow' &&
            !READ_ONLY_TOOLS.has(ask.toolName) &&
            !readOnlyTools.has(ask.toolName)
          )
            acted = true;
          // Any step but a read, the app's own tools included (a bot made, a note written, a
          // reaction left), is kept on the turn: after a server stop, a routine run cut short is run
          // again from the start only when it did none.
          if (
            answer.behavior === 'allow' &&
            !changed &&
            !READ_ONLY_TOOLS.has(ask.toolName) &&
            !WEB_READS.includes(ask.toolName) &&
            !readingTools.has(ask.toolName)
          ) {
            changed = true;
            await this.ctx.db
              .update(schema.turns)
              .set({ changed: true })
              .where(eq(schema.turns.id, turn.id))
              .catch((err: unknown) => console.warn(`Could not mark a turn as changing: ${String(err)}`));
          }
          return answer;
        },
        onReach: (host) => {
          noteSource(`${t('outside.trigger.web')}: ${host}`);
          void readOutside('web');
        },
        onRepeatedFailure: (tool, count) => {
          looped ??= { tool, count };
          controller.abort();
        },
        onToolFailure: (tool, input) => kept.mark(tool, input, 'failed'),
        onActivity: (tool) => {
          watchdog.activity(tool);
          if (tool) {
            showTool(tool);
            stepped = true;
          }
        },
        onCompacting: (on) => watchdog.compacting(on),
        onText: (text) => {
          watchdog.activity();
          // The engines send the words of every step one after another, and a step often ends without
          // a line break: the next one starts a paragraph instead of running on into the last sentence.
          const breaks = stepped && streamed ? /\n*$/.exec(streamed)![0].length : 2;
          const gap = '\n'.repeat(Math.max(0, 2 - breaks));
          stepped = false;
          const delta = gap + text;
          streamed += delta;
          // Once a wire tripped nothing more is shown: the engine may still send text while the
          // stop takes hold, and showing it would also show the token the earlier part held back.
          if (tripped) return;
          // The start of an answer that may still be the silent reply is held back until it is not.
          if (maybeSilentReply(streamed)) return;
          // So is an end that may become the private token, which is never shown.
          // Only the end is looked at: what came before was looked at when it came.
          if (carriesToken(canaryToken, streamed.slice(-(delta.length + 200)))) {
            void trip({ wire: 'prompt' }, 'reply');
            return;
          }
          let held = 0;
          for (let n = Math.min(canaryToken.length - 1, streamed.length); n > 0; n--) {
            if (canaryToken.startsWith(streamed.slice(-n).toLowerCase())) {
              held = n;
              break;
            }
          }
          const upto = streamed.length - held;
          if (upto <= shown) return;
          this.ctx.bus.delta({
            threadId: thread.id,
            turnId: turn.id,
            text: streamed.slice(shown, upto),
            at: shown,
            ...(restart && { restart: true }),
          });
          restart = false;
          shown = upto;
        },
        onSession: (sessionId) => {
          if (backup) return;
          if (sessionId !== session) void saveSession(sessionId);
          session = sessionId;
        },
        onPlan: (items) => void showPlan(items),
        onSubagent: (sub) => void subagentCards.show(sub),
        onLimitNear: (info) => void this.warnLimit(turn, info),
        // A Claude window belongs to the account the run used, so two accounts' windows stay apart.
        onPlanUsage: (windows) =>
          void (
            runAccount
              ? Promise.resolve(runAccount)
              : this.services.claudeAuth.accountFor(bot.id).then((a) => a?.id)
          )
            .then((used) =>
              this.services.usage.notePlan(
                used
                  ? windows.map((w) => (planProviderOf(w) === 'claude' ? { ...w, account: used } : w))
                  : windows,
              ),
            )
            .catch((err: unknown) => console.warn(`Could not keep the plan's usage: ${String(err)}`)),
        onNote: (text) =>
          void threads.addMessage({
            threadId: thread.id,
            role: 'system',
            author: 'system',
            text,
            props: { kind: 'engineNote' },
            turnId: turn.id,
          }),
        // A line in the chat marks where the bot's memory of the conversation became a summary.
        onCompacted: () =>
          void threads.addMessage({
            threadId: thread.id,
            role: 'system',
            author: 'system',
            text: t('turn.compacted'),
            props: { kind: 'compacted' },
            turnId: turn.id,
          }),
        awaitsAnswers: async () => {
          const [open] = await this.ctx.db
            .select({ id: schema.jobs.id })
            .from(schema.jobs)
            .where(
              and(
                eq(schema.jobs.fromTurnId, turn.id),
                sql`${schema.jobs.kind} <> 'notify'`,
                isNull(schema.jobs.deliveredAt),
              ),
            )
            .limit(1);
          return !!open;
        },
        steering: () => {
          const entry = this.running.get(turn.id);
          if (!entry) return [];
          // A forwarded message handed over is someone else's words in this run too.
          for (const s of entry.steers) if (s.outside) void readOutside(s.outside);
          const taken = this.takeSteers(entry, t);
          handedSteers.push(...taken);
          return taken;
        },
        signal: controller.signal,
      });
      // How full the session is now: a long one is folded while idle (see `foldIdle`).
      if (!backup && !inRoom && outcome.ok && outcome.contextTokens !== undefined) {
        await threads.setSessionTokens(thread.id, outcome.contextTokens);
      }
      // A run that said nothing of its cost leaves the total as it was: the next run counts it.
      if (!backup && outcome.sessionCostUsd != null) {
        sessionCost = outcome.sessionCostUsd;
        await saveSessionCost(outcome.sessionCostUsd);
      }
      return outcome;
    };
    let outcome: TurnOutcome;
    // What runs of this turn that were replaced by another (a new session, the backup) spent.
    let spent = 0;
    try {
      outcome = await run(
        await settle(
          session ? await (inRoom ? roomPrompt(false) : withPosts(asked)) : await handoff(),
          !!session,
        ),
      );
      if (!outcome.ok && outcome.kind === 'lostSession') {
        // Its transcript is gone, or it holds tools as they were before the server was updated: a
        // new session takes the thread over, once, with the recent exchange.
        if (outcome.staleTools?.length)
          await threads.addMessage({
            threadId: thread.id,
            role: 'system',
            author: 'system',
            text: t('turn.toolsHandoff', { tools: outcome.staleTools.slice(0, 8).join(', ') }),
            props: { kind: 'toolsHandoff' },
            turnId: turn.id,
            quiet: true,
          });
        session = null;
        await saveSession(null);
        spent += outcome.costUsd ?? 0;
        outcome = await run(await settle(await handoff(), false));
        if (!outcome.ok && outcome.kind === 'lostSession') outcome = { ...outcome, kind: 'engine' };
      }
      if (!outcome.ok && outcome.kind === 'engine' && session && contextFull(outcome)) {
        // The conversation no longer fits the model: a new session carries on, once, with the recent
        // exchange, instead of every later message failing the same way.
        await threads.addMessage({
          threadId: thread.id,
          role: 'system',
          author: 'system',
          text: t('turn.contextHandoff'),
          props: { kind: 'contextHandoff' },
          turnId: turn.id,
        });
        session = null;
        await saveSession(null);
        streamed = '';
        shown = 0;
        restart = true;
        spent += outcome.costUsd ?? 0;
        // What the old session had folded into a summary goes along, or it would be lost with it.
        outcome = await run(await settle(await handoff(outcome.summary), false));
      }
      if (!outcome.ok && (outcome.cut || outcome.crashed) && !acted && !controller.signal.aborted) {
        // The provider closed the reply before its end, or the engine's own process died. Nothing
        // was changed yet and the engine kept none of the broken exchange, so the same request goes
        // once more before any backup. The thread's session stays: the engine resumes it, or a
        // session that cannot be resumed is replaced through the lost-session path above.
        await threads.addMessage({
          threadId: thread.id,
          role: 'system',
          author: 'system',
          text: t(outcome.crashed ? 'turn.retryCrash' : 'turn.retryCut'),
          props: { kind: 'retryCut' },
          turnId: turn.id,
        });
        streamed = '';
        shown = 0;
        restart = true;
        spent += outcome.costUsd ?? 0;
        outcome = await run([lastPrompt, ...handedSteers].join('\n\n'));
      }
      // The account is spent, signed out or out of credit: the next backup account that is not
      // resting carries the same request on, in the same session (the accounts share the machine's
      // sessions). Never after the turn changed something: that would be done twice.
      const tried = new Set<string | null>([account ?? ownAccount]);
      while (
        !outcome.ok &&
        backupAccounts.length &&
        (outcome.kind === 'limit' || outcome.kind === 'auth' || outcome.billing === true) &&
        !acted &&
        !controller.signal.aborted
      ) {
        const spentAccount = account ?? ownAccount;
        if (spentAccount)
          this.rest(spentAccount, outcome.kind === 'limit' ? (outcome.resetsAt ?? null) : null);
        const next = [ownAccount, ...backupAccounts].find(
          (id): id is string => !!id && !tried.has(id) && !this.resting(id),
        );
        if (!next) break;
        // The bot's own sign-in expired: the account status must say so, though a backup carries on.
        if (outcome.kind === 'auth' && !account) for (const hook of this.signedOutHooks) hook(bot.id);
        tried.add(next);
        await threads.addMessage({
          threadId: thread.id,
          role: 'system',
          author: 'system',
          text: t(
            outcome.kind === 'limit'
              ? 'turn.backupAccount'
              : outcome.kind === 'auth'
                ? 'turn.backupAccountAuth'
                : 'turn.backupAccountBilling',
            {
              from: spentAccount ? await this.accountName(spentAccount, t) : t('account.main'),
              to: await this.accountName(next, t),
            },
          ),
          props: { kind: 'backupAccount' },
          turnId: turn.id,
        });
        account = next === ownAccount ? undefined : next;
        streamed = '';
        shown = 0;
        restart = true;
        spent += outcome.costUsd ?? 0;
        outcome = await run([lastPrompt, ...handedSteers].join('\n\n'));
        if (!outcome.ok && outcome.kind === 'lostSession') {
          // The session could not be taken over on this account: a new one carries on.
          session = null;
          await saveSession(null);
          spent += outcome.costUsd ?? 0;
          outcome = await run(await settle(await handoff(), false));
          if (!outcome.ok && outcome.kind === 'lostSession') outcome = { ...outcome, kind: 'engine' };
        }
      }
      const backup = settings.backupModel;
      // A turn that already changed something is never run again from the start: the backup would
      // repeat what was done (a sent mail, a written file). It ends with its error instead. A spent
      // limit, a model that is down, gone or refusing and a sign-in that no longer works all leave the backup
      // to it.
      const blocked =
        !outcome.ok &&
        (outcome.kind === 'limit' ||
          outcome.kind === 'auth' ||
          outcome.transient === true ||
          outcome.billing === true ||
          outcome.modelGone === true ||
          outcome.refused === true) &&
        !acted;
      // The sign-in is expired whoever carries the turn next: the account status must say so.
      // Not when a backup account's sign-in failed last: the status is that of the bot's own account.
      if (!outcome.ok && outcome.kind === 'auth' && !account)
        for (const hook of this.signedOutHooks) hook(bot.id);
      if (!outcome.ok && blocked && backup && backup !== model && !controller.signal.aborted) {
        // The usage limit is spent: the backup model carries this turn with the recent exchange, so
        // the work goes on instead of waiting for the limit to lift. The thread keeps its own session.
        await threads.addMessage({
          threadId: thread.id,
          role: 'system',
          author: 'system',
          text: t(
            outcome.kind === 'limit'
              ? 'turn.backupModel'
              : outcome.kind === 'auth'
                ? 'turn.backupAuth'
                : outcome.billing
                  ? 'turn.backupBilling'
                  : outcome.modelGone
                    ? 'turn.backupGone'
                    : outcome.refused
                      ? 'turn.backupRefused'
                      : 'turn.backupBusy',
            { model: backup },
          ),
          props: { kind: 'backupModel' },
          turnId: turn.id,
        });
        await this.ctx.db
          .update(schema.turns)
          .set({ engine: 'pi', model: backup })
          .where(eq(schema.turns.id, turn.id));
        streamed = '';
        shown = 0;
        restart = true;
        spent += outcome.costUsd ?? 0;
        outcome = await run(await handoff(), backup);
        outcome.sessionId = null;
      }
    } finally {
      watchdog.stop();
      // Whatever the file tools changed is written down, also when the turn failed or was stopped.
      await files
        .finish()
        .catch((err: unknown) => console.warn(`Could not journal a turn's files: ${String(err)}`));
      if (steps.length)
        await this.ctx.db
          .update(schema.turns)
          .set({ steps })
          .where(eq(schema.turns.id, turn.id))
          .catch((err: unknown) => console.warn(`Could not keep a turn's steps: ${String(err)}`));
    }
    if (controller.signal.reason === PAUSED && !outcome.ok && outcome.kind === 'interrupted') {
      outcome = { ...outcome, message: t('turn.botPaused'), paused: true };
    }
    if (controller.signal.reason === ARCHIVED && !outcome.ok && outcome.kind === 'interrupted') {
      outcome = { ...outcome, message: t('turn.botArchived'), archived: true };
    }
    if (controller.signal.reason === SHUTDOWN && !outcome.ok && outcome.kind === 'interrupted') {
      outcome = { ...outcome, message: t('turn.serverRestarted'), restarted: true };
    }
    if (watchdog.stalled && !outcome.ok && outcome.kind === 'interrupted') {
      outcome = { ...outcome, kind: 'stalled', message: stallText(watchdog.stalled, t) };
    }
    // Set from the engine's callback, which the compiler does not follow.
    const loop = looped as { tool: string; count: number } | null;
    if (loop && !outcome.ok && outcome.kind === 'interrupted') {
      const tool = loop.tool.split('__').at(-1) || loop.tool;
      outcome = { ...outcome, kind: 'stalled', message: t('turn.looped', { tool, count: loop.count }) };
    }
    if (!outcome.ok && !outcome.text && streamed) outcome.text = streamed;
    if (spent) outcome = { ...outcome, costUsd: (outcome.costUsd ?? 0) + spent };
    if (!outcome.ok && outcome.spendLimit) {
      outcome = {
        ...outcome,
        message: t('turn.turnSpendLimit', { limit: (bot.turnLimitUsd ?? 0).toFixed(2) }),
      };
    }
    // An answer that carries the private token is a wire too (the turn is over, so nothing is
    // refused); `finish` takes the token out of it either way.
    if (!tripped && carriesToken(canaryToken, outcome.text)) await trip({ wire: 'prompt' }, 'reply');
    await tripping;
    const alarm = tripped as { hit: CanaryHit; tool: string } | null;
    if (alarm && !outcome.ok && outcome.kind === 'interrupted') {
      outcome = { ...outcome, message: t('turn.canaryStopped') };
    }
    await this.finish(turn, outcome, { acted });
    // The work this conversation handed to other bots stops with it. Not waited for: it waits for
    // this very turn to end.
    if (alarm) {
      void this.services.jobs
        .stopFrom(thread.id)
        .catch((err: unknown) => console.warn(`Could not stop handed-over work: ${String(err)}`));
    }
  }

  /** `acted`: a step that changes something (not a read) was let through during the turn. */
  private async finish(turn: TurnRow, outcome: TurnOutcome, o: { acted?: boolean } = {}) {
    const { threads } = this.services;
    const t = await this.services.settings.translator();
    const kind = (await threads.row(turn.threadId)).kind;
    // A private token never reaches a stored message, a chat app or a hook, whatever the reply was.
    outcome = outcome.ok
      ? { ...outcome, text: scrubCanary(outcome.text) }
      : { ...outcome, text: scrubCanary(outcome.text), message: scrubCanary(outcome.message) };
    // The engine words an abort its own way; a stop the person asked for is worded as theirs.
    if (this.stoppedByPerson.delete(turn.id) && !outcome.ok && outcome.kind === 'interrupted') {
      outcome = { ...outcome, message: t('turn.stoppedByUser'), byPerson: true };
    }
    // Cut short by the server's stop: it goes on by itself once the server is back, if it can.
    if (!outcome.ok && outcome.kind === 'interrupted' && outcome.restarted && (await this.resumable(turn))) {
      outcome = { ...outcome, resume: true };
    }
    // A gap a stopped turn flagged goes with it: what it saw before it was cut off is not trusted.
    if (!outcome.ok && outcome.kind === 'interrupted') {
      await this.services.memoryFlags
        .dropForTurn(turn.id)
        .catch((err: unknown) => console.warn(`Dropping a stopped turn's flags failed: ${String(err)}`));
    }
    // The silent reply on the last line, under what the bot wrote, is never shown. To a routine's
    // run it means there is nothing to report; in a conversation the person reads, such a run leaves
    // nothing, as a run that wrote only the silent reply does.
    if (outcome.ok && endsSilent(outcome.text)) {
      // A follow-up the bot finds nothing new to say about leaves nothing either.
      // A routine's run there keeps what the bot wrote above it on the run's line, closed, for the
      // person who wants to see why nothing came.
      outcome =
        (turn.source === 'routine' || turn.source === 'followup') && kind === 'user'
          ? {
              ...outcome,
              text: SILENT_REPLY,
              ...(turn.source === 'routine' && { quietNote: withoutSilentEnd(outcome.text) }),
            }
          : {
              ...outcome,
              text: withoutSilentEnd(outcome.text),
              ...(turn.source === 'routine' && { quiet: true }),
            };
    }
    if (outcome.sessionId) {
      if (kind === 'room') await this.services.rooms.setSession(turn.threadId, turn.botId, outcome.sessionId);
      else await threads.setSession(turn.threadId, outcome.sessionId);
    }
    // Bot-to-bot exchanges run on their own; the person hears of the ones that reach them. A
    // routine's report is heard from the main conversation it is copied to.
    const heard = kind !== 'bot' && kind !== 'rehearsal';
    if (outcome.text.trim() && !isSilentReply(outcome.text)) {
      // A reply written after reading outside text says so, for whoever reads it later.
      const [read] = await this.ctx.db
        .select({ outside: schema.turns.outside })
        .from(schema.turns)
        .where(eq(schema.turns.id, turn.id));
      // A routine's run in the person's own conversation says whose it is: chat apps send it as a
      // routine's report, headed with its name, and not at all when the person turned those off.
      const [inMain] =
        turn.routineRunId && kind === 'user'
          ? await this.ctx.db
              .select({ name: schema.routines.name })
              .from(schema.routineRuns)
              .innerJoin(schema.routines, eq(schema.routines.id, schema.routineRuns.routineId))
              .where(eq(schema.routineRuns.id, turn.routineRunId))
          : [];
      await threads.addMessage({
        threadId: turn.threadId,
        role: 'assistant',
        author: `bot:${turn.botId}`,
        text: outcome.text,
        turnId: turn.id,
        props: {
          ...(outcome.ok ? {} : { partial: true }),
          ...(read?.outside ? { outside: read.outside } : {}),
          // Something the bot kept track of came up: it reaches the person in their chat apps too.
          ...(turn.source === 'followup' ? { followUp: true } : {}),
          ...(inMain && {
            routineInMain: true,
            routineRunId: turn.routineRunId,
            routineName: inMain.name,
          }),
        },
      });
      if (heard && outcome.ok && kind !== 'routine') {
        this.ctx.bus.notice({
          kind: 'reply',
          botId: turn.botId,
          threadId: turn.threadId,
          text: truncate(outcome.text.trim(), 200),
        });
      }
    }
    if (outcome.ok && !outcome.text.trim() && turn.source === 'user') {
      // Without a word, a finished turn looks like one that never ran.
      await threads.addMessage({
        threadId: turn.threadId,
        role: 'system',
        author: 'system',
        text: t('turn.noReply'),
        props: { kind: 'noReply' },
        turnId: turn.id,
      });
    }
    if (!outcome.ok) {
      // A person's message stopped by Claude's usage limit tries again once the limit resets.
      const retryAt =
        outcome.kind === 'limit' &&
        !outcome.provider &&
        outcome.resetsAt &&
        turn.source === 'user' &&
        // Sending the request again would repeat what the turn already did (a sent mail, a
        // written file); the person says what is left instead.
        !o.acted &&
        !this.retried.has(turn.id)
          ? new Date(outcome.resetsAt.getTime() + LIMIT_RETRY_DELAY_MS)
          : null;
      const text =
        outcome.kind === 'auth'
          ? t('turn.noClaudeLogin')
          : outcome.kind === 'limit'
            ? outcome.provider
              ? readableError(outcome.message)
              : await this.limitText(outcome.resetsAt ?? null)
            : outcome.kind === 'interrupted'
              ? outcome.paused
                ? t('turn.botPaused')
                : outcome.archived
                  ? t('turn.botArchived')
                  : outcome.restarted
                    ? t(outcome.resume ? 'turn.resumeAfterRestart' : 'turn.interruptedByRestart')
                    : t('turn.stopped')
              : outcome.kind === 'stalled'
                ? outcome.message
                : outcome.spendLimit
                  ? outcome.message
                  : contextFull(outcome)
                    ? t('turn.contextFull', { message: readableError(outcome.message) })
                    : t('turn.error', { message: readableError(outcome.message) });
      const { message: note } = await threads.addMessage({
        threadId: turn.threadId,
        role: outcome.kind === 'interrupted' ? 'system' : 'error',
        author: 'system',
        text: retryAt
          ? `${text} ${t('turn.limitRetry')}`
          : outcome.kind === 'limit' && o.acted && turn.source === 'user'
            ? `${text} ${t('turn.limitActed')}`
            : text,
        props: {
          // Only a person's request or a routine's run goes on from its stop note; on other work
          // the note offers nothing.
          ...((outcome.kind !== 'interrupted' || retriable(turn)) && { kind: outcome.kind }),
          ...(outcome.kind === 'interrupted' && outcome.resume && { resume: true }),
          ...(retryAt && { retryAt: retryAt.toISOString() }),
          // Out of steps mid-task: the person can tell it to go on from where it stopped.
          ...(outcome.stepLimit && { stepLimit: true }),
          // Stopped at the bot's limit for one turn: going on is the person's to say.
          ...(outcome.spendLimit && { spendLimit: true }),
        },
        turnId: turn.id,
      });
      if (retryAt) this.scheduleRetry(note.id, turn, retryAt);
      if (heard && outcome.kind !== 'interrupted') {
        this.ctx.bus.notice({
          kind: 'error',
          botId: turn.botId,
          threadId: turn.threadId,
          text: truncate(text, 200),
        });
      }
    }
    await this.ctx.db
      .update(schema.turns)
      .set({
        status: outcome.ok ? 'done' : outcome.kind === 'interrupted' ? 'interrupted' : 'error',
        finishedAt: new Date(),
        error: outcome.ok ? null : outcome.message,
        // A failed turn spent too, and counts toward the monthly limit.
        costUsd: outcome.costUsd ?? null,
      })
      .where(eq(schema.turns.id, turn.id));
    await this.runHooks(turn, outcome);
  }

  /** The reset of the usage window last warned about; one warning per window is enough. */
  private warnedFor: number | null = null;

  /** Says once per usage window, in the conversation that hit it, that the limit is close. */
  /** Whether a Claude account is resting after a limit or a refused sign-in. */
  private resting(id: string): boolean {
    const until = this.accountRests.get(id);
    if (until === undefined) return false;
    if (until > Date.now()) return true;
    this.accountRests.delete(id);
    return false;
  }

  /**
   * Lets an account rest until its limit resets (with the retry's margin), or for an hour when it
   * is not known when it will work again (a refused sign-in, an empty balance).
   */
  private rest(id: string, resetsAt: Date | null) {
    this.accountRests.set(id, resetsAt ? resetsAt.getTime() + LIMIT_RETRY_DELAY_MS : Date.now() + 3_600_000);
  }

  /**
   * The bots reporting to this manager that wait on the person, as a line for the manager's turn:
   * each bot with how many cards and how long the oldest has waited, at most ten bots. Empty when
   * none waits. A step that already has its first yes waits for a second person, not this one.
   */
  private async teamWaiting(managerId: string, person: string, t: T): Promise<string> {
    const viewer = await this.services.access.viewerOf(person);
    const { seen, answerable } = await this.services.access.summaryScope(viewer);
    const [cards, bots] = await Promise.all([
      this.services.approvals.list({ status: 'pending', seen, answerable }),
      this.services.bots.list(),
    ]);
    const team = new Map(bots.filter((b) => reportsTo(b, managerId)).map((b) => [b.id, b.name]));
    const by = new Map<string, { count: number; oldest: number }>();
    for (const c of cards) {
      if (!team.has(c.botId) || (c.needsSecond && c.firstAt)) continue;
      const at = Date.parse(c.createdAt);
      const one = by.get(c.botId) ?? { count: 0, oldest: at };
      by.set(c.botId, { count: one.count + 1, oldest: Math.min(one.oldest, at) });
    }
    if (!by.size) return '';
    const now = Date.now();
    const list = [...by]
      .sort(([, a], [, b]) => a.oldest - b.oldest)
      .slice(0, 10)
      .map(([id, w]) =>
        t('prompt.teamWaitingBot', {
          bot: team.get(id)!,
          count: w.count,
          hours: Math.max(0, Math.round((now - w.oldest) / 3_600_000)),
        }),
      );
    return t('prompt.teamWaiting', { bots: list.join(', ') });
  }

  /** The name the person gave an account, for the line that says which one carries the turn. */
  private async accountName(id: string, t: T): Promise<string> {
    const row = await this.services.accounts.get(id).catch(() => null);
    return row ? this.services.accounts.view(row, t('account.main')).label : id;
  }

  private async warnLimit(turn: TurnRow, info: { used: number | null; resetsAt: Date | null }) {
    const window = info.resetsAt?.getTime() ?? 0;
    if (this.warnedFor === window) return;
    this.warnedFor = window;
    try {
      const t = await this.services.settings.translator();
      const percent = info.used === null ? null : Math.round(info.used * 100);
      const text = percent
        ? t('turn.limitNear', { percent, time: info.resetsAt ? await this.resetClock(info.resetsAt) : '—' })
        : t('turn.limitNearPlain');
      await this.services.threads.addMessage({
        threadId: turn.threadId,
        role: 'system',
        author: 'system',
        text,
        props: { kind: 'limitNear' },
        turnId: turn.id,
      });
    } catch (err) {
      console.warn('limit warning', err);
    }
  }

  /** When the usage window resets, in the person's time zone; the date too when it is not today. */
  private async resetClock(resetsAt: Date): Promise<string> {
    const { timezone } = await this.services.settings.all();
    const locale = await this.services.settings.locale();
    const sameDay = resetsAt.getTime() - Date.now() < 20 * 3_600_000;
    return resetsAt.toLocaleString(INTL_LOCALE[locale], {
      timeZone: timezone,
      ...(sameDay ? { timeStyle: 'short' } : { dateStyle: 'medium', timeStyle: 'short' }),
    });
  }

  /** The usage limit as the person reads it: when it lifts, in their own time zone. */
  private async limitText(resetsAt: Date | null): Promise<string> {
    const t = await this.services.settings.translator();
    if (!resetsAt) return t('turn.limit');
    return t('turn.limitUntil', { time: await this.resetClock(resetsAt) });
  }

  private async runHooks(turn: TurnRow, outcome: TurnOutcome) {
    // What a rehearsal ends with touches nothing outside it: no routine run, report, promise or
    // memory look follows.
    for (const hook of turn.rehearsalId ? this.rehearsalHooks : this.hooks) {
      try {
        await hook(turn, outcome);
      } catch (err) {
        console.error('turn hook', err);
      }
    }
  }

  /** The last state told of each conversation, still being worked out; see `emitState`. */
  private stateChains = new Map<string, Promise<void>>();

  /** The conversations last told they wait on a card, and their bots. */
  private shownWaiting = new Map<string, string>();

  /**
   * Tells its state again to each conversation whose waiting changed with the cards: one shown as
   * waiting whose cards were all answered, and one with a card it was not told of.
   */
  private async restateCards() {
    const pending = await this.ctx.db
      .selectDistinct({ threadId: schema.approvals.threadId, botId: schema.approvals.botId })
      .from(schema.approvals)
      .where(eq(schema.approvals.status, 'pending'));
    const waiting = new Map(pending.map((p) => [p.threadId, p.botId]));
    for (const [threadId, botId] of waiting)
      if (!this.shownWaiting.has(threadId)) this.emitState(threadId, botId);
    for (const [threadId, botId] of this.shownWaiting)
      if (!waiting.has(threadId)) this.emitState(threadId, botId);
  }

  /**
   * Tells the clients what the conversation's bot is doing now, and which turn runs. One
   * conversation's states are worked out one after another: each is read from the database, and a
   * slow read finishing after a later one would otherwise leave a turn that ended shown as running.
   */
  private emitState(threadId: string, botId: string) {
    const before = this.stateChains.get(threadId) ?? Promise.resolve();
    const p = before
      .then(() => this.services.threads.state(threadId))
      .then((state) => {
        const running = [...this.running.values()].find((r) => r.turn.threadId === threadId);
        // A running entry may not be persisted as visible state yet.
        const live = (running || this.folding.has(threadId)) && state === 'idle' ? 'running' : state;
        if (live === 'waiting') this.shownWaiting.set(threadId, botId);
        else this.shownWaiting.delete(threadId);
        this.ctx.bus.turn({
          threadId,
          botId,
          state: live,
          turnId: running?.turn.id ?? null,
          ...(live === 'queued' && this.held.has(threadId) && { held: 'memory' as const }),
        });
      })
      .catch((err) => {
        if (!this.stopped) console.error('turn state', err);
      })
      .finally(() => {
        this.emits.delete(p);
        if (this.stateChains.get(threadId) === p) this.stateChains.delete(threadId);
      });
    this.stateChains.set(threadId, p);
    this.emits.add(p);
  }

  /** What the turn running in the conversation has shown of its reply; null when none runs. */
  liveText(threadId: string): LiveText | null {
    const running = [...this.running.values()].find((r) => r.turn.threadId === threadId);
    if (!running) return null;
    return { turnId: running.turn.id, text: running.live?.() ?? '' };
  }
}
