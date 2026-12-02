import {
  AUDIT_ACTIONS,
  AUDIT_KINDS,
  AUDIT_PAGE_SIZE,
  type AuditAction,
  type AuditEntry,
  type AuditKind,
  type AuditPage,
} from '@leafbot/shared';
import { and, desc, eq, inArray, like, or } from 'drizzle-orm';
import type { Ctx } from '../context';
import { schema } from '../db';
import { newId } from '../util';

/** What a line may carry beyond who, what and when: a name, and the names of fields (never values). */
export type AuditDetail = { name?: string | null; fields?: readonly string[] };

const KNOWN = new Set<string>(AUDIT_ACTIONS);

/**
 * The record of who changed what on the server: routines, who a bot is shared with, deletions,
 * people's roles and the server's settings. A line holds the names of the fields that changed and
 * the target's name, never a value, message text, file content or a secret. It shares the table
 * with the history of bot instructions and notes, which this list never shows (their lines have no
 * dotted action).
 */
export class AuditService {
  constructor(private readonly ctx: Ctx) {}

  /** Writes one line; a failure to write is logged and never stops what was being done. */
  async record(
    actor: string | null,
    action: AuditAction,
    targetId: string,
    detail: AuditDetail = {},
  ): Promise<void> {
    try {
      await this.ctx.db.insert(schema.auditLog).values({
        id: newId(),
        actor: actor ?? 'server',
        action,
        targetType: action.slice(0, action.indexOf('.')),
        targetId,
        before: null,
        after: { name: detail.name ?? null, fields: [...(detail.fields ?? [])].slice(0, 40) },
      });
    } catch (err) {
      console.warn(`Could not write the audit log: ${String(err)}`);
    }
  }

  /** Newest first, with a cursor for the older ones; `kind` and `actorId` narrow the list. */
  async list(q: { kind?: AuditKind; actorId?: string; cursor?: string; limit?: number }): Promise<AuditPage> {
    const limit = Math.min(q.limit ?? AUDIT_PAGE_SIZE, 200);
    const t = schema.auditLog;
    // The cursor is how many lines were shown already: the order is the writing order to the microsecond,
    // which a time kept by the millisecond could not resume from.
    const offset = Math.max(0, Number.parseInt(q.cursor ?? '0', 10) || 0);
    const rows = await this.ctx.db
      .select()
      .from(t)
      // Only this record's own lines: those of bot instructions and notes have no dotted action.
      .where(
        and(
          q.kind ? like(t.action, `${q.kind}.%`) : or(...AUDIT_KINDS.map((k) => like(t.action, `${k}.%`))),
          q.actorId ? eq(t.actor, `user:${q.actorId}`) : undefined,
        ),
      )
      .orderBy(desc(t.createdAt), desc(t.id))
      .limit(limit + 1)
      .offset(offset);
    const page = rows.slice(0, limit).filter((r) => KNOWN.has(r.action));
    const ids = [...new Set(page.map((r) => r.actor).filter((a) => a.startsWith('user:')))].map((a) =>
      a.slice(5),
    );
    const people = ids.length
      ? await this.ctx.db
          .select({ id: schema.users.id, name: schema.users.displayName, username: schema.users.username })
          .from(schema.users)
          .where(inArray(schema.users.id, ids))
      : [];
    const names = new Map(people.map((p) => [p.id, p.name || p.username || null]));
    const entries: AuditEntry[] = page.map((r) => {
      const after = (r.after ?? {}) as { name?: string | null; fields?: string[] };
      const actorId = r.actor.startsWith('user:') ? r.actor.slice(5) : null;
      return {
        id: r.id,
        actorId,
        actorName: actorId ? (names.get(actorId) ?? null) : null,
        action: r.action as AuditAction,
        kind: r.targetType as AuditKind,
        targetId: r.targetId,
        targetName: after.name ?? null,
        fields: after.fields ?? [],
        at: r.createdAt.toISOString(),
      };
    });
    return { entries, next: rows.length > limit ? String(offset + limit) : null };
  }
}
