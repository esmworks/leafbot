/** What `cardsUnderReplies` reads of a conversation row. */
interface Row {
  id: string;
  role: string;
  turnId: string | null;
  props: Record<string, unknown>;
}

const text = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

/**
 * The reply a row goes under, for a card that does not hold its turn: a WhatsApp draft waiting for
 * the person's yes or a mail draft the bot saved. The bot writes on after making it, and its reply
 * is saved only when the turn ends, so in time order the card would sit above the very reply that
 * tells the person about it. A draft made in the conversation the turn runs in names that turn
 * (`afterTurn`); one a routine run made from its own conversation lands in the main one, where the
 * run's report is copied, and names the run (`afterRun`).
 */
export function replyKeyOf(m: Row): string | null {
  const turn = text(m.props.afterTurn);
  if (turn) return `turn:${turn}`;
  const run = text(m.props.afterRun);
  if (run) return `run:${run}`;
  if (m.props.mailDraft && typeof m.props.mailDraft === 'object' && m.turnId) return `turn:${m.turnId}`;
  return null;
}

/** The keys a bot's reply answers to: its turn, and the routine run whose report it is. */
function replyKeys(m: Row): string[] {
  if (m.role !== 'assistant') return [];
  const keys: string[] = [];
  if (m.turnId) keys.push(`turn:${m.turnId}`);
  const run = text(m.props.routineRunId);
  if (run) keys.push(`run:${run}`);
  return keys;
}

/**
 * Moves each such card right under its reply once that reply is saved. Until then, while the reply
 * is still being written, the card stays where it is, the newest row.
 */
export function cardsUnderReplies<T extends Row>(rows: readonly T[]): T[] {
  const lastReply = new Map<string, number>();
  rows.forEach((m, i) => {
    for (const key of replyKeys(m)) lastReply.set(key, i);
  });
  if (!lastReply.size) return rows as T[];
  const under = new Map<number, T[]>();
  const out: T[] = [];
  rows.forEach((m, i) => {
    const key = replyKeyOf(m);
    const at = key ? lastReply.get(key) : undefined;
    if (at !== undefined && at > i) under.set(at, [...(under.get(at) ?? []), m]);
    else out.push(m);
    if (under.has(i)) out.push(...under.get(i)!);
  });
  return under.size ? out : (rows as T[]);
}
