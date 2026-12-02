import type { AiAccount } from '@leafbot/shared';
import { and, asc, eq, like, or, sql } from 'drizzle-orm';
import type { Ctx } from '../context';
import { schema } from '../db';
import { HttpError, newId } from '../util';
import type { VaultService } from './vault';

export type AccountRow = typeof schema.aiAccounts.$inferSelect;

/** Where the single sign-in of each provider was kept before there could be more than one. */
const LEGACY_CLAUDE = 'secret.claude';
const LEGACY_PLAN = 'secret.oauth.';

/** The id the entry that was there before accounts keeps, so nothing that points at it is lost. */
export const mainAccountId = (provider: string) => `${provider}-main`;

/**
 * Accounts of the AIs the server signs in to, several per provider: each has a name, a sealed
 * secret and a place in the provider's list, and one of them may be the default, which bots that
 * chose no account use. No default means the provider's own fallback (Claude: the machine's
 * login). The accounts belong to the server and are looked after by those who look after it.
 *
 * Secrets are sealed with the vault key exactly as the single entries were, and never leave this
 * service except to the engine that makes the request.
 */
export class AiAccountService {
  constructor(
    private ctx: Ctx,
    private vault: VaultService,
  ) {}

  /**
   * Moves a sign-in kept the old way (one row per provider in the key-value store) into the
   * first account of its provider, marked default, under a fixed id. Safe to run again and at any
   * time: a row restored from an older backup is picked up the next time accounts are read.
   */
  async migrate(): Promise<void> {
    const old = await this.ctx.db
      .select()
      .from(schema.kv)
      .where(or(eq(schema.kv.key, LEGACY_CLAUDE), like(schema.kv.key, `${LEGACY_PLAN}%`)));
    for (const row of old) {
      const provider = row.key === LEGACY_CLAUDE ? 'claude' : row.key.slice(LEGACY_PLAN.length);
      if (!provider || typeof row.value !== 'string') continue;
      await this.ctx.db.transaction(async (tx) => {
        const [hasDefault] = await tx
          .select({ id: schema.aiAccounts.id })
          .from(schema.aiAccounts)
          .where(and(eq(schema.aiAccounts.provider, provider), eq(schema.aiAccounts.isDefault, true)))
          .limit(1);
        await tx
          .insert(schema.aiAccounts)
          .values({
            id: mainAccountId(provider),
            provider,
            label: '',
            secret: String(row.value),
            isDefault: !hasDefault,
          })
          .onConflictDoNothing();
        await tx.delete(schema.kv).where(eq(schema.kv.key, row.key));
      });
    }
  }

  async list(provider?: string): Promise<AccountRow[]> {
    await this.migrate();
    return this.ctx.db
      .select()
      .from(schema.aiAccounts)
      .where(provider ? eq(schema.aiAccounts.provider, provider) : undefined)
      .orderBy(asc(schema.aiAccounts.createdAt), asc(schema.aiAccounts.id));
  }

  async get(id: string): Promise<AccountRow | null> {
    await this.migrate();
    const [row] = await this.ctx.db.select().from(schema.aiAccounts).where(eq(schema.aiAccounts.id, id));
    return row ?? null;
  }

  async defaultOf(provider: string): Promise<AccountRow | null> {
    return (await this.list(provider)).find((r) => r.isDefault) ?? null;
  }

  /**
   * The account a request to `provider` runs on: the one chosen, when it exists and belongs to
   * this provider, otherwise the provider's default. A removed account, or one of another provider
   * (the bot's model changed, a backup or helper model on another provider is called) never
   * stops a request: it goes the default way. Null where the provider has no default.
   */
  async resolve(provider: string, chosen?: string | null): Promise<AccountRow | null> {
    const rows = await this.list(provider);
    return (chosen ? rows.find((r) => r.id === chosen) : undefined) ?? rows.find((r) => r.isDefault) ?? null;
  }

  /** The account a bot chose, as written on the bot; null when it chose none. */
  async chosenBy(botId: string | undefined): Promise<string | null> {
    if (!botId) return null;
    const [bot] = await this.ctx.db
      .select({ account: schema.bots.account })
      .from(schema.bots)
      .where(eq(schema.bots.id, botId));
    return bot?.account ?? null;
  }

  /** The secret in the clear, or null when it cannot be opened (the vault key changed). */
  open(row: AccountRow): string | null {
    try {
      return this.vault.open(row.secret);
    } catch {
      return null;
    }
  }

  /**
   * Saves another account. It becomes the provider's default only when asked to (or, with
   * `firstIsDefault`, when it is the provider's first): adding an account never moves the bots
   * that use the default, so a server on the machine's Claude login stays on it until the
   * person says otherwise.
   */
  async add(
    provider: string,
    label: string,
    secret: string,
    opts: { asDefault?: boolean; firstIsDefault?: boolean } = {},
  ): Promise<AccountRow> {
    const rows = await this.list(provider);
    const id = rows.length ? newId() : mainAccountId(provider);
    const asDefault = !!opts.asDefault || (!!opts.firstIsDefault && !rows.some((r) => r.isDefault));
    const row = await this.ctx.db.transaction(async (tx) => {
      if (asDefault) {
        await tx
          .update(schema.aiAccounts)
          .set({ isDefault: false })
          .where(eq(schema.aiAccounts.provider, provider));
      }
      const [saved] = await tx
        .insert(schema.aiAccounts)
        .values({ id, provider, label, secret: this.vault.seal(secret), isDefault: asDefault })
        .returning();
      return saved!;
    });
    this.ctx.bus.refresh({ scope: 'info' });
    return row;
  }

