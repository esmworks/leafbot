import { randomInt } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  questionItems,
  type Approval,
  type Bot,
  type Message,
  type TeamsConnect,
  type TeamsLink,
  type TeamsStatus,
} from '@leafbot/shared';
import { and, desc, eq, like, ne, or } from 'drizzle-orm';
import type { Ctx } from '../context';
import { schema } from '../db';
import type { T } from '../i18n';
import { atLeast } from '../services/access';
import type { Services } from '../services';
import type { VaultService } from '../services/vault';
import { OWNER_ID } from '../users';
import { HttpError, newId, truncate } from '../util';
import { zip } from '../zip';
import { canOpen, cardView, lastWroteVia, messageFiles, parseChoice, SendQueue } from './common';
import { namedBot } from './slack';
import {
  TeamsAuth,
  TeamsConnector,
  TeamsError,
  teamsMentioned,
  teamsParts,
  teamsText,
  type Http,
  type TeamsActivity,
  type TeamsMember,
} from './teams-api';

type Row = typeof schema.channels.$inferSelect;
type Person = typeof schema.teamsPeople.$inferSelect;
type Binding = typeof schema.teamsThreads.$inferSelect;

/** Where Teams delivers the bot's messages; needs no access key, each request is signed. */
export const TEAMS_PATH = '/api/hooks/teams';
/** A link code works this long. */
const CODE_MS = 15 * 60_000;
/** Link codes: ten letters and digits that are not mistaken for each other, so not guessable. */
const CODE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 10;
/** Wrong codes one Teams account may send before it is not listened to for a while. */
const CODE_TRIES = 5;
/** How long a message id is remembered, so one Teams delivers again counts once. */
const SEEN_MS = 10 * 60_000;
/** How long who is in a group or team is kept before Teams is asked again. */
const MEMBERS_MS = 10 * 60_000;

interface Account {
  appId: string;
  tenantId: string;
}

/**
 * Where a message goes: the service Teams named and the conversation; in a personal chat also the
 * person in it.
 */
interface Place {
  serviceUrl: string;
  conversationId: string;
  user?: string;
}

/** Teams shows at most this many buttons on a card; a longer choice is a list with one button. */
const CARD_BUTTONS = 6;

/**
 * The server's Microsoft Teams bot, registered in Azure as a single-tenant bot. Teams delivers what
 * people write to the server's public address, each request signed by the Bot Framework and checked
 * here; replies go out through the Bot Connector. Only the bot's own directory is read. People link
 * their Teams account with a code from the app; a personal chat with the bot is a linked person's
 * own conversation with the bot they last named. In a group chat or a channel thread the bot answers
 * when mentioned, as a team conversation of that place: a linked person writes as themselves,
 * someone with no link as a guest, who only talks with the bot. The bot's step cards come with
 * buttons, answered by linked people as in the app.
 */
export class TeamsChannel {
  private auth: TeamsAuth;
  private sends = new SendQueue();
  private lines = new SendQueue();
  private codes = new Map<string, { userId: string; until: number }>();
  private misses = new Map<string, { count: number; until: number }>();
  private seen = new Map<string, number>();
  private pending = new Set<Promise<void>>();
  private people = new Map<string, { at: number; list: TeamsMember[] }>();
  private turnsSeen = new Set<string>();
  private connector: { key: string; api: TeamsConnector } | null = null;
  private unsubs: (() => void)[] = [];
  private stopped = false;

  constructor(
    private ctx: Ctx,
    private services: Services,
    private vault: VaultService,
    /** How the server reaches Microsoft; tests hand in their own. */
    private http: Http = fetch,
  ) {
    this.auth = new TeamsAuth(ctx.config.teamsOpenId, http);
  }

  start() {
    this.unsubs.push(this.services.threads.onMessage((m) => this.outgoing(m)));
  }

  async stop() {
    this.stopped = true;
    for (const u of this.unsubs) u();
    await this.idle();
    await this.sends.drain();
  }

  /** Waits for the messages being handled (tests, shutdown). */
  async idle() {
    while (this.pending.size) await Promise.allSettled([...this.pending]);
  }

  // The app's side

  /** The relay's address for calls from the internet, while the server is connected to it. */
  private ingressUrl: string | null = null;

  setIngressUrl(url: string | null) {
    this.ingressUrl = url;
  }

  async status(): Promise<TeamsStatus> {
    const row = await this.row();
    const account = row?.account as Partial<Account> | undefined;
    const people = await this.ctx.db
      .select({
        userId: schema.teamsPeople.userId,
        teamsName: schema.teamsPeople.name,
        displayName: schema.users.displayName,
        username: schema.users.username,
      })
      .from(schema.teamsPeople)
      .innerJoin(schema.users, eq(schema.users.id, schema.teamsPeople.userId))
      .orderBy(schema.teamsPeople.createdAt);
    // Its own public address when it has one, else the relay's entry; Teams needs HTTPS either way.
    const base = this.ctx.config.publicUrl ?? this.ingressUrl;
    const unreadable = !!row?.secret && !canOpen(this.vault, row.secret);
    return {
      connected: !!row?.secret && !unreadable,
      appId: account?.appId ?? null,
      tenantId: account?.tenantId ?? null,
      botId: row?.botId ?? null,
      endpoint: base?.startsWith('https://') ? `${base.replace(/\/+$/, '')}${TEAMS_PATH}` : null,
      people: people.map((p) => ({
        userId: p.userId,
        name: p.displayName || p.username || '',
        teamsName: p.teamsName,
      })),
      error: unreadable
        ? (await this.services.settings.translator())('channel.secretUnreadable')
        : (row?.error ?? null),
    };
  }

