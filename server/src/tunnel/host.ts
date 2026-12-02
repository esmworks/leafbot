import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import type { Server } from 'node:http';
import { AccountInvite, type Locale } from '@leafbot/shared';
import { HostPushResult, Id, type HostPush } from '@leafbot/shared/account';
import { withServerPin } from '@leafbot/shared/tunnel';
import { eq } from 'drizzle-orm';
import { schema, type Db } from '../db';
import { HttpError, newId } from '../util';
import { AccountLinks } from './links';
import { TunnelGateway } from './gateway';
import { RTC_RESTARTS_ICE } from './rtc-datachannel';
import { SignalClient, type IngressAnswer, type IngressCall, type RtcFactory } from './signal';
import { TicketChecker } from './ticket';
import { DbTicketStore, forgetEpoch } from './ticket-store';

/** Where this server meets the account service and the relay; each can be set for a test setup. */
export interface AccountHostConfig {
  /** The account service, `https://api.leafbot.app`: claims, host tickets and its keys. */
  issuer: string;
  /** The relay's signalling address, `wss://…/v1/signal`. */
  relayUrl: string;
  /** The Host tunnelled requests carry: the website the web app runs on. */
  webHost: string;
}

/** Where a server meets its account: as configured, or the public service when nothing names one. */
export function accountHostConfig(config: { account?: AccountHostConfig }): AccountHostConfig {
  return (
    config.account ?? {
      issuer: 'https://api.leafbot.app',
      relayUrl: 'wss://signal.leafbot.app/v1/signal',
      webHost: 'www.leafbot.app',
    }
  );
}

/** What the server keeps once it is linked to an account (`kv`, key `account-host`). */
interface Stored {
  hostId: string;
  /** Kept when the link is removed, so linking again (a reinstall) keeps the server's id. */
  linked: boolean;
  credentialId?: string;
  /** The machine token, sealed with the vault key and bound to this server's id. */
  token?: string;
  /** The server's Ed25519 private key (PKCS#8 PEM), sealed the same way. */
  key?: string;
  name?: string;
  linkedAt?: string;
}

export interface Sealer {
  seal(plain: string, bind?: readonly string[]): string;
  open(sealed: string, bind?: readonly string[]): string;
}

export interface AccountHostState {
  linked: boolean;
  hostId: string | null;
  name: string | null;
  /** Whether browsers can reach the server now: the relay has accepted it and its socket is open. */
  running: boolean;
  /** Linked and started, but the relay has not accepted the server yet (starting, or the relay is away). */
  connecting: boolean;
  /** Linked, but this build cannot make WebRTC connections. */
  noWebRtc: boolean;
  /** "Only this network": connections are taken over the local network alone, never through TURN. */
  lanOnly: boolean;
}

const KV_KEY = 'account-host';
/**
 * Whether connections are taken over the local network only. Its own key, so linking or unlinking
 * the server leaves the choice as the owner made it.
 */
const LAN_KEY = 'account-host-lan-only';

/** The message a server signs to redeem an install code; the account service checks these exact bytes. */
export function claimMessage(hostId: string, code: string): Buffer {
  return Buffer.from(`leafbot-claim:${hostId}:${code.toUpperCase().replace(/[\s-]/g, '')}`, 'utf8');
}

/** Install codes are 20 letters and digits, shown in groups of five. */
const CODE = /^[A-Za-z0-9]{5}(-?[A-Za-z0-9]{5}){3}$/;

/**
 * This server's place in a Leaf Bot account. The owner links it once with an install code from the
 * account; the server then holds a machine token for host tickets and its own key, keeps an
 * outgoing socket to the relay, and serves the browsers whose tickets the account signed. Nothing
 * here opens a port.
 */
export class AccountHost {
  private signal: SignalClient | null = null;
  private gateway: TunnelGateway | null = null;
  private fetcher: typeof fetch;
  /** The setting as read when serving started; new connections follow it. */
  private lan = false;
  /** The ticket checker serving now, and the writes of the last one stopped. */
  private checker: TicketChecker | null = null;
  private stopped: Promise<unknown> = Promise.resolve();