  /** Puts a new secret on an account, keeping its id, name and place. */
  async replaceSecret(id: string, secret: string): Promise<void> {
    await this.ctx.db
      .update(schema.aiAccounts)
      .set({ secret: this.vault.seal(secret) })
      .where(eq(schema.aiAccounts.id, id));
  }

  async rename(id: string, label: string): Promise<void> {
    const row = await this.need(id);
    await this.ctx.db.update(schema.aiAccounts).set({ label }).where(eq(schema.aiAccounts.id, row.id));
    this.ctx.bus.refresh({ scope: 'info' });
  }

  async makeDefault(id: string): Promise<void> {
    const row = await this.need(id);
    await this.ctx.db.transaction(async (tx) => {
      await tx
        .update(schema.aiAccounts)
        .set({ isDefault: false })
        .where(eq(schema.aiAccounts.provider, row.provider));
      await tx.update(schema.aiAccounts).set({ isDefault: true }).where(eq(schema.aiAccounts.id, id));
    });
    this.ctx.bus.refresh({ scope: 'info' });
  }

  /**
   * Takes an account away. Bots that chose it go the default way from then on. Removing the
   * default leaves the provider without one, never promotes another: that
   * would quietly move every bot on the default to a different plan. With `needDefault` (plans,
   * which have no fallback) that is refused while other accounts remain.
   */
  async remove(id: string, needDefault = false): Promise<AccountRow> {
    const row = await this.need(id);
    if (needDefault && row.isDefault && (await this.list(row.provider)).length > 1) {
      throw new HttpError(409, 'error.accountDefaultFirst');
    }
    await this.ctx.db.transaction(async (tx) => {
      await tx.delete(schema.aiAccounts).where(eq(schema.aiAccounts.id, id));
      // The bots that chose it go the default way, and say so: an account added later under the
      // same id (the provider's first one is always `<provider>-main`) must not take them over.
      await tx.update(schema.bots).set({ account: null }).where(eq(schema.bots.account, id));
      // Nor does it stay in any bot's line of backups.
      await tx
        .update(schema.bots)
        .set({ backupAccounts: sql`${schema.bots.backupAccounts} - ${id}::text` })
        .where(sql`${schema.bots.backupAccounts} ? ${id}::text`);
    });
    this.ctx.bus.refresh({ scope: 'info' });
    return row;
  }

  /**
   * Puts an account back as it was, same id and secret, for a change that is undone (a sign-in
   * that did not work). Does nothing when the id is taken again.
   */
  async restore(row: AccountRow): Promise<void> {
    await this.ctx.db.transaction(async (tx) => {
      const [taken] = row.isDefault
        ? await tx
            .select({ id: schema.aiAccounts.id })
            .from(schema.aiAccounts)
            .where(and(eq(schema.aiAccounts.provider, row.provider), eq(schema.aiAccounts.isDefault, true)))
        : [];
      await tx
        .insert(schema.aiAccounts)
        .values({ ...row, isDefault: row.isDefault && !taken })
        .onConflictDoNothing();
    });
    this.ctx.bus.refresh({ scope: 'info' });
  }

  private async need(id: string): Promise<AccountRow> {
    const row = await this.get(id);
    if (!row) throw new HttpError(404, 'error.accountNotFound');
    return row;
  }

  /** What the app shows of an account: how it signs in and a hint of the secret, never the secret. */
  view(row: AccountRow, mainLabel: string): AiAccount {
    const secret = this.open(row);
    let kind: AiAccount['kind'] = 'plan';
    let hint: string | null = null;
    let baseUrl: string | null | undefined;
    if (row.provider === 'claude') {
      kind = 'token';
      try {
        const c = JSON.parse(secret ?? '') as { kind?: string; value?: string; baseUrl?: string };
        kind = c.kind === 'apiKey' ? 'apiKey' : 'token';
        hint = c.value ? `…${c.value.slice(-4)}` : null;
        baseUrl = c.baseUrl ?? null;
      } catch {
        // A secret that cannot be opened shows no hint.
      }
    } else if (row.provider === 'codex') {
      // A ChatGPT plan signed in by Codex: which plan it is shows by its e-mail.
      try {
        hint = (JSON.parse(secret ?? '') as { email?: string | null }).email ?? null;
      } catch {
        // Nothing to show.
      }
    }
    return {
      id: row.id,
      provider: row.provider,
      label: row.label || mainLabel,
      kind,
      hint,
      ...(baseUrl !== undefined && { baseUrl }),
      isDefault: row.isDefault,
      createdAt: row.createdAt.toISOString(),
    };
  }
}