  /** Saves the bot's registration once Microsoft gives it a token with the secret. */
  async connect(input: TeamsConnect): Promise<TeamsStatus> {
    if (input.botId) await this.services.bots.get(input.botId);
    const api = new TeamsConnector(
      this.ctx.config.teamsLogin,
      input.tenantId,
      input.appId,
      input.secret,
      this.http,
    );
    try {
      await api.bearer();
    } catch (err) {
      if (err instanceof TeamsError) throw new HttpError(400, 'error.teamsRefused', { reason: err.code });
      throw new HttpError(502, 'error.teamsUnreachable');
    }
    const account: Account = { appId: input.appId, tenantId: input.tenantId };
    const values = {
      secret: this.vault.seal(input.secret),
      account: { ...account },
      botId: input.botId,
      error: null,
    };
    const existing = await this.row();
    if (existing) {
      await this.ctx.db.update(schema.channels).set(values).where(eq(schema.channels.id, existing.id));
    } else {
      await this.ctx.db
        .insert(schema.channels)
        .values({ id: newId(), kind: 'teams', userId: OWNER_ID, ...values });
    }
    // Links made in another directory are of other accounts.
    await this.ctx.db.delete(schema.teamsPeople).where(ne(schema.teamsPeople.tenantId, input.tenantId));
    this.connector = null;
    this.changed();
    return this.status();
  }

  async update(patch: { botId: string | null }): Promise<TeamsStatus> {
    const row = await this.row();
    if (!row) throw new HttpError(409, 'error.teamsNotConnected');
    if (patch.botId) await this.services.bots.get(patch.botId);
    await this.ctx.db
      .update(schema.channels)
      .set({ botId: patch.botId })
      .where(eq(schema.channels.id, row.id));
    this.changed();
    return this.status();
  }

  /** Forgets the secret; the registration stays in Azure, and people stay linked. */
  async disconnect(): Promise<void> {
    await this.ctx.db.delete(schema.channels).where(eq(schema.channels.kind, 'teams'));
    this.connector = null;
    this.changed();
  }

