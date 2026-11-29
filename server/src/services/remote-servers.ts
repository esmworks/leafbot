import { and, asc, eq } from 'drizzle-orm';
import type { Ctx } from '../context';
import { schema } from '../db';
import type { SshLogin } from '../remote/ssh';
import { newId, notFound } from '../util';
import type { VaultService } from './vault';

type Row = typeof schema.remoteServers.$inferSelect;

/** A server as a bot and the page see it: everything but the login's secret. */
export interface RemoteServer {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  hostKey: string;
  auth: 'password' | 'key';
  restricted: boolean;
  installDir: string | null;
  runtime: string | null;
  createdAt: string;
}

/** What a login holds besides the address: one of the two. */
export type RemoteSecret = { password: string } | { privateKey: string; passphrase?: string };

/** The sealed login is bound to its row and address: moved to another row or host, it does not open. */
const binding = (r: { id: string; host: string; port: number; username: string }) => [
  'remote_servers.secret',
  r.id,
  `${r.username}@${r.host}:${r.port}`,
];

const toServer = (r: Row): RemoteServer => ({
  id: r.id,
  name: r.name,
  host: r.host,
  port: r.port,
  username: r.username,
  hostKey: r.hostKey,
  auth: r.auth === 'key' ? 'key' : 'password',
  restricted: r.restricted,
  installDir: r.installDir,
  runtime: r.runtime,
  createdAt: r.createdAt.toISOString(),
});

/**
 * The servers a person gave the desktop app, each with its sealed login (see the table). Every
 * call names the person: one never reaches another's servers.
 */
export class RemoteServerService {
  constructor(
    private ctx: Ctx,
    private vault: VaultService,
  ) {}

  async list(userId: string): Promise<RemoteServer[]> {
    const rows = await this.ctx.db
      .select()
      .from(schema.remoteServers)
      .where(eq(schema.remoteServers.userId, userId))
      .orderBy(asc(schema.remoteServers.createdAt));
    return rows.map(toServer);
  }

  private async row(userId: string, id: string): Promise<Row> {
    const [row] = await this.ctx.db
      .select()
      .from(schema.remoteServers)
      .where(and(eq(schema.remoteServers.id, id), eq(schema.remoteServers.userId, userId)));
    if (!row) throw notFound('remoteServer');
    return row;
  }

  async get(userId: string, id: string): Promise<RemoteServer> {
    return toServer(await this.row(userId, id));
  }

  /** A server by its id or its name, as a bot names it. */
  async find(userId: string, ref: string): Promise<RemoteServer | null> {
    const all = await this.list(userId);
    const wanted = ref.trim().toLowerCase();
    return all.find((s) => s.id === ref) ?? all.find((s) => s.name.toLowerCase() === wanted) ?? null;
  }

  /**
   * Keeps a login the person confirmed. The same address given again replaces the old login and
   * keeps the row, so what is known of the installation there stays.
   */
  async save(
    userId: string,
    input: {
      name: string;
      host: string;
      port: number;
      username: string;
      hostKey: string;
      secret: RemoteSecret;
    },
  ): Promise<RemoteServer> {
    const [old] = await this.ctx.db
      .select()
      .from(schema.remoteServers)
      .where(
        and(
          eq(schema.remoteServers.userId, userId),
          eq(schema.remoteServers.host, input.host),
          eq(schema.remoteServers.port, input.port),
        ),
      );
    const id = old?.id ?? newId();
    const values = {
      name: input.name,
      username: input.username,
      hostKey: input.hostKey,
      auth: 'privateKey' in input.secret ? 'key' : 'password',
      secret: this.vault.seal(JSON.stringify(input.secret), binding({ id, ...input })),
      restricted: false,
      updatedAt: new Date(),
    };
    if (old) {
      await this.ctx.db.update(schema.remoteServers).set(values).where(eq(schema.remoteServers.id, id));
    } else {
      await this.ctx.db
        .insert(schema.remoteServers)
        .values({ id, userId, host: input.host, port: input.port, ...values });
    }
    return this.get(userId, id);
  }

  /** The login, for the SSH connection the server makes; never for a bot or a page. */
  async login(userId: string, id: string): Promise<{ server: RemoteServer; login: SshLogin }> {
    const row = await this.row(userId, id);
    const secret = JSON.parse(this.vault.open(row.secret, binding(row))) as RemoteSecret;
    return {
      server: toServer(row),
      login: { host: row.host, port: row.port, username: row.username, ...secret },
    };
  }

  /** Notes where Leaf Bot was installed there. */
  async installed(userId: string, id: string, at: { dir: string; runtime: string }): Promise<void> {
    await this.row(userId, id);
    await this.ctx.db
      .update(schema.remoteServers)
      .set({ installDir: at.dir, runtime: at.runtime, updatedAt: new Date() })
      .where(eq(schema.remoteServers.id, id));
  }

  /**
   * Replaces the login with the app's own restricted key. The password or key the person typed is
   * gone from this computer afterwards.
   */
  async restrict(
    userId: string,
    id: string,
    to: { username: string; privateKey: string },
  ): Promise<RemoteServer> {
    const row = await this.row(userId, id);
    const secret: RemoteSecret = { privateKey: to.privateKey };
    await this.ctx.db
      .update(schema.remoteServers)
      .set({
        username: to.username,
        auth: 'key',
        secret: this.vault.seal(JSON.stringify(secret), binding({ ...row, username: to.username })),
        restricted: true,
        updatedAt: new Date(),
      })
      .where(eq(schema.remoteServers.id, id));
    return this.get(userId, id);
  }

  async remove(userId: string, id: string): Promise<void> {
    await this.row(userId, id);
    await this.ctx.db.delete(schema.remoteServers).where(eq(schema.remoteServers.id, id));
  }
}
