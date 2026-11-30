import { eq, gt, lt } from 'drizzle-orm';
import { schema, type Db } from '../db';

/** What a `TicketChecker` keeps across a restart. */
export interface TicketStore {
  /** The access counter and the ticket ids not yet expired (id → Unix seconds it expires at). */
  load(now: number): Promise<{ epoch: number; seen: Map<string, number> }>;
  /** Remembers an accepted ticket's id until `until`. */
  remember(id: string, until: number): Promise<void>;
  /** Forgets the ids that expired before `now`. */
  prune(now: number): Promise<void>;
  saveEpoch(epoch: number): Promise<void>;
}

const epochKey = (hostId: string) => `tunnel-epoch:${hostId}`;

/** Keeps them in the server's database: the epoch in `kv`, the ticket ids in `tunnel_tickets`. */
export class DbTicketStore implements TicketStore {
  constructor(
    private db: Db,
    private hostId: string,
  ) {}

  async load(now: number) {
    const [row] = await this.db
      .select()
      .from(schema.kv)
      .where(eq(schema.kv.key, epochKey(this.hostId)))
      .limit(1);
    const epoch = (row?.value as { epoch?: unknown } | undefined)?.epoch;
    const rows = await this.db
      .select()
      .from(schema.tunnelTickets)
      .where(gt(schema.tunnelTickets.until, now - 1));
    return {
      epoch: typeof epoch === 'number' && Number.isInteger(epoch) && epoch > 0 ? epoch : 0,
      seen: new Map(rows.map((r) => [r.id, r.until])),
    };
  }

  async remember(id: string, until: number) {
    await this.db
      .insert(schema.tunnelTickets)
      .values({ id, until })
      .onConflictDoUpdate({ target: schema.tunnelTickets.id, set: { until } });
  }

  async prune(now: number) {
    await this.db.delete(schema.tunnelTickets).where(lt(schema.tunnelTickets.until, now));
  }

  async saveEpoch(epoch: number) {
    const value = { epoch };
    await this.db
      .insert(schema.kv)
      .values({ key: epochKey(this.hostId), value })
      .onConflictDoUpdate({ target: schema.kv.key, set: { value } });
  }
}

/**
 * Forgets the access counter kept for `hostId`. The account starts a server it lists anew at 0 (one
 * the owner removed there and linked again under the same id), so a higher counter kept from before
 * would refuse every ticket for good; the server learns the account's counter again from its next
 * ticket of its own. Used ticket ids stay: they are never reused, whatever the counter.
 */
export async function forgetEpoch(db: Db, hostId: string): Promise<void> {
  await db.delete(schema.kv).where(eq(schema.kv.key, epochKey(hostId)));
}