  /**
   * The Teams app for the registration, to upload in Teams under Apps → Manage your apps: with it
   * the bot can be added to a team or a group chat, besides a personal chat. Its icons are the app's.
   */
  async appPackage(): Promise<Buffer> {
    const row = await this.row();
    const account = row?.account as Partial<Account> | undefined;
    if (!row?.secret || !account?.appId) throw new HttpError(409, 'error.teamsNotConnected');
    const t = await this.services.settings.translator();
    const icons = this.ctx.config.appDir ?? resolve(import.meta.dirname, '../../../app/public');
    const manifest = {
      $schema: 'https://developer.microsoft.com/json-schemas/teams/v1.17/MicrosoftTeams.schema.json',
      manifestVersion: '1.17',
      // Raised with each change of what the app asks for, so an app uploaded earlier can be updated.
      version: '1.1.0',
      id: account.appId,
      developer: {
        name: 'Leaf Bot',
        websiteUrl: 'https://www.leafbot.app',
        privacyUrl: 'https://www.leafbot.app/privacy',
        termsOfUseUrl: 'https://www.leafbot.app/privacy',
      },
      name: { short: 'Leaf Bot', full: 'Leaf Bot' },
      description: { short: t('teams.appShort'), full: t('teams.appFull') },
      icons: { color: 'color.png', outline: 'outline.png' },
      accentColor: '#2A523B',
      bots: [
        {
          botId: account.appId,
          scopes: ['personal', 'team', 'groupChat'],
          supportsFiles: false,
          isNotificationOnly: false,
        },
      ],
      permissions: ['identity', 'messageTeamMembers'],
      // Resource-specific consent: where the app is added, it receives every message of the channel
      // or group chat, not only those that mention it. That is what lets a routine start on each
      // new message there; the bot still answers only a message that mentions it.
      webApplicationInfo: { id: account.appId, resource: 'https://RscPermission' },
      authorization: {
        permissions: {
          resourceSpecific: [
            { name: 'ChannelMessage.Read.Group', type: 'Application' },
            { name: 'ChatMessage.Read.Chat', type: 'Application' },
          ],
        },
      },
      validDomains: [],
    };
    const now = new Date();
    return zip([
      { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest, null, 2)), modifiedAt: now },
      { name: 'color.png', data: await readFile(join(icons, 'icon-192.png')), modifiedAt: now },
      { name: 'outline.png', data: await readFile(join(icons, 'teams-outline.png')), modifiedAt: now },
    ]);
  }

  /** One person's link, and the code they can link with while one waits. */
  async link(userId: string): Promise<TeamsLink> {
    const row = await this.row();
    const [mine] = await this.ctx.db
      .select()
      .from(schema.teamsPeople)
      .where(eq(schema.teamsPeople.userId, userId))
      .limit(1);
    const waiting = [...this.codes].find(([, c]) => c.userId === userId && c.until > Date.now());
    return {
      available: !!row?.secret,
      linked: mine ? { name: mine.name } : null,
      code: waiting?.[0] ?? null,
      codeUntil: waiting ? new Date(waiting[1].until).toISOString() : null,
    };
  }

  /** A new code for the person to send the Teams bot; an earlier one stops working. */
  async newCode(userId: string): Promise<TeamsLink> {
    if (!(await this.row())?.secret) throw new HttpError(409, 'error.teamsNotConnected');
    for (const [code, c] of this.codes)
      if (c.userId === userId || c.until <= Date.now()) this.codes.delete(code);
    let code: string;
    do
      code = Array.from({ length: CODE_LENGTH }, () => CODE_LETTERS[randomInt(CODE_LETTERS.length)]).join('');
    while (this.codes.has(code));
    this.codes.set(code, { userId, until: Date.now() + CODE_MS });
    return this.link(userId);
  }

  async unlink(userId: string): Promise<TeamsLink> {
    await this.ctx.db.delete(schema.teamsPeople).where(eq(schema.teamsPeople.userId, userId));
    this.changed();
    return this.link(userId);
  }

  // Reading Teams

  /**
   * A request Teams sent to the server's address: the HTTP status to answer with. Only a request
   * the Bot Framework signed for this bot is read; what it carries is handled after the answer, as
   * Teams wants one quickly.
   */
  async receive(authorization: string | undefined, body: unknown): Promise<number> {
    const row = await this.row();
    if (!row?.secret || this.stopped) return 404;
    if (!authorization) return 401;
    const activity = (body && typeof body === 'object' ? body : {}) as TeamsActivity;
    const account = row.account as unknown as Account;
    if (!(await this.auth.check(authorization, activity, account.appId))) return 403;
    const work = this.handle(row, activity).catch((err: unknown) =>
      console.warn('teams message', (err as Error).message),
    );
    this.pending.add(work);
    void work.finally(() => this.pending.delete(work));
    return 200;
  }

  private once(key: string): boolean {
    const now = Date.now();
    for (const [k, at] of this.seen) if (now - at > SEEN_MS) this.seen.delete(k);
    if (this.seen.has(key)) return false;
    this.seen.set(key, now);
    return true;
  }

  private async handle(row: Row, a: TeamsActivity) {
    if (a.type !== 'message' || a.channelId !== 'msteams') return;
    const from = a.from?.id;
    const conversation = a.conversation?.id;
    if (!from || !conversation || !a.serviceUrl || from === a.recipient?.id) return;
    if (a.id && !this.once(`${conversation}:${a.id}`)) return;
    const account = row.account as unknown as Account;
    // A single-tenant bot answers its own directory only.
    const tenant = a.conversation?.tenantId ?? a.channelData?.tenant?.id;
    if (tenant !== account.tenantId) return;
    const t = await this.services.settings.translator();
    const place = placeOf(a);
    const reply = (text: string) => this.say(row, place, text);
    const person = await this.person(from);
    // A press comes without a mention, in a group too.
    if (a.value && typeof a.value === 'object') return this.pressed(row, a, person, t);
    if (!place.user) return this.inGroup(row, a, place, person, t);
    const text = teamsText(a.text);
    const code = /^(?:link|bağla)\s+([A-Za-z0-9]{6,32})$/i.exec(text)?.[1]?.toUpperCase();
    if (code) return this.linked(row, a, code, person, t);
    if (!person) {
      await reply(t('teams.linkFirst'));
      return;
    }
    await this.ctx.db
      .update(schema.teamsPeople)
      .set({ serviceUrl: a.serviceUrl, conversationId: conversation })
      .where(eq(schema.teamsPeople.teamsUserId, person.teamsUserId));
    const named = namedBot(text, await this.reachable(person.userId));
    const botId = named?.bot.id ?? person.botId ?? row.botId;
    const bot = botId ? await this.usable(person.userId, botId) : null;
    if (!bot) {
      await reply(t(botId ? 'slack.notShared' : 'slack.noBot'));
      return;
    }
    await this.ctx.db
      .update(schema.teamsPeople)
      .set({ botId: bot.id })
      .where(eq(schema.teamsPeople.teamsUserId, person.teamsUserId));
    const words = named ? named.rest : text;
    const files = (a.attachments ?? []).filter((f) => f.contentType && f.contentType !== 'text/html');
    if (!words) {
      if (files.length) await reply(t('teams.filesInApp'));
      else if (named) await reply(t('slack.talkingTo', { bot: bot.name }));
      return;
    }
    const thread = await this.services.threads.main(bot.id, person.userId);
    // The person sees the bot is on it while the reply is written.
    void this.post(row, place, { type: 'typing' }).catch(() => {});
    try {
      await this.services.inbox.send(thread.id, {
        text: files.length ? `${words}\n\n${t('teams.filesLeftOut')}` : words,
        clientId: `teams:${conversation}:${a.id ?? newId()}`,
        userId: person.userId,
        props: { via: 'teams' },
      });
    } catch (err) {
      console.warn('teams inbox', (err as Error).message);
      await reply(t('channel.updateFailed'));
    }
  }

  /**
   * A message in a group chat or a channel thread. Only one that mentions the bot is for it (Teams
   * sends no other unless the app may read the whole chat). The place is a team conversation of the
   * bot named, or of the one that answered there last: a linked person writes as themselves, someone
   * with no link as a guest, told once what linking adds.
   */
  private async inGroup(row: Row, a: TeamsActivity, place: Place, person: Person | null, t: T) {
    const me = a.recipient?.id;
    // Every message of the place reaches the routines that follow it, mentioning the bot or not.
    await this.followed(a, place).catch((err: unknown) =>
      console.warn('teams follow', (err as Error).message),
    );
    if (!me || !(a.entities ?? []).some((e) => e.type === 'mention' && e.mentioned?.id === me)) return;
    const from = a.from!.id!;
    const conversation = place.conversationId;
    const reply = (text: string) => this.say(row, place, text);
    const text = teamsText(a.text, me, a.entities);
    // Someone linked whose account may no longer sign in is not answered, not even as a guest.
    if (!person && (await this.linkedAccount(from))) return;
    // A code written in a group is read by everyone there, so it links no one any more.
    const typed = /^(?:link|bağla)\s+([A-Za-z0-9]{6,32})$/i.exec(text)?.[1]?.toUpperCase();
    if (typed) {
      this.codes.delete(typed);
      return reply(t('teams.codeInGroup'));
    }
    const author = truncate((a.from?.name ?? '').trim(), 200) || from;
    const asUser = person?.userId ?? row.userId;
    // A linked person may name any bot they reach; someone with no link talks only with the bot
    // chosen for Teams, as a bot shared with a few people is not theirs to pick.
    const named = person ? namedBot(text, await this.reachable(person.userId)) : null;
    const bound = person
      ? await this.binding(conversation, named?.bot.id)
      : row.botId
        ? await this.binding(conversation, row.botId)
        : null;
    const botId = bound?.botId ?? named?.bot.id ?? row.botId;
    if (!botId) return reply(t('slack.noBot'));
    const bot = await this.usable(asUser, botId);
    if (!bot) return reply(t('slack.notShared'));
    // What a bot shared with nobody does is its owner's alone; a group is not that place.
    if (!(await this.services.access.sharedWithAnyone(bot))) {
      return reply(t('slack.botPrivate', { bot: bot.name }));
    }
    const words = named ? named.rest : text;
    const files = (a.attachments ?? []).filter((f) => f.contentType && f.contentType !== 'text/html');
    if (!words) {
      if (files.length) await reply(t('teams.filesInApp'));
      else if (named) await reply(t('slack.talkingTo', { bot: bot.name }));
      return;
    }
    const teamId = a.channelData?.team?.id ?? null;
    const placeName = nameOf(a);
    let threadId: string;
    if (bound) {
      threadId = bound.threadId;
      if (
        bound.serviceUrl !== place.serviceUrl ||
        bound.teamId !== teamId ||
        (placeName && bound.name !== placeName)
      )
        await this.ctx.db
          .update(schema.teamsThreads)
          .set({ serviceUrl: place.serviceUrl, teamId, ...(placeName && { name: placeName }) })
          .where(eq(schema.teamsThreads.threadId, threadId));
    } else {
      const thread = await this.services.threads.create(bot.id, {
        kind: 'team',
        userId: null,
        title: truncate(words.replace(/\s+/g, ' '), 60) || bot.name,
      });
      threadId = thread.id;
      const inserted = await this.ctx.db
        .insert(schema.teamsThreads)
        .values({
          threadId,
          botId: bot.id,
          conversationId: conversation,
          serviceUrl: place.serviceUrl,
          teamId,
          name: placeName,
        })
        .onConflictDoNothing()
        .returning();
      // Two first mentions at once: the conversation made first is the place's, and this one goes
      // there too.
      if (!inserted.length) {
        await this.services.threads.remove(threadId).catch(() => {});
        const first = await this.binding(conversation, bot.id);
        if (!first) return;
        threadId = first.threadId;
      }
    }
    if (!person) {
      const [first] = await this.ctx.db
        .insert(schema.teamsGuests)
        .values({ teamsUserId: from })
        .onConflictDoNothing()
        .returning();
      if (first) await reply(t('teams.guestNote', { name: author }));
    }
    const busy = (await this.services.threads.state(threadId)) !== 'idle';
    void this.post(row, place, { type: 'typing' }).catch(() => {});
    try {
      await this.services.inbox.send(threadId, {
        text: files.length ? `${words}\n\n${t('teams.filesLeftOut')}` : words,
        clientId: `teams:${conversation}:${a.id ?? newId()}`,
        userId: asUser,
        ...(!person && { author, guest: true }),
        // Words of someone else than who asked wait their turn: they answer no card of theirs.
        answers: !busy || (await this.askerIn(threadId))?.id === from,
        props: { via: 'teams', teams: { author: from, name: author } },
      });
    } catch (err) {
      console.warn('teams inbox', (err as Error).message);
      await reply(t('channel.updateFailed'));
    }
  }

  /**
   * A message in a place a routine follows: a new post in a channel, or a message in a group chat.
   * A reply inside a channel thread (its root is another message) does not count, nor does anything
   * with no text. The bot's own words never get here (see `handle`), and Teams sends none of other
   * bots'.
   */
  private async followed(a: TeamsActivity, place: Place) {
    const place0 = followedPlace(place.conversationId);
    const root = /;messageid=([^;]+)/.exec(place.conversationId)?.[1];
    if (root && root !== a.id) return;
    if (!a.id || !(await this.services.routines.followsTeams(place0))) return;
    const text = teamsText(a.text, a.recipient?.id, a.entities);
    if (!text) return;
    const from = truncate((a.from?.name ?? '').trim(), 200) || a.from!.id!;
    await this.services.routines.runFromTeamsMessage({
      place: place0,
      serviceUrl: place.serviceUrl,
      teamId: a.channelData?.team?.id ?? null,
      id: a.id,
      from,
      text,
    });
  }

  /**
   * The Teams place this team conversation is in, as a routine can follow it: a channel's id
   * (without the thread) or a group chat's. Null when it is not a Teams conversation.
   */
  async placeOf(threadId: string): Promise<{ id: string; name: string } | null> {
    const [bound] = await this.ctx.db
      .select({ conversationId: schema.teamsThreads.conversationId, name: schema.teamsThreads.name })
      .from(schema.teamsThreads)
      .where(eq(schema.teamsThreads.threadId, threadId))
      .limit(1);
    return bound ? { id: followedPlace(bound.conversationId), name: bound.name } : null;
  }

  /**
   * Who is in a channel or group chat, kept a while; `fresh` asks Teams again. Asked by the place's
   * own conversation, not its team: a private or shared channel has fewer people than the team.
   */
  private async membersOf(row: Row, serviceUrl: string, of: string, fresh = false): Promise<TeamsMember[]> {
    const key = `${serviceUrl}|${of}`;
    const kept = this.people.get(key);
    if (!fresh && kept && Date.now() - kept.at < MEMBERS_MS) return kept.list;
    const list = await this.api(row).members(serviceUrl, of);
    this.people.set(key, { at: Date.now(), list });
    return list;
  }

  /**
   * Whether a person may have a routine follow a Teams place: they are linked to Teams and may
   * sign in, the bot has been mentioned in that place (it is how the place is known, since Teams
   * lists no channels without Microsoft Graph), and they are in it. Asked of Teams at once with
   * `fresh`, so a saved routine is never built on a stale list of members.
   */
  async follows(
    userId: string,
    place: string,
    opts: { fresh?: boolean } = {},
  ): Promise<
    { result: 'yes'; name: string } | { result: 'no' | 'notLinked' | 'noPlace' | 'off'; name?: undefined }
  > {
    const row = await this.row();
    if (!row?.secret) return { result: 'off' };
    const [who] = await this.ctx.db
      .select()
      .from(schema.teamsPeople)
      .where(eq(schema.teamsPeople.userId, userId))
      .limit(1);
    const linked = who && (await this.person(who.teamsUserId));
    if (!linked) return { result: 'notLinked' };
    const bindings = await this.ctx.db
      .select()
      .from(schema.teamsThreads)
      .where(
        or(
          eq(schema.teamsThreads.conversationId, place),
          like(schema.teamsThreads.conversationId, `${place};messageid=%`),
        ),
      )
      .orderBy(desc(schema.teamsThreads.createdAt));
    const known = bindings.find((b) => followedPlace(b.conversationId) === place);
    if (!known) return { result: 'noPlace' };
    const members = await this.membersOf(row, known.serviceUrl, place, opts.fresh).catch(() => null);
    if (!members?.some((m) => m.id === linked.teamsUserId)) return { result: 'no' };
    return { result: 'yes', name: bindings.find((b) => b.name)?.name ?? '' };
  }

  /**
   * Whether a routine's person still counts for a message that arrived: linked, may sign in, and
   * in the place. Teams not telling who is there counts as no.
   */
  async stillFollows(
    userId: string,
    e: { place: string; serviceUrl: string; teamId: string | null },
  ): Promise<boolean> {
    const row = await this.row();
    if (!row?.secret) return false;
    const [who] = await this.ctx.db
      .select()
      .from(schema.teamsPeople)
      .where(eq(schema.teamsPeople.userId, userId))
      .limit(1);
    const linked = who && (await this.person(who.teamsUserId));
    if (!linked) return false;
    const members = await this.membersOf(row, e.serviceUrl, e.place);
    return members.some((m) => m.id === linked.teamsUserId);
  }

  /**
   * The team conversation of a group chat or channel thread: the named bot's, or with no name the
   * one that answered there last.
   */
  private async binding(conversationId: string, botId?: string): Promise<Binding | null> {
    const [row] = await this.ctx.db
      .select()
      .from(schema.teamsThreads)
      .innerJoin(schema.threads, eq(schema.threads.id, schema.teamsThreads.threadId))
      .where(
        botId
          ? and(eq(schema.teamsThreads.conversationId, conversationId), eq(schema.teamsThreads.botId, botId))
          : eq(schema.teamsThreads.conversationId, conversationId),
      )
      .orderBy(desc(schema.threads.updatedAt))
      .limit(1);
    return row?.teams_threads ?? null;
  }

  /** Whether a team conversation is a Teams group chat or channel thread. */
  async isTeamThread(threadId: string): Promise<boolean> {
    const [bound] = await this.ctx.db
      .select({ id: schema.teamsThreads.threadId })
      .from(schema.teamsThreads)
      .where(eq(schema.teamsThreads.threadId, threadId))
      .limit(1);
    return !!bound;
  }

  /** Who wrote the last words from Teams in a team conversation (of a turn, with `turnId`). */
  private async askerIn(threadId: string, turnId?: string | null): Promise<TeamsMember | null> {
    const [last] = await this.ctx.db
      .select({ props: schema.messages.props })
      .from(schema.messages)
      .where(
        and(
          eq(schema.messages.threadId, threadId),
          eq(schema.messages.role, 'user'),
          ...(turnId ? [eq(schema.messages.turnId, turnId)] : []),
        ),
      )
      .orderBy(desc(schema.messages.createdAt))
      .limit(1);
    const who = (last?.props as { teams?: { author?: unknown; name?: unknown } } | undefined)?.teams;
    return typeof who?.author === 'string' && typeof who.name === 'string'
      ? { id: who.author, name: who.name }
      : null;
  }

  /** Whether this is the first message of the turn sent to Teams; the last turns are remembered. */
  private firstOfTurn(turnId: string): boolean {
    if (this.turnsSeen.has(turnId)) return false;
    this.turnsSeen.add(turnId);
    if (this.turnsSeen.size > 500) this.turnsSeen.delete(this.turnsSeen.values().next().value!);
    return true;
  }

  /**
   * A reply part with `@Name` of people in the group made Teams mentions, and the asker mentioned
   * when given. Who is in it is asked of Teams only when the part names someone, and kept a while;
   * when Teams does not tell, the names stay plain.
   */
  private async mentioning(row: Row, group: Binding, text: string, asker?: TeamsMember) {
    let people: TeamsMember[] = [];
    if (text.includes('@')) {
      const of = followedPlace(group.conversationId);
      const kept = this.people.get(`${group.serviceUrl}|${of}`);
      people = await this.membersOf(row, group.serviceUrl, of).catch(() => kept?.list ?? []);
    }
    return teamsMentioned(text, people, asker);
  }

  /** `link <code>` in a personal chat: the Teams account becomes the person's whose code it is. */
  private async linked(row: Row, a: TeamsActivity, code: string, person: Person | null, t: T) {
    const from = a.from!.id!;
    const reply = (text: string) => this.say(row, placeOf(a), text);
    const now = Date.now();
    const missed = this.misses.get(from);
    if (missed && missed.until > now && missed.count >= CODE_TRIES) {
      await reply(t('slack.tooManyCodes'));
      return;
    }
    const waiting = this.codes.get(code);
    if (!waiting || waiting.until <= now) {
      const count = missed && missed.until > now ? missed.count + 1 : 1;
      this.misses.set(from, { count, until: now + CODE_MS });
      await reply(t('slack.badCode'));
      return;
    }
    this.codes.delete(code);
    const account = row.account as unknown as Account;
    const name = truncate((a.from?.name ?? '').trim(), 200) || from;
    // One Teams account for one person: a link of either before is replaced.
    await this.ctx.db.delete(schema.teamsPeople).where(eq(schema.teamsPeople.userId, waiting.userId));
    if (person) await this.ctx.db.delete(schema.teamsPeople).where(eq(schema.teamsPeople.teamsUserId, from));
    await this.ctx.db.insert(schema.teamsPeople).values({
      teamsUserId: from,
      tenantId: account.tenantId,
      userId: waiting.userId,
      name,
      serviceUrl: a.serviceUrl!,
      conversationId: a.conversation!.id!,
    });
    await reply(t('slack.linked', { name }));
    this.changed();
  }

  /** A button of a step card: answered as the linked person, as in the app. */
  private async pressed(row: Row, a: TeamsActivity, person: Person | null, t: T) {
    const place = placeOf(a);
    const reply = (text: string) => this.say(row, place, text);
    const data = (a.value as { choice?: unknown }).choice;
    const choice = typeof data === 'string' ? parseChoice(data) : null;
    if (!choice) return;
    if (!person) return reply(t(place.user ? 'teams.linkFirst' : 'teams.linkInPersonal'));
    const card = await this.services.approvals.get(choice.approvalId).catch(() => null);
    if (!card || card.status !== 'pending') return reply(t('channel.cardClosed'));
    const thread = await this.services.threads.row(card.threadId).catch(() => null);
    // A card of someone else's own conversation is not answered from Teams by another account.
    if (!thread || (thread.userId && thread.userId !== person.userId)) return reply(t('slack.cardNotYours'));
    let result: string;
    try {
      if (choice.kind === 'a') {
        const allow = choice.value !== 'n';
        const after = await this.services.approvals.answer(
          card.id,
          { decision: allow ? 'allow' : 'deny', remember: choice.value === 'r' },
          person.userId,
        );
        // The first yes of a step that needs two people leaves it waiting for the second.
        result = t(
          !allow
            ? 'channel.denied'
            : after.status === 'pending'
              ? 'channel.waitingSecond'
              : 'channel.allowed',
        );
      } else {
        const option = card.kind === 'question' ? this.option(card, Number(choice.value)) : null;
        if (option === null) return reply(t('channel.cardClosed'));
        await this.services.approvals.answer(
          card.id,
          { decision: 'allow', answer: option, remember: false },
          person.userId,
        );
        result = option;
      }
    } catch (err) {
      if (err instanceof HttpError && err.status === 409) return reply(t('channel.cardClosed'));
      if (err instanceof HttpError && err.status === 403) return reply(t('slack.cardNotYours'));
      throw err;
    }
    await reply(t('slack.answered', { result: truncate(result, 190), name: person.name }));
  }

  /** The choice a button stands for, on a one-question card. */
  private option(card: Approval, i: number): string | null {
    const { items } = questionItems(card);
    return items.length === 1 ? (items[0]!.options[i] ?? null) : null;
  }

  // Writing to Teams

  /** A new message here that belongs in Teams too; a conversation's lines are sent one after another. */
  private outgoing(m: Message): Promise<void> {
    return this.lines.run(m.threadId, () => this.sendLine(m)).then(() => {});
  }

  private async sendLine(m: Message) {
    if (this.stopped || !['assistant', 'approval', 'error'].includes(m.role)) return;
    const row = await this.row();
    if (!row?.secret) return;
    const thread = await this.services.threads.row(m.threadId).catch(() => null);
    if (!thread) return;
    let where: Place;
    // A group chat or channel thread: the reply tells whoever asked, and whoever it names.
    let group: Binding | null = null;
    if (thread.kind === 'team') {
      [group = null] = await this.ctx.db
        .select()
        .from(schema.teamsThreads)
        .where(eq(schema.teamsThreads.threadId, thread.id))
        .limit(1);
      if (!group) return;
      where = { serviceUrl: group.serviceUrl, conversationId: group.conversationId };
    } else {
      if (!thread.userId) return;
      if (!(await lastWroteVia(this.ctx, thread.id, 'teams'))) return;
      const [person] = await this.ctx.db
        .select()
        .from(schema.teamsPeople)
        .where(eq(schema.teamsPeople.userId, thread.userId))
        .limit(1);
      if (!person?.serviceUrl || !person.conversationId) return;
      where = {
        serviceUrl: person.serviceUrl,
        conversationId: person.conversationId,
        user: person.teamsUserId,
      };
    }
    const t = await this.services.settings.translator();
    const ok = await this.sends.run(where.conversationId, async () => {
      if (m.role === 'approval') {
        const card = await this.services.approvals.get(String(m.props.approvalId)).catch(() => null);
        if (!card || card.status !== 'pending') return;
        const view = cardView(card, m.props, t, await this.services.settings.locale());
        const many = view.buttons.length > CARD_BUTTONS;
        await this.post(row, where, {
          type: 'message',
          attachments: [
            {
              contentType: 'application/vnd.microsoft.card.adaptive',
              content: {
                type: 'AdaptiveCard',
                $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
                version: '1.4',
                body: [
                  { type: 'TextBlock', text: truncate(view.text, 4000), wrap: true },
                  // More choices than Teams shows as buttons: a list, sent with one button.
                  ...(many
                    ? [
                        {
                          type: 'Input.ChoiceSet',
                          id: 'choice',
                          style: 'expanded',
                          choices: view.buttons.map((b) => ({ title: truncate(b.label, 60), value: b.data })),
                        },
                      ]
                    : []),
                ],
                actions: many
                  ? [{ type: 'Action.Submit', title: t('teams.answer') }]
                  : view.buttons.map((b) => ({
                      type: 'Action.Submit',
                      title: truncate(b.label, 60),
                      data: { choice: b.data },
                    })),
              },
            },
          ],
        });
        return;
      }
      if (m.role === 'error') {
        await this.post(row, where, {
          type: 'message',
          text: `⚠️ ${m.text}`,
          textFormat: 'plain',
        });
        return;
      }
      if (m.author !== `bot:${thread.botId}`) return;
      // Whoever asked is mentioned once a turn, not on each of its messages.
      const asker =
        group && m.turnId && this.firstOfTurn(m.turnId) ? await this.askerIn(thread.id, m.turnId) : null;
      for (const [i, part] of teamsParts(m.text).entries()) {
        const said = group
          ? await this.mentioning(row, group, part, i === 0 ? (asker ?? undefined) : undefined)
          : { text: part, entities: [] };
        await this.post(row, where, {
          type: 'message',
          text: said.text,
          textFormat: 'markdown',
          ...(said.entities.length && { entities: said.entities }),
        });
      }
      // Files stay in the app: sending them to Teams needs the bot to have OneDrive access.
      for (const f of messageFiles(m))
        await this.post(row, where, {
          type: 'message',
          text: t('channel.fileInApp', { name: f.name }),
          textFormat: 'plain',
        });
    });
    await this.setError(ok ? null : t('teams.notDelivered'));
  }

  /** A short plain reply in a conversation the person wrote in. */
  private async say(row: Row, place: Place, text: string) {
    await this.sends.run(place.conversationId, async () => {
      await this.post(row, place, { type: 'message', text, textFormat: 'plain' });
    });
  }

  /**
   * Posts an activity into a conversation, naming who it is from (the bot, as Teams addresses it),
   * in a personal chat who it is for, and which conversation, as the Bot Connector expects of a
   * message a bot sends.
   */
  private post(row: Row, place: Place, activity: Record<string, unknown>): Promise<void> {
    const account = row.account as unknown as Account;
    return this.api(row).send(place.serviceUrl, place.conversationId, {
      ...activity,
      from: { id: `28:${account.appId}` },
      ...(place.user && { recipient: { id: place.user } }),
      conversation: { id: place.conversationId },
    });
  }

  // Records

  /** The Bot Connector for the saved registration; its token is kept while it is good. */
  private api(row: Row): TeamsConnector {
    const account = row.account as unknown as Account;
    const key = `${row.id}:${account.appId}:${account.tenantId}:${row.secret}`;
    if (this.connector?.key !== key) {
      this.connector = {
        key,
        api: new TeamsConnector(
          this.ctx.config.teamsLogin,
          account.tenantId,
          account.appId,
          this.vault.open(row.secret!),
          this.http,
        ),
      };
    }
    return this.connector.api;
  }

  private async row(): Promise<Row | null> {
    const [row] = await this.ctx.db
      .select()
      .from(schema.channels)
      .where(eq(schema.channels.kind, 'teams'))
      .limit(1);
    return row ?? null;
  }

  private async person(teamsUserId: string): Promise<Person | null> {
    const [row] = await this.ctx.db
      .select()
      .from(schema.teamsPeople)
      .where(eq(schema.teamsPeople.teamsUserId, teamsUserId))
      .limit(1);
    if (!row) return null;
    // Someone who may no longer sign in is not answered either.
    const [user] = await this.ctx.db
      .select({ disabledAt: schema.users.disabledAt })
      .from(schema.users)
      .where(eq(schema.users.id, row.userId))
      .limit(1);
    return user && !user.disabledAt ? row : null;
  }

  /** Whether a Teams account is linked to someone here, whether or not they may sign in. */
  private async linkedAccount(teamsUserId: string): Promise<boolean> {
    const [row] = await this.ctx.db
      .select({ id: schema.teamsPeople.teamsUserId })
      .from(schema.teamsPeople)
      .where(eq(schema.teamsPeople.teamsUserId, teamsUserId))
      .limit(1);
    return !!row;
  }

  /** The bots a person may talk with, not archived. */
  private async reachable(userId: string): Promise<Bot[]> {
    const ids = new Set(
      await this.services.access.botIds(await this.services.access.viewerOf(userId), 'chat'),
    );
    return (await this.services.bots.list()).filter((b) => ids.has(b.id) && !b.archivedAt);
  }

  /** The bot, when the person may talk with it and it is not archived. */
  private async usable(userId: string, botId: string): Promise<Bot | null> {
    const bot = await this.services.bots.get(botId).catch(() => null);
    if (!bot || bot.archivedAt) return null;
    const level = await this.services.access.level(await this.services.access.viewerOf(userId), bot.id);
    return atLeast(level, 'chat') ? bot : null;
  }

  private async setError(error: string | null) {
    const row = await this.row();
    if (!row || row.error === error) return;
    await this.ctx.db.update(schema.channels).set({ error }).where(eq(schema.channels.id, row.id));
    this.changed();
  }

  private changed() {
    this.ctx.bus.refresh({ scope: 'channels' });
  }
}

/** The channel (or group chat) a conversation id belongs to: a channel thread's id minus its root. */
function followedPlace(conversationId: string): string {
  return conversationId.split(';')[0]!;
}

/** How Teams names the channel or group chat a message is in, when it says. */
function nameOf(a: TeamsActivity): string {
  return truncate((a.channelData?.channel?.name ?? a.conversation?.name ?? '').trim(), 300);
}

/** Where an answer to an activity goes: its conversation, and the person when it is a personal chat. */
function placeOf(a: TeamsActivity): Place {
  return {
    serviceUrl: a.serviceUrl!,
    conversationId: a.conversation!.id!,
    ...(a.conversation?.conversationType === 'personal' && { user: a.from!.id! }),
  };
}