  constructor(
    private deps: {
      db: Db;
      vault: Sealer;
      server: Server;
      config: AccountHostConfig;
      /** Makes WebRTC connections; null when this build has no WebRTC library. */
      rtc: RtcFactory | null;
      fetcher?: typeof fetch;
      /** Told when a ticket changed a person's name here. */
      onNameChanged?: () => void;
      /** Someone came over the account for the first time. */
      onJoined?: (userId: string) => void;
      /**
       * Run by the desktop app as its computer's own server: the account is told so when it is
       * linked, so the account's site leaves deleting it to that app.
       */
      desktop?: boolean;
      /** The account no longer knew this server and the link here was let go. */
      onForgotten?: () => void;
      /** Answers calls from the internet that the relay passes on (see `ingressHandler`). */
      onIngress?: (call: IngressCall) => Promise<IngressAnswer>;
      /** The address the relay gives for those calls came or went. */
      onIngressUrl?: (url: string | null) => void;
      /** The server has a public HTTPS address its frames load from (`PUBLIC_FRAMES_FEATURE`). */
      publicFrames?: boolean;
    },
  ) {
    this.fetcher = deps.fetcher ?? ((i, init) => fetch(i, init));
  }

  private async read(): Promise<Stored | null> {
    const [row] = await this.deps.db.select().from(schema.kv).where(eq(schema.kv.key, KV_KEY)).limit(1);
    return (row?.value as Stored | undefined) ?? null;
  }

  private async write(v: Stored) {
    await this.deps.db
      .insert(schema.kv)
      .values({ key: KV_KEY, value: v })
      .onConflictDoUpdate({ target: schema.kv.key, set: { value: v } });
  }

  private async readLan(): Promise<boolean> {
    const [row] = await this.deps.db.select().from(schema.kv).where(eq(schema.kv.key, LAN_KEY)).limit(1);
    return row?.value === true;
  }

  /**
   * Turns "only this network" on or off. Connections already open may run through TURN, so they end
   * with the change and the devices that can still reach this server open new ones.
   */
  async setLanOnly(on: boolean): Promise<AccountHostState> {
    await this.deps.db
      .insert(schema.kv)
      .values({ key: LAN_KEY, value: on })
      .onConflictDoUpdate({ target: schema.kv.key, set: { value: on } });
    if (this.signal) {
      this.stop();
      await this.start();
    }
    return this.state();
  }

  private bind(hostId: string, what: string) {
    return ['account-host', hostId, what];
  }

  async state(): Promise<AccountHostState> {
    const s = await this.read();
    const linked = Boolean(s?.linked);
    return {
      linked,
      hostId: linked ? (s?.hostId ?? null) : null,
      name: linked ? (s?.name ?? null) : null,
      running: Boolean(this.signal?.connected),
      connecting: linked && Boolean(this.signal) && !this.signal?.connected,
      noWebRtc: linked && !this.deps.rtc,
      lanOnly: await this.readLan(),
    };
  }

  /**
   * Redeems an install code: proves this server holds its new key by signing the code, and keeps
   * the machine token the account service answers with. The same server linked again (a reinstall,
   * or after unlinking) keeps its id, so its people keep their access. The account that made the
   * code owns the server there, so it becomes the owner here too: a server removed from one account
   * and added to another would otherwise keep the earlier owner and turn the new one away.
   */
  async link(code: string, name: string): Promise<AccountHostState> {
    const trimmed = code.trim();
    if (!CODE.test(trimmed)) throw new HttpError(400, 'error.installCodeInvalid');
    const before = await this.read();
    const hostId = before?.hostId ?? newId();
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const res = await this.fetcher(`${this.deps.config.issuer}/v1/host/claim`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        code: trimmed,
        hostId,
        publicKey: publicKey.export({ format: 'jwk' }).x,
        signature: sign(null, claimMessage(hostId, trimmed), privateKey).toString('base64url'),
        name: name.trim().slice(0, 80) || 'Leaf Bot',
        ...(this.deps.desktop ? { desktop: true } : {}),
      }),
    }).catch(() => null);
    if (!res) throw new HttpError(502, 'error.accountUnreachable');
    const body = (await res.json().catch(() => null)) as {
      error?: string;
      hostId?: string;
      machineToken?: string;
      credentialId?: string;
      /** The owner's account; an account service from before it said so leaves the owner as it was. */
      ownerId?: unknown;
    } | null;
    if (!res.ok || !body?.machineToken || body.hostId !== hostId) {
      if (body?.error === 'host_taken') throw new HttpError(409, 'error.installCodeOtherAccount');
      if (res.status === 400 || res.status === 404) throw new HttpError(400, 'error.installCodeInvalid');
      if (res.status === 429) throw new HttpError(429, 'error.accountTooManyTries');
      throw new HttpError(502, 'error.accountUnreachable');
    }
    const pem = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
    await this.write({
      hostId,
      linked: true,
      ...(body.credentialId ? { credentialId: body.credentialId } : {}),
      token: this.deps.vault.seal(body.machineToken, this.bind(hostId, 'token')),
      key: this.deps.vault.seal(pem, this.bind(hostId, 'key')),
      name: name.trim().slice(0, 80) || 'Leaf Bot',
      linkedAt: new Date().toISOString(),
    });
    const owner = Id.safeParse(body.ownerId);
    if (owner.success) await new AccountLinks(this.deps.db).linkOwner(owner.data);
    // A new key: connections made under the old one end, and the tunnel starts again with this one.
    this.stop();
    // The account may list this server anew, with its counter back at 0 (see `forgetEpoch`). What the
    // old checker still had to write lands first, so it cannot put the old counter back afterwards.
    await this.stopped;
    await forgetEpoch(this.deps.db, hostId);
    await this.start();
    return this.state();
  }

  /**
   * Forgets the machine token and key here. The server stays listed in the account until its owner
   * removes it there; without the token it can no longer get tickets, so nobody reaches it.
   */
  async unlink(): Promise<AccountHostState> {
    const s = await this.read();
    this.stop();
    if (s) {
      await this.write({ hostId: s.hostId, linked: false });
      await this.stopped;
      await forgetEpoch(this.deps.db, s.hostId);
    }
    return this.state();
  }

  private async secrets(): Promise<{ hostId: string; token: string; key: KeyObject } | null> {
    const s = await this.read();
    if (!s?.linked || !s.token || !s.key) return null;
    return {
      hostId: s.hostId,
      token: this.deps.vault.open(s.token, this.bind(s.hostId, 'token')),
      key: createPrivateKey(this.deps.vault.open(s.key, this.bind(s.hostId, 'key'))),
    };
  }

  /**
   * Asks the account service, with this server's machine token, to do something about its invites.
   * Its refusals become the server's own messages; anything else reads as the service being away.
   */
  private async hostCall(
    path: string,
    init: { method: string; body?: unknown; gone?: 'ok' | 'invite' },
  ): Promise<unknown> {
    const secrets = await this.secrets();
    if (!secrets) throw new HttpError(409, 'error.serverNotLinked');
    const res = await this.fetcher(`${this.deps.config.issuer}${path}`, {
      method: init.method,
      headers: {
        authorization: `Bearer ${secrets.token}`,
        ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    }).catch(() => null);
    if (!res) throw new HttpError(502, 'error.accountUnreachable');
    if (res.status === 204) return null;
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    if (res.ok) return body;
    if (res.status === 429) throw new HttpError(429, 'error.accountTooManyTries');
    // A 404 means the thing asked about is gone only where the caller says so; elsewhere it is a
    // service without these routes.
    if (res.status === 404 && init.gone === 'ok') return null;
    if (res.status === 404 && init.gone === 'invite') throw new HttpError(404, 'error.inviteGone');
    if (body?.error === 'already_member') throw new HttpError(409, 'error.personAlreadyLinked');
    if (body?.error === 'mail_unavailable' || body?.error === 'mail_failed')
      throw new HttpError(503, 'error.inviteMailUnavailable');
    if (res.status === 400) throw new HttpError(400, 'error.accountEmailInvalid');
    throw new HttpError(502, 'error.accountUnreachable');
  }

  /**
   * Invites an address to this server through the account. With `person`, whoever accepts comes in
   * as that person here, with what is theirs.
   */
  async invite(input: {
    email: string;
    role: 'admin' | 'member';
    person?: string;
    lang: Locale;
  }): Promise<{ id: string; expiresAt: number }> {
    const made = (await this.hostCall('/v1/host/invites', {
      method: 'POST',
      body: {
        email: input.email,
        role: input.role,
        ...(input.person ? { person: input.person } : {}),
        lang: input.lang === 'tr' ? 'tr' : 'en',
      },
    })) as { id?: unknown; expiresAt?: unknown } | null;
    if (typeof made?.id !== 'string' || typeof made.expiresAt !== 'number')
      throw new HttpError(502, 'error.accountUnreachable');
    return { id: made.id, expiresAt: made.expiresAt };
  }

  /** The invites waiting to be accepted; none while the server is not linked. */
  async invites(): Promise<AccountInvite[]> {
    if (!(await this.secrets())) return [];
    const body = (await this.hostCall('/v1/host/invites', { method: 'GET' })) as { invites?: unknown } | null;
    return AccountInvite.array()
      .catch([])
      .parse(body?.invites ?? []);
  }

  async revokeInvite(id: string): Promise<void> {
    await this.hostCall(`/v1/host/invites/${encodeURIComponent(id)}`, { method: 'DELETE', gone: 'invite' });
  }

  /**
   * Asks the account service to notify people on their phones. Null when it cannot be asked or does
   * not answer well (not linked, away, a service without this route): the caller then uses its own
   * way, if any. Never throws.
   */
  async push(input: HostPush): Promise<HostPushResult | null> {
    return this.pushCall('POST', input);
  }

  /** Whether the account service has keys to notify phones with; null when it cannot be asked. */
  async pushConfigured(): Promise<boolean | null> {
    return (await this.pushCall('GET'))?.configured ?? null;
  }

  private async pushCall(method: 'GET' | 'POST', input?: HostPush): Promise<HostPushResult | null> {
    try {
      const secrets = await this.secrets();
      if (!secrets) return null;
      const res = await this.fetcher(`${this.deps.config.issuer}/v1/host/push`, {
        method,
        headers: {
          authorization: `Bearer ${secrets.token}`,
          ...(input ? { 'content-type': 'application/json' } : {}),
        },
        ...(input ? { body: JSON.stringify(input) } : {}),
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) return null;
      const parsed = HostPushResult.safeParse(await res.json().catch(() => null));
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }

  /**
   * A one-time code that signs the owner's phone in to their account, shown here as a QR code to the
   * person at the server. It works once, for two minutes. Its link carries this server's id and key,
   * so the phone that scans it learns the key from the screen in front of it, not from the account.
   */
  async phoneCode(): Promise<{ code: string; expiresAt: number; url: string }> {
    const made = (await this.hostCall('/v1/host/connect-codes', { method: 'POST' })) as {
      code?: unknown;
      expiresAt?: unknown;
      url?: unknown;
    } | null;
    if (typeof made?.code !== 'string' || typeof made.expiresAt !== 'number' || typeof made.url !== 'string')
      throw new HttpError(502, 'error.accountUnreachable');
    const s = await this.secrets();
    const hkey = s ? createPublicKey(s.key).export({ format: 'jwk' }).x : undefined;
    return {
      code: made.code,
      expiresAt: made.expiresAt,
      url: s && hkey ? withServerPin(made.url, s.hostId, hkey) : made.url,
    };
  }

  /**
   * Gives someone who comes in with an account a new role on the account too, so their next ticket
   * carries it instead of putting the old one back. Someone no longer a member there needs nothing.
   */
  async setMemberRole(accountUserId: string, role: 'admin' | 'member'): Promise<void> {
    // A server no longer linked gets no tickets to put the old role back.
    if (!(await this.secrets())) return;
    await this.hostCall(`/v1/host/members/${encodeURIComponent(accountUserId)}`, {
      method: 'PATCH',
      body: { role },
      gone: 'ok',
    });
  }

  /** Ends someone's access through their account; the server lists them no more there. */
  async removeMember(accountUserId: string): Promise<void> {
    if (!(await this.secrets())) return;
    await this.hostCall(`/v1/host/members/${encodeURIComponent(accountUserId)}`, {
      method: 'DELETE',
      gone: 'ok',
    });
  }

  /** A host ticket from the account service, proving to the relay which server this is. */
  private async hostTicket(token: string): Promise<string> {
    const res = await this.fetcher(`${this.deps.config.issuer}/v1/host/ticket`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      // Said with every ticket too, so a server linked before the account kept it is marked as well.
      body: JSON.stringify(this.deps.desktop ? { desktop: true } : {}),
    });
    // The machine token no longer works: the owner removed this server from the account.
    if (res.status === 401) this.forgotten(token);
    const body = (await res.json().catch(() => null)) as { ticket?: string; epoch?: unknown } | null;
    if (!res.ok || !body?.ticket) throw new Error(`host ticket: ${res.status}`);
    // The account's access counter now: where it is ahead of what this server has seen, an event
    // was missed while the relay socket was down.
    if (typeof body.epoch === 'number' && Number.isInteger(body.epoch) && body.epoch >= 0)
      this.gateway?.syncEpoch(body.epoch);
    return body.ticket;
  }

  private forgetting = false;

  /**
   * Lets the link go once the account no longer knows this server, keeping its id, so the server
   * says it is not linked instead of trying a dead token for good. Linking it again (the desktop
   * app does so by itself for its own server) brings back the same server; nothing here is lost.
   */
  private forgotten(refused: string) {
    if (this.forgetting) return;
    this.forgetting = true;
    // After the relay client's own call has ended: unlinking stops that client.
    setImmediate(() => {
      void (async () => {
        // Only while the refused token is still the one kept: a client left from before the server
        // was linked again may still be asking with the old one.
        if ((await this.secrets())?.token !== refused) return;
        await this.unlink();
        this.deps.onForgotten?.();
      })()
        .catch(() => {})
        .finally(() => {
          this.forgetting = false;
        });
    });
  }

  /** Starts serving browsers when the server is linked and can make WebRTC connections. */
  async start(): Promise<void> {
    if (this.signal || !this.deps.rtc) return;
    const s = await this.secrets();
    if (!s) return;
    const { config } = this.deps;
    this.lan = await this.readLan();
    // The checker before this one may still be writing; this one starts from what it wrote.
    await this.stopped;
    const checker = new TicketChecker({
      issuer: config.issuer,
      hostId: s.hostId,
      fetchJwks: async () => {
        const res = await this.fetcher(`${config.issuer}/.well-known/jwks.json`);
        if (!res.ok) throw new Error(`jwks: ${res.status}`);
        return res.json();
      },
      // Kept in the database, so a restart neither lets a used ticket through nor gives access back.
      store: new DbTicketStore(this.deps.db, s.hostId),
    });
    void checker.loadStore();
    this.checker = checker;
    const links = new AccountLinks(this.deps.db, this.deps.onNameChanged, this.deps.onJoined);
    this.gateway = new TunnelGateway({
      server: this.deps.server,
      checker,
      resolve: (claims) => links.resolve(claims),
      host: config.webHost,
      hostKey: s.key,
      iceRestart: RTC_RESTARTS_ICE,
      publicFrames: this.deps.publicFrames ?? false,
    });
    this.signal = new SignalClient({
      url: config.relayUrl,
      hostTicket: () => this.hostTicket(s.token),
      rtc: this.deps.rtc,
      gateway: this.gateway,
      onAuthEvent: (ev) => this.gateway?.revoke(ev),
      lanOnly: () => this.lan,
      iceRestart: RTC_RESTARTS_ICE,
      ...(this.deps.onIngress && { onIngress: this.deps.onIngress }),
      ...(this.deps.onIngressUrl && { onIngressUrl: this.deps.onIngressUrl }),
    });
    this.signal.start();
  }

  /** Where services on the internet can reach this server through the relay, once it has said so. */
  get ingressUrl(): string | null {
    return this.signal?.ingressUrl ?? null;
  }

  /** A person changed here: their tunnelled connections close now (see `TunnelGateway.dropUser`). */
  dropUser(userId: string, cutOff = true) {
    this.gateway?.dropUser(userId, cutOff);
  }

  stop() {
    this.signal?.stop();
    this.signal = null;
    this.gateway?.close();
    this.gateway = null;
    if (this.checker) this.stopped = this.checker.close();
    this.checker = null;
  }
}
