import {
  createReadStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { readFile, rm } from 'node:fs/promises';
import type { BackupService } from './services/backup';
import type { ClaudeSignInService } from './services/claude-sign-in';
import { CODEX } from './services/codex-accounts';
import { noteAddress, type MemoryReach } from './services/memory';
import type { SkillReach } from './services/skills';
import { MAX_AUDIO_BYTES, type TranscribeService } from './services/transcribe';
import { TeachSources } from './services/teach-sources';
import { MAX_EMAIL_BYTES } from './services/email';
import { MESSAGE_PAGE } from './services/threads';
import { Readable } from 'node:stream';
import { basename, extname, join, relative, resolve, sep } from 'node:path';
import {
  AUDIT_KINDS,
  AccessRequest,
  PersonInvite,
  PersonPicture,
  PersonUpdate,
  connectionToolParts,
  describeAction,
  ApprovalBatch,
  ApprovalDecision,
  type Approver,
  type SecondYes,
  BotAccess,
  BotCreate,
  type Bot,
  type BotLevel,
  type Ticket,
  BotMove,
  BotUpdate,
  newBotEngine,
  AiAccountCreate,
  AiAccountUpdate,
  ApnsSet,
  ClaudeAuthSet,
  LiveActivitySet,
  MuteSet,
  PushDeviceSet,
  type ClaudeAuthStatus,
  type ClaudeModel,
  BrowserProfileAssign,
  BrowserProfileCreate,
  BrowserProfileUpdate,
  ConnectionBots,
  ConnectionCreate,
  ConnectionToolPatch,
  ConnectionUpdate,
  type MailSettings,
  CustomEndpointCreate,
  CustomEndpointUpdate,
  FileName,
  GroupCreate,
  GroupMove,
  GroupUpdate,
  SpaceMembersChange,
  NewcomerPlace,
  SpaceRequestAnswer,
  MAX_BOT_IMPORT_BYTES,
  BOT_IMPORT_LIMITS,
  botImportFromText,
  BotImportTextProblem,
  MemoryCreate,
  type MemoryKind,
  MemoryUpdate,
  CardAnswer,
  CardTick,
  MessageReaction,
  patchOf,
  PermissionRuleCreate,
  SuggestionDismiss,
  ProviderKeyInput,
  ProviderSignInStart,
  LOCALES,
  SpeechPrefsSet,
  pickLocale,
  RoutineCreate,
  RoutineInputs,
  RoutineSuggestionAccept,
  SkillSuggestionAccept,
  RoutineUpdate,
  RehearsalStart,
  RoutineHealthDismiss,
  RoomCreate,
  RoomPeopleChange,
  RoomSend,
  MeetingAnswer,
  MeetingAsk,
  MeetingFolderInput,
  MeetingFoldersSet,
  MeetingSave,
  RoomUpdate,
  SendMessage,
  SkillBot,
  SkillCreate,
  TeachDraftRequest,
  SkillUpdate,
  DiscordConnect,
  DiscordUpdate,
  SlackConnect,
  TeamsConnect,
  TeamsUpdate,
  SlackUpdate,
  TelegramConnect,
  TelegramUpdate,
  WhatsAppSet,
  type ServerInfo,
  ThreadCreate,
  USAGE_RANGES,
  type UsageRange,
  PasswordManagerCreate,
  PaymentCardCreate,
  PaymentCardUpdate,
  ContactDetailsCreate,
  ContactDetailsUpdate,
  PersonComputerRequest,
  type PersonComputerState,
  TeachStart,
  type TeachStatus,
  ACP_AGENTS,
  type AcpAgentModels,
  type AcpAgentState,
  type AcpAgentSignIn,
  AcpAgentSignInCode,
  type AcpAgentTool,
  type AcpAgentToolEntry,
  type AcpCatalog,
  type AcpCatalogInstall,
  RoutineWebhookSecret,
  PasswordManagerUpdate,
  VaultImport,
  VaultLoginCreate,
  VaultLoginUpdate,
  frameCsp,
  frameDocument,
  frameHeader,
  PAGE_LIBRARIES,
  type PageApp,
  PageAppCreate,
  appIcon,
  PageAppRename,
  PageShareCreate,
  ApiCredentialCreate,
  ApiKeyImport,
  ApiCredentialUpdate,
  TrapKeyCreate,
  DoctorRepair,
  EmailClaim,
  EmailCodes,
  AI_KINDS,
  AiEndpointSet,
  PluginInstall,
  ApiSourceCreate,
  TicketCommentCreate,
  TicketFileAttach,
  RowValues,
  TableShareSet,
  TableView,
  type TableRow,
  TicketCreate,
  LibraryPin,
  type LibraryFile,
  TicketUpdate,
  skillSlug,
  StarterIdSchema,
} from '@leafbot/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest, RouteShorthandOptions } from 'fastify';
import { ACP_COMMANDS, builtInOf, onPath, onServer, shellPath } from './engine/acp';
import { eventHeader } from './services/webhook-signatures';
import { z } from 'zod';
import {
  canAdminister,
  clientAddress,
  isLocalRequest,
  requireAdmin,
  OLD_SESSION_COOKIE,
  SESSION_COOKIE,
  SESSION_IDLE_MS,
  type Auth,
  type Principal,
} from './auth';
import { BrowserError } from './browser/manager';
import type { Config } from './config';
import { PLAIN_PAGE_POLICY } from './csp';
import { hiddenFromLibrary, previewLine } from './library';
import { translator } from './i18n';
import { schema } from './db';
import { toolPermName, type AccountStatus, type ModelTest } from './engine/types';
import type { Services } from './services';
import { clientMetadata, clientMetadataUrlFor, OAUTH_CLIENT_PATH } from './connections/client';
import { OAUTH_CALLBACK_PATH, oauthRedirectUrl } from './services/connections';
import { UNSUBSCRIBE_PATH } from './services/mail-suppressions';
import { fetchSkillFile, privateHost } from './services/skill-link';
import { readGrokLink } from './services/grok-link';
import { grokBotNames } from './services/grok-chat';
import {
  findExports,
  MOVE_BODY_MAX,
  MOVE_HOOK_PATH,
  MOVE_NOT_ALLOWED,
  MoveLink,
  readExports,
} from './services/grok-move';
import { avatarPrompt, ImageError, imageType } from './services/images';
import { isPersonal, serverLocale, Settings } from './services/settings';
import { EMOJI } from './tools';
import { attachedFiles, cancelStagedUpload, saveStagedUpload, saveUpload, stagingDir } from './uploads';
import { ticketFolder } from './services/tickets';
import { storageReport } from './storage';
import { OWNER_ID } from './users';
import { HttpError, notFound, truncate } from './util';
import type { AccountHost } from './tunnel/host';
import type { AccountSignIn } from './tunnel/signin';
import { tunnelIdentity } from './tunnel/identity';
import { atLeast, managesServer, seesGroup } from './services/access';
import { findProjects, findSetup } from './services/setup-import';
import { APP_DIR } from './runtime/turns';
import { bundlePage } from './tools/page-bundle';
import { isJsxPage, isPageFile, jsxPage, PAGE_KIT_PATH, pageHead, pageKit } from './page-kit';
import { PageCall, pageCalls } from './page-calls';
import { replaySteps } from './browser/replay';
import { stepLines, stepsText } from './browser/teach';
import { PersonComputerError, type PersonComputerStatus } from './computer/person';
import { ComputerTeaching } from './computer/teach';
import { findLinkedFile, workspacePaths } from './workspace';
import { uniqueName, zip } from './zip';
import { keptThumbnail } from './engine/fit-image';
import { TEAMS_PATH } from './channels/teams';
import { askDesk, deskAvailable } from './remote/desktop';

/** Where services start routines by their secret address; needs no access key. */
export const WEBHOOK_PATH = '/api/hooks/routines';
/** Where a mail relay hands over messages; it signs in with the mail secret, not the access key. */
export const EMAIL_INBOUND_PATH = '/api/email/inbound';
/** The theme a bot's page is asked to match. */
const PageTheme = z.enum(['light', 'dark']).optional();

/** Where a shared page opens, outside /api so it needs no sign-in. */
export const SHARE_PATH = '/p';
/** The largest request Teams may deliver; a message with a card is a few kilobytes. */
const TEAMS_BODY_MAX = 256 * 1024;
/** Longest text a script may hand a routine run. */
const MAX_PAYLOAD = 50_000;
/** The largest webhook body read; GitHub sends up to 25 MB, but what a bot reads is cut far shorter. */
const WEBHOOK_BODY_MAX = 5 * 1024 * 1024;
/** Most bytes put in one ZIP download; it is built in memory. */
const MAX_ZIP_BYTES = 200 * 1024 * 1024;
/** Larger pictures are sent whole rather than read into memory to be made small. */
const THUMB_SOURCE_MAX = 40 * 1024 * 1024;
/** The app's id for one attached file, the same on each of its tries (see `saveStagedUpload`). */
const UploadId = z.string().regex(/^[\w-]{8,64}$/);
import { eq } from 'drizzle-orm';
import { gatherDiagnostics } from './services/diagnostics';

interface Deps {
  services: Services;
  /** This server's link to a Leaf Bot account, through which browsers reach it. */
  accountHost: AccountHost;
  accountSignIn: AccountSignIn;
  backup: BackupService;
  transcribe: TranscribeService;
  auth: Auth;
  config: Config;
  info(): ServerInfo;
  checkClaude(): Promise<AccountStatus>;
  claude: {
    status(): Promise<ClaudeAuthStatus>;
    /** Saves the token or key, then checks it with one real request. */
    set(input: ClaudeAuthSet): Promise<ServerInfo['claude']>;
    clear(): Promise<ServerInfo['claude']>;
    /** Saves a token or key as another account and checks it with one real request. */
    add(input: AiAccountCreate): Promise<{ id: string; status: ServerInfo['claude'] }>;
    /** The default account changed or went: the server's Claude status is read again. */
    defaultChanged(): Promise<ServerInfo['claude']>;
    models(): Promise<ClaudeModel[]>;
    /** Signing in with the person's own Claude account, run by the Claude Code the server brings. */
    signIn: Pick<ClaudeSignInService, 'start' | 'status' | 'paste' | 'cancel'>;
  };
  /** One short request to a provider's model with its stored key. */
  testModel(provider: string, model: string): Promise<ModelTest>;
  /** The models an installed coding agent offers; missing where the server runs elsewhere. */
  acpModels?(id: string, refresh: boolean): Promise<AcpAgentModels>;
  /**
   * Closes a person's live connections, so they come back with what they may do now, or, when
   * `cutOff`, not at all.
   */
  dropSockets(userId: string, cutOff: boolean): void;
}

const IdParams = z.object({ id: z.string().min(1) });
const RunParams = z.object({ id: z.string().min(1), runId: z.string().min(1) });
/** Pauses (true) or resumes (false) a bot, a group or every bot. */
const PauseBody = z.object({ paused: z.boolean() });
/** A draft's fields as the person leaves them on its card; the mail account checks each address. */
const addressList = z.array(z.string().trim().min(1).max(320)).max(100);
const MailDraftEditBody = z
  .object({
    to: addressList,
    cc: addressList,
    bcc: addressList,
    subject: z.string().max(998),
    body: z.string().max(500_000),
  })
  .strict();
/** How the person sends a draft from its card. */
const MailDraftSendBody = z
  .object({ includeSignature: z.boolean().optional(), from: z.string().trim().min(3).max(320).optional() })
  .strict();

/** Library files the page may show as pictures. */
/** What the page may show in place: raster images, and PDFs in the browser's own viewer. */
const INLINE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
  // Shown only as a picture, and sandboxed below: a script inside it never runs.
  '.svg': 'image/svg+xml',
  // Sound and video play in the page's own player; they cannot run anything.
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.flac': 'audio/flac',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
};

/** `bytes=a-b` of a file of `size` bytes, or null when absent or not one satisfiable range. */
export function byteRange(header: string | undefined, size: number): { start: number; end: number } | null {
  const m = header ? /^bytes=(\d*)-(\d*)$/.exec(header.trim()) : null;
  if (!m || (!m[1] && !m[2])) return null;
  let start: number;
  let end: number;
  if (!m[1]) {
    // The last n bytes.
    start = Math.max(0, size - Number(m[2]));
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  }
  return start <= end && start < size ? { start, end } : null;
}

/** Who a signed-in request comes from; every route past the sign-in check has one. */
const EvaluationQuery = z.object({
  flagged: z.enum(['0', '1']).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

function me(req: FastifyRequest): Principal {
  if (!req.principal) throw new HttpError(401, 'error.accessKeyRequired');
  return req.principal;
}

/** How the audit log names the person a request comes from. */
const actorOf = (req: FastifyRequest) => `user:${me(req).userId}`;
/** Who decides on skills: their makers, and those who look after the server. */
const skillReach = (req: FastifyRequest): SkillReach => ({
  userId: me(req).userId,
  admin: canAdminister(me(req).role),
});

/** A browser problem as an answer to the person who asked. */
function browserHttpError(err: unknown): unknown {
  if (!(err instanceof BrowserError)) return err;
  switch (err.code) {
    case 'busy':
      return new HttpError(409, 'browser.busy');
    case 'badUrl':
      return new HttpError(400, 'browser.badUrl', { url: err.message });
    case 'launch':
      return new HttpError(502, 'browser.launchFailed', { message: err.message });
    default:
      return new HttpError(409, 'browser.windowUnavailable');
  }
}

/** How many of a computer lesson's latest lines the page gets while it is recorded. */
const MAX_LINES = 60;

/** A person's computer that could not start a lesson, as the error the page shows. */
function teachComputerError(err: unknown): Error {
  if (!(err instanceof PersonComputerError)) return err instanceof Error ? err : new Error(String(err));
  const key = {
    accessibility: 'error.teachAccessibility',
    inputMonitoring: 'error.teachInputMonitoring',
    busy: 'error.teachComputerBusy',
    refused: 'error.teachComputerRefused',
  } as const;
  return new HttpError(409, key[err.code as keyof typeof key] ?? 'error.teachComputerLost');
}

/** What the setup bot works with: the server tools, its skill, and talking to the person. */
const SETUP_BOT_TOOLS = [
  'server_list',
  'server_connect',
  'server_check',
  'server_panel_projects',
  'server_install',
  'server_job',
  'server_leafbot',
  'server_command',
  'server_restrict',
  'server_forget',
  'this_computer',
  'skill_read',
  'ask_user',
  'show_card',
  'plan_update',
];

export function registerRoutes(app: FastifyInstance, d: Deps) {
  const s = d.services;
  // One link to Grok Bot at a time, ended with the server.
  const moveLink = new MoveLink({
    publicUrl: d.config.publicUrl,
    onUserComputer: d.config.onUserComputer,
    instructions: exportInstructions(d.config.appDir),
    check: async (doc) => {
      try {
        await s.botImport.preview(doc);
      } catch (err) {
        throw err instanceof HttpError ? new Error(err.message) : err;
      }
    },
    onArrival: () => {},
  });
  app.addHook('onClose', async () => moveLink.stop());

  app.get('/api/health', async () => ({ ok: true }));

  const sessionCookie = {
    httpOnly: true,
    sameSite: 'strict' as const,
    secure: d.config.secureCookies,
    path: '/',
    maxAge: Math.floor(SESSION_IDLE_MS / 1000),
  };
  app.get('/api/session', async (req, reply) => {
    const token = req.cookies[SESSION_COOKIE];
    // Over the tunnel the sign-in hook already knows who it is, or that no one is; there is no
    // cookie or key to read.
    const who = tunnelIdentity(req.raw.socket)
      ? req.principal
      : await d.auth.authenticate(
          req.headers,
          token,
          clientAddress(req.headers, req.ip, d.config),
          isLocalRequest(req.headers, req.ip, d.config),
        );
    // Each visit moves the cookie's end along with the session's.
    if (who?.via === 'session' && token) reply.setCookie(SESSION_COOKIE, token, sessionCookie);
    const user = who ? await d.auth.users.get(who.userId) : null;
    return {
      authenticated: !!who,
      // Whether the sign-in page may offer the access key: only on the computer the server runs on.
      local: !tunnelIdentity(req.raw.socket) && isLocalRequest(req.headers, req.ip, d.config),
      ...(user && { user: { id: user.id, username: user.username, role: user.role } }),
    };
  });
  // People: everyone sees who is here, to share bots with them; those who look after the server
  // add, change and remove them. The owner stays as they are, and only the owner handles admins.
  app.get('/api/people', async (req) => {
    const all = await d.auth.users.list();
    if (!managesServer(me(req).role)) return all.filter((p) => !p.disabled);
    // Those who set the limits see what each person spent this month beside them.
    const spent = await s.usage.peopleSpent();
    return all.map((p) => (p.role === 'owner' ? p : { ...p, monthSpentUsd: spent.get(p.id) ?? 0 }));
  });
  // A person's own picture. Everyone signed in sees it with the rest of the people list; only the
  // person changes theirs, or those who look after the server (the owner's only by the owner).
  const pictureOf = async (req: FastifyRequest) => {
    const { id } = IdParams.parse(req.params);
    const who = me(req);
    const person = await d.auth.users.person(id);
    if (!person) throw notFound('person');
    const mayChange =
      id === who.userId || (managesServer(who.role) && (person.role !== 'owner' || who.role === 'owner'));
    if (!mayChange) throw new HttpError(403, 'error.adminOnly');
    return id;
  };
  app.put('/api/people/:id/avatar', async (req) => {
    const id = await pictureOf(req);
    const { image } = PersonPicture.parse(req.body);
    // The bytes must be the picture the header says, so nothing else is kept under an image's name.
    const claimed = /^data:image\/(png|jpeg|webp);/.exec(image)![1]!.replace('jpeg', 'jpg');
    if (imageType(Buffer.from(image.slice(image.indexOf(',') + 1), 'base64')) !== claimed)
      throw new HttpError(400, 'validation.avatar');
    const changed = await d.auth.users.setAvatar(id, image);
    s.ctx.bus.refresh({ scope: 'people' });
    return changed;
  });
  app.delete('/api/people/:id/avatar', async (req) => {
    const id = await pictureOf(req);
    const changed = await d.auth.users.setAvatar(id, null);
    s.ctx.bus.refresh({ scope: 'people' });
    return changed;
  });
  const personName = (p: { displayName: string | null; username: string | null }) =>
    p.displayName || p.username || null;
  /** A person the one asking may change: not themselves, not the owner, an admin only by the owner. */
  const changeable = async (req: FastifyRequest, id: string) => {
    const who = me(req);
    if (id === who.userId) throw new HttpError(403, 'error.notYourself');
    const person = await d.auth.users.person(id);
    if (!person || person.role === 'owner') throw notFound('person');
    if (person.role === 'admin' && who.role !== 'owner') throw new HttpError(403, 'error.ownerManagesAdmins');
    return person;
  };
  /** After a change to a person: what was remembered about them is forgotten. */
  const peopleChanged = async (userId: string, signOut: boolean) => {
    await d.auth.forgetPerson(userId, signOut);
    s.access.forget();
    // A step may have waited for this person's second yes.
    await s.approvals.refuseUnanswerable();
    d.dropSockets(userId, signOut);
    s.ctx.bus.refresh({ scope: 'people' });
  };
  // Invites through the Leaf Bot account: to someone new, or to someone already here, who then comes
  // in with their account as the same person, with what is theirs.
  app.get('/api/people/invites', async () => ({ invites: await d.accountHost.invites() }));
  app.post('/api/people/invites', async (req) => {
    const body = PersonInvite.parse(req.body);
    const who = me(req);
    let role = body.role ?? 'member';
    if (body.personId !== undefined) {
      const person = await d.auth.users.person(body.personId);
      if (!person) throw notFound('person');
      if (person.role === 'owner') throw new HttpError(400, 'error.ownerNotInvited');
      // An invite would be accepted and then refused here, leaving that account outside for good.
      if (await d.auth.users.linked(person.id)) throw new HttpError(409, 'error.personAlreadyLinked');
      // They come in with the role they have here; only the owner brings in an admin.
      role = person.role;
    }
    if (role === 'admin' && who.role !== 'owner') throw new HttpError(403, 'error.ownerManagesAdmins');
    const lang = pickLocale(req.headers['accept-language'], await s.settings.locale());
    return d.accountHost.invite({
      email: body.email,
      role,
      ...(body.personId !== undefined ? { person: body.personId } : {}),
      lang,
    });
  });
  app.delete('/api/people/invites/:id', async (req) => {
    const { id } = IdParams.parse(req.params);
    await d.accountHost.revokeInvite(id);
    return { ok: true };
  });
  // Someone new waits until those who look after the server choose their team spaces.
  app.get('/api/newcomers', async () => d.auth.users.newcomers());
  app.post('/api/newcomers/:id', async (req) => {
    const { id } = IdParams.parse(req.params);
    const { spaceIds } = NewcomerPlace.parse(req.body);
    if (!(await d.auth.users.person(id))) throw notFound('person');
    // Every space is checked first, so a wrong one leaves the person in none rather than some.
    for (const spaceId of spaceIds) {
      if ((await s.bots.getGroup(spaceId)).ownerUserId) throw new HttpError(400, 'error.notASpace');
    }
    for (const spaceId of spaceIds) await s.bots.setSpaceMembers(spaceId, { add: [id] });
    await d.auth.users.place(id);
    s.access.forget();
    s.ctx.bus.refresh({ scope: 'people' });
    return { ok: true };
  });
  app.patch('/api/people/:id', async (req) => {
    const { id } = IdParams.parse(req.params);
    const person = await changeable(req, id);
    const patch = PersonUpdate.parse(req.body);
    if (patch.role === 'admin' && me(req).role !== 'owner')
      throw new HttpError(403, 'error.ownerManagesAdmins');
    // Someone who comes in with an account gets the role there too, first: their next ticket would
    // otherwise put the old one back.
    const account = patch.role ? await d.auth.users.accountOf(id) : null;
    if (account && patch.role) await d.accountHost.setMemberRole(account, patch.role);
    const changed = await d.auth.users.change(id, patch);
    // A disabled person signs out everywhere; a new role counts at once.
    await peopleChanged(id, patch.disabled === true);
    if (patch.role && patch.role !== person.role)
      await s.audit.record(actorOf(req), 'person.role', id, {
        name: personName(person),
        fields: [`${person.role} > ${patch.role}`],
      });
    return changed;
  });
  /**
   * Ends a person's sign-in with their account, keeping them and what is theirs here: someone who
   * moved to another address is invited again with it and comes back as the same person.
   */
  app.delete('/api/people/:id/account', async (req) => {
    const { id } = IdParams.parse(req.params);
    const person = await changeable(req, id);
    const account = await d.auth.users.accountOf(id);
    if (!account) return { ok: true };
    await d.accountHost.removeMember(account);
    await d.auth.users.unlinkAccount(id);
    await peopleChanged(id, true);
    await s.audit.record(actorOf(req), 'person.removed', id, {
      name: personName(person),
      fields: ['account'],
    });
    return { ok: true };
  });
  /**
   * Removes a person. Their conversations go with them, files included; the bots they made pass to
   * the owner; their notes, apps, sign-ins and chat apps go. What they wrote elsewhere stays,
   * without their name.
   */
  app.delete('/api/people/:id', async (req) => {
    const { id } = IdParams.parse(req.params);
    const person = await changeable(req, id);
    // Signed out first, so nothing new of theirs starts while they are removed.
    await d.auth.users.change(id, { disabled: true });
    await peopleChanged(id, true);
    // A room they opened that others are in stays for them, managed by the next in line; what they
    // wrote in rooms stays theirs, not whoever's the room is once their name is gone.
    await s.rooms.passOn(id);
    await s.rooms.markWriterGone(id);
    const threads = await s.ctx.db
      .select({ id: schema.threads.id, botId: schema.threads.botId })
      .from(schema.threads)
      .where(eq(schema.threads.userId, id));
    for (const th of threads) await deleteThread(th.id, th.botId);
    const channels = await s.ctx.db
      .select({ kind: schema.channels.kind, botId: schema.channels.botId })
      .from(schema.channels)
      .where(eq(schema.channels.userId, id));
    for (const c of channels) {
      if (c.kind === 'telegram' && c.botId) await s.telegram.disconnect(c.botId);
      if (c.kind === 'whatsapp') await s.whatsapp.disconnect();
    }
    await s.bots.leftBy(id, OWNER_ID);
    // The account lists the server for them no more; when the service cannot be reached, the link
    // that outlives them here still keeps them out.
    const account = await d.auth.users.accountOf(id);
    if (account) await d.accountHost.removeMember(account).catch(() => undefined);
    await d.auth.users.remove(id);
    await peopleChanged(id, true);
    await s.audit.record(actorOf(req), 'person.removed', id, { name: personName(person) });
    return { ok: true };
  });

  // Someone's Private is theirs alone; to keep the server well those who look after it see only how
  // many bots are there and may pause or archive them all, never open one.
  app.get('/api/people/:id/private-bots', async (req) => {
    const { id } = IdParams.parse(req.params);
    await changeable(req, id);
    const ids = await s.bots.privateBotIds(id);
    const paused = await s.bots.pausedIds();
    return { count: ids.length, paused: ids.filter((b) => paused.has(b)).length };
  });
  app.post('/api/people/:id/private-bots/pause', async (req) => {
    const { id } = IdParams.parse(req.params);
    await changeable(req, id);
    const { paused } = PauseBody.parse(req.body);
    const ids = await s.bots.privateBotIds(id);
    for (const botId of ids) await s.bots.setPaused(botId, paused);
    if (paused) await s.turns.stopBots(ids);
    else s.turns.schedule();
    return { count: ids.length, paused: paused ? ids.length : 0 };
  });
  app.post('/api/people/:id/private-bots/archive', async (req) => {
    const { id } = IdParams.parse(req.params);
    await changeable(req, id);
    const ids = await s.bots.privateBotIds(id);
    for (const botId of ids) await s.bots.archive(botId);
    await s.turns.stopBots(ids, 'archived');
    return { count: 0, paused: 0 };
  });

  app.get('/api/sessions', async (req) => d.auth.listSessions(req.cookies[SESSION_COOKIE], me(req).userId));
  app.delete('/api/sessions/:id', async (req) => {
    const id = z.object({ id: z.string().min(1).max(64) }).parse(req.params).id;
    const ended = await d.auth.revokeSessions(
      req.cookies[SESSION_COOKIE],
      me(req).userId,
      id === 'others' ? 'others' : { id },
    );
    return { ended };
  });

  app.post('/api/access', async (req, reply) => {
    const { key } = AccessRequest.parse(req.body);
    // From anywhere but this computer a person signs in with their account, never the key.
    if (!isLocalRequest(req.headers, req.ip, d.config)) throw new HttpError(403, 'error.accessKeyLocalOnly');
    // The key cannot be guessed, but an address that keeps trying is still turned away. Only per
    // address: a flood of wrong keys from elsewhere must not shut the owner out of this way in.
    const attempt = d.auth.keyThrottle.attempt(clientAddress(req.headers, req.ip, d.config), {
      shared: false,
    });
    if (!attempt) throw new HttpError(429, 'error.loginBlocked');
    if (!d.auth.checkKey(key)) {
      await new Promise((r) => setTimeout(r, 300));
      throw new HttpError(401, 'error.accessKeyWrong');
    }
    attempt.succeeded();
    // The access key is the owner's.
    const token = await d.auth.createSession(OWNER_ID, req.headers['user-agent']);
    reply.setCookie(SESSION_COOKIE, token, sessionCookie);
    return { ok: true };
  });

  app.post('/api/logout', async (req, reply) => {
    await d.auth.endSession(req.cookies[SESSION_COOKIE]);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    reply.clearCookie(OLD_SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  app.get('/api/info', async () => d.info());
  app.post('/api/info/claude-check', async () => d.checkClaude());

  // Each person reads the server's settings with their own profile in them, and changes their own
  // profile; the server's settings are changed by those who look after it.
  app.get('/api/settings', async (req) => s.settings.all(me(req).userId));
  app.patch('/api/settings', async (req) => {
    const patch = patchOf(Settings).parse(req.body);
    if (Object.keys(patch).some((k) => !isPersonal(k))) requireAdmin(me(req));
    const result = await s.settings.update(patch, me(req).userId);
    // Only the server's own settings: each person's profile is theirs and is not the server's record.
    // The names of what changed, never what they were changed to (some hold secrets).
    const fields = Object.keys(patch).filter((k) => !isPersonal(k));
    if (fields.length) await s.audit.record(actorOf(req), 'settings.changed', 'settings', { fields });
    return result;
  });

  // Who changed what on the server, for those who look after it; the lines hold no values or text.
  app.get('/api/audit', async (req) => {
    const q = z
      .object({
        kind: z.enum(AUDIT_KINDS).optional(),
        person: z.string().max(100).optional(),
        cursor: z.string().max(100).optional(),
        limit: z.coerce.number().int().min(1).max(200).optional(),
      })
      .parse(req.query);
    return s.audit.list({ kind: q.kind, actorId: q.person, cursor: q.cursor, limit: q.limit });
  });

  // What a retention period would delete now, shown before the period is turned on.
  app.get('/api/retention/preview', async (req) => {
    const { days } = z.object({ days: z.coerce.number().int().min(0).max(3650) }).parse(req.query);
    return s.retention.preview(days);
  });

  // API keys for the Pi engine; responses carry only a hint of each key.
  const ProviderParams = z.object({ id: z.string().regex(/^[a-z0-9-]{2,60}$/) });
  // How Claude bots sign in. The token or key is write-only: reads return a hint.
  app.get('/api/claude/auth', async () => d.claude.status());
  app.put('/api/claude/auth', async (req) => d.claude.set(ClaudeAuthSet.parse(req.body)));
  app.delete('/api/claude/auth', async () => d.claude.clear());
  app.get('/api/claude/models', async () => d.claude.models());
  // Several accounts of one AI, each named; bots choose one, the default takes the rest. Responses
  // carry a hint of each secret, never the secret.
  const accountView = async (id: string) => {
    const row = (await s.accounts.get(id))!;
    return s.accounts.view(row, translator(await s.settings.locale())('account.main'));
  };
  app.get('/api/accounts', async () => {
    const main = translator(await s.settings.locale())('account.main');
    return (await s.accounts.list()).map((r) => s.accounts.view(r, main));
  });
  app.post('/api/accounts', async (req) => {
    const added = await d.claude.add(AiAccountCreate.parse(req.body));
    return { account: await accountView(added.id), status: added.status };
  });
  app.patch('/api/accounts/:id', async (req) => {
    const id = IdParams.parse(req.params).id;
    const patch = AiAccountUpdate.parse(req.body);
    const row = await s.accounts.get(id);
    if (!row) throw new HttpError(404, 'error.accountNotFound');
    if (patch.label) await s.accounts.rename(id, patch.label);
    if (patch.isDefault) {
      await s.accounts.makeDefault(id);
      if (row.provider === 'claude') await d.claude.defaultChanged();
    }
    return accountView(id);
  });
  app.delete('/api/accounts/:id', async (req) => {
    const id = IdParams.parse(req.params).id;
    const row = await s.accounts.get(id);
    if (!row) throw new HttpError(404, 'error.accountNotFound');
    // A plan has no fallback to land on: another account is made the default first. Claude and
    // Codex fall back on the server's own login; a retired plan sign-in is not used either way.
    await s.accounts.remove(
      id,
      row.provider !== 'claude' && row.provider !== CODEX && s.subscriptions.offers(row.provider),
    );
    if (row.provider === 'claude' && row.isDefault) await d.claude.defaultChanged();
    if (row.provider === CODEX) await s.codexAccounts.removed(id);
    return { ok: true };
  });
  // Signing in to Claude with the person's own account; the app follows the sign-in it starts.
  app.post('/api/claude/sign-in', async () => d.claude.signIn.start());
  app.get('/api/claude/sign-in/:id', async (req) => d.claude.signIn.status(IdParams.parse(req.params).id));
  app.post('/api/claude/sign-in/:id/paste', async (req) =>
    d.claude.signIn.paste(
      IdParams.parse(req.params).id,
      z.object({ input: z.string().min(1).max(4000) }).parse(req.body).input,
    ),
  );
  app.delete('/api/claude/sign-in/:id', async (req) => {
    d.claude.signIn.cancel(IdParams.parse(req.params).id);
    return { ok: true };
  });

  // Notifications on phones while the app is closed. The Apple key is write-only.
  const PushToken = z.object({ token: z.string().regex(/^[0-9a-fA-F]{32,200}$/) });
  app.put('/api/push/device', async (req) => {
    await s.push.register(PushDeviceSet.parse(req.body), req.cookies[SESSION_COOKIE], me(req).userId);
    return { ok: true };
  });
  app.delete('/api/push/device/:token', async (req) => {
    await s.push.unregister(PushToken.parse(req.params).token, me(req).userId);
    return { ok: true };
  });
  app.post('/api/push/test', async (req) => {
    await s.push.test(PushToken.parse(req.body).token, me(req).userId);
    return { ok: true };
  });
  // A Live Activity on the lock screen for this conversation's work, kept current from here.
  app.put('/api/threads/:id/activity', async (req) => {
    const { id } = IdParams.parse(req.params);
    const body = LiveActivitySet.parse(req.body);
    // As the conversation shows it: a turn just begun may not be saved as running yet.
    return s.push.watchActivity(id, body, me(req).userId, async () => {
      const saved = await s.threads.state(id);
      return saved === 'idle' && s.turns.isRunning(id) ? 'running' : saved;
    });
  });
  app.get('/api/push/apns', async () => s.push.apnsStatus());
  app.put('/api/push/apns', async (req) => {
    await s.push.setApns(ApnsSet.parse(req.body));
    return s.push.apnsStatus();
  });
  app.delete('/api/push/apns', async () => {
    await s.push.clearApns();
    return s.push.apnsStatus();
  });

  // Pictures through a provider key already saved: the models on offer (the chosen one is a setting),
  // and an avatar made from what the person says the bot looks like. The image goes back to the form
  // and is kept only once the bot is saved.
  app.get('/api/images/models', async () => ({ models: await s.images.models() }));
  app.post('/api/images/avatar', async (req) => {
    const { description, model } = z
      .object({
        description: z.string().trim().min(1).max(1000),
        model: z.string().max(100).optional(),
      })
      .parse(req.body);
    let image;
    try {
      image = await s.images.create(avatarPrompt(description), {
        shape: 'square',
        model: model || (await s.settings.all()).imageModel,
      });
    } catch (err) {
      if (!(err instanceof ImageError)) throw err;
      if (err.reason === 'noKey') throw new HttpError(409, 'error.imageNoKey');
      throw new HttpError(502, `tool.imageFailed.${err.reason}`, {
        provider: err.provider,
        message: err.message,
      });
    }
    const type = image.ext === 'jpg' ? 'jpeg' : image.ext;
    return { image: `data:image/${type};base64,${image.data.toString('base64')}`, model: image.model };
  });

  app.get('/api/providers', async () => s.keys.list());
  app.get('/api/providers/:id/models', async (req) => s.keys.models(ProviderParams.parse(req.params).id));
  app.get('/api/providers/:id/model-info', async (req) =>
    s.keys.modelInfo(ProviderParams.parse(req.params).id),
  );
  app.put('/api/providers/:id/key', async (req) => {
    await s.keys.set(ProviderParams.parse(req.params).id, ProviderKeyInput.parse(req.body).key);
    return { ok: true };
  });
  app.post('/api/providers/:id/test', async (req) =>
    d.testModel(
      ProviderParams.parse(req.params).id,
      z.object({ model: z.string().trim().min(1).max(200) }).parse(req.body).model,
    ),
  );
  // Signing in with the person's own plan (Copilot, and ChatGPT for Codex); the app follows the
  // sign-in it starts.
  app.post('/api/providers/:id/sign-in', async (req) => {
    const id = ProviderParams.parse(req.params).id;
    const body = ProviderSignInStart.parse(req.body ?? {});
    return id === CODEX ? s.codexAccounts.start(body) : s.subscriptions.start(id, body);
  });
  app.get('/api/sign-ins/:id', async (req) => {
    const id = IdParams.parse(req.params).id;
    return s.codexAccounts.owns(id) ? s.codexAccounts.status(id) : s.subscriptions.status(id);
  });
  app.post('/api/sign-ins/:id/paste', async (req) =>
    s.subscriptions.paste(
      IdParams.parse(req.params).id,
      z.object({ input: z.string().min(1).max(4000) }).parse(req.body).input,
    ),
  );
  app.delete('/api/sign-ins/:id', async (req) => {
    const id = IdParams.parse(req.params).id;
    if (s.codexAccounts.owns(id)) s.codexAccounts.cancel(id);
    else s.subscriptions.cancel(id);
    return { ok: true };
  });
  app.delete('/api/providers/:id/sign-in', async (req) => {
    await s.subscriptions.signOut(ProviderParams.parse(req.params).id);
    return { ok: true };
  });
  app.delete('/api/providers/:id/key', async (req) => {
    await s.keys.remove(ProviderParams.parse(req.params).id);
    return { ok: true };
  });
  // The person's own OpenAI-compatible endpoints, listed among the providers.
  app.post('/api/providers/custom', async (req) => s.keys.addEndpoint(CustomEndpointCreate.parse(req.body)));
  app.get('/api/providers/discover', async () => s.keys.discover());
  app.patch('/api/providers/:id', async (req) =>
    s.keys.updateEndpoint(ProviderParams.parse(req.params).id, CustomEndpointUpdate.parse(req.body)),
  );
  app.post('/api/providers/:id/refresh', async (req) =>
    s.keys.refreshEndpoint(ProviderParams.parse(req.params).id),
  );
  app.delete('/api/providers/:id', async (req) => {
    await s.keys.removeEndpoint(ProviderParams.parse(req.params).id);
    return { ok: true };
  });

  // Bots and groups
  /** Only the bot's own owner, or those who look after the server, share or remove a bot. */
  const requireBotOwner = async (req: FastifyRequest, botId: string) => {
    const p = me(req);
    if (canAdminister(p.role)) return;
    if ((await s.access.botOwner(botId)) !== p.userId) throw new HttpError(403, 'error.botOwnerOnly');
  };
  /**
   * A bot moved into or out of a team space is opened to or closed from its people: who hears
   * about the bot changes, and someone who lost it can no longer give a second yes on its steps.
   */
  const placeChanged = async () => {
    s.access.forget();
    await s.approvals.refuseUnanswerable();
  };
  /** A bot with what the asking person may do with it. */
  const leveled = async (req: FastifyRequest, bot: Bot): Promise<Bot> => ({
    ...bot,
    yourLevel: await s.access.level(me(req), bot.id),
  });
  /** A project folder opens the server's files to the bot: only those who look after the server pick one. */
  const checkProjectDir = (req: FastifyRequest, projectDir: string | null | undefined) => {
    if (projectDir && !canAdminister(me(req).role)) throw new HttpError(403, 'error.adminOnly');
  };
  app.get('/api/bots', async (req) => {
    const q = z.object({ archived: z.enum(['0', '1']).optional() }).parse(req.query);
    const levels = await s.access.levels(me(req));
    return (await s.bots.list({ includeArchived: q.archived === '1' }))
      .map((b) => ({ ...b, yourLevel: levels.get(b.id) ?? 'none' }))
      .filter((b) => b.yourLevel !== 'none');
  });
  /**
   * A coding agent runs on the server's computer with the owner's own logins: only the owner puts a
   * bot on one, only where the server runs on their computer, and only on an agent the app knows.
   */
  const checkAgent = async (req: FastifyRequest, engine: string | undefined, model: string | undefined) => {
    if (engine !== 'acp') return;
    if (me(req).role !== 'owner') throw new HttpError(403, 'error.ownerOnly');
    if (!s.ctx.config.onUserComputer) {
      // A server for others runs the agents that lead to a plan, in its sandbox (`SERVER_AGENTS`).
      if (onServer(model) && s.ctx.config.agentsOnServer) return;
      throw new HttpError(400, 'engine.acpOff');
    }
    if (!ACP_AGENTS.some((a) => a.id === model) && !(model && (await s.acpAgents.has(model))))
      throw new HttpError(400, 'engine.acpUnknown', { agent: model || '-' });
  };
  /**
   * Who may let a bot use the Mac of the person it works for. Where the server runs on the owner's
   * Mac, that Mac has no question of its own, so only the owner may. Elsewhere each person's Mac is
   * offered by their desktop app, which asks on that Mac before a bot first uses it; anyone who
   * may change the bot may then turn it on.
   */
  const checkPersonComputer = (req: FastifyRequest) => {
    if (s.ctx.personComputer && me(req).role !== 'owner') throw new HttpError(403, 'error.ownerOnly');
  };
  /**
   * Who may let a bot's commands out of the sandbox: only the owner, and only where the server runs
   * on their own computer, since those commands run as them with their keys and sign-ins at hand.
   */
  const checkHostShell = (req: FastifyRequest) => {
    if (!s.ctx.config.onUserComputer) throw new HttpError(400, 'error.hostShellOff');
    if (me(req).role !== 'owner') throw new HttpError(403, 'error.ownerOnly');
  };
  // The accounts are the server's, one subscription or key each: only those who look after the server
  // choose which one a bot runs on, and it must be one of the bot's own provider.
  const checkAccount = async (
    req: FastifyRequest,
    bot: { engine: Bot['engine']; model: string },
    account: string | null | undefined,
    current: string | null,
  ) => {
    if (account === undefined || (account ?? null) === current) return;
    requireAdmin(me(req));
    if (!account) return;
    const row = await s.accounts.get(account);
    if (!row) throw new HttpError(404, 'error.accountNotFound');
    const provider =
      bot.engine === 'claude'
        ? 'claude'
        : bot.engine === 'pi' && bot.model.includes('/')
          ? bot.model.slice(0, bot.model.indexOf('/'))
          : bot.engine === 'acp' && bot.model === 'codex'
            ? CODEX
            : null;
    // Of the coding agents only Codex runs on an account of the server's: a ChatGPT plan.
    if ((bot.engine === 'acp' && provider !== CODEX) || (provider && provider !== row.provider)) {
      throw new HttpError(400, 'error.accountBot');
    }
    // A plan sign-in this server no longer makes is not chosen anew.
    if (!s.subscriptions.offers(row.provider)) throw new HttpError(400, 'error.accountBot');
  };
  // A bot linked to a document reads it right away, so its text waits for the person at once.
  app.post('/api/bots', async (req) => {
    const body = BotCreate.parse(req.body);
    await checkAccount(req, body, body.account, null);
    if (body.personComputer) checkPersonComputer(req);
    if (body.hostShell) checkHostShell(req);
    await checkAgent(req, body.engine, body.model);
    checkProjectDir(req, body.projectDir);
    await s.access.checkPlace(me(req), body.groupId, me(req).userId, true);
    // A bot made from a ready-made one gets what that brings. An older app sends no starter, one
    // this server does not know brings nothing, and the bot is made all the same when a part of
    // what it brings cannot be set up.
    const starter = StarterIdSchema.safeParse((req.body as { starter?: unknown } | null)?.starter).data;
    const bot = await s.bots.create(body, me(req).userId);
    if (starter) {
      await s.starterKits
        .install(bot.id, starter, me(req).userId)
        .catch((err) => console.warn(`Starter ${starter} for bot ${bot.id} was not set up: ${String(err)}`));
    }
    return leveled(req, bot.instructionsUrl ? await s.instructionDocs.check(bot.id) : bot);
  });
  // The desktop app's setup bot, which installs Leaf Bot on this computer, a server or a panel over
  // SSH (see tools/servers.ts). Only on the desktop's own server, for those who look after it; its
  // tools are the server ones, and it asks before every step.
  app.post('/api/setup-bot', async (req) => {
    if (!s.ctx.config.onUserComputer) throw notFound('bot');
    if (!managesServer(me(req).role)) throw new HttpError(403, 'error.adminOnly');
    const t = translator(await s.settings.locale());
    const settings = await s.settings.all();
    const { bot, made } = await s.bots.setupBot(
      () =>
        BotCreate.parse({
          name: t('setupBot.name'),
          description: t('setupBot.description'),
          instructions: t('setupBot.instructions'),
          ...newBotEngine(settings),
          permissionMode: 'ask',
          internet: false,
          toolSelection: {
            only: true,
            allow: SETUP_BOT_TOOLS.map((name) => toolPermName({ name })),
            exclude: [],
          },
        }),
      me(req).userId,
    );
    const thread = await s.threads.main(bot.id, me(req).userId);
    if (made) {
      await s.threads.addMessage({
        threadId: thread.id,
        role: 'assistant',
        author: `bot:${bot.id}`,
        text: t('setupBot.greeting'),
      });
    }
    return { bot: await leveled(req, bot), threadId: thread.id };
  });
  // Moves the existing bots to what new bots start with, while its provider can still be reached
  // the way the engine reaches it: a key, a sign-in with a plan, or an endpoint that takes none.
  app.post('/api/bots/engine', async () => {
    const target = newBotEngine(await s.settings.all());
    if (target.engine === 'pi') {
      const provider = target.model.slice(0, target.model.indexOf('/'));
      if (!(await s.keys.auth(provider))?.apiKey) throw new HttpError(400, 'error.noProviderKey');
    }
    return { changed: await s.bots.moveAllTo(target) };
  });
  app.get('/api/bots/:id', async (req) => leveled(req, await s.bots.get(IdParams.parse(req.params).id)));
  app.patch('/api/bots/:id', async (req) => {
    const id = IdParams.parse(req.params).id;
    const before = await s.bots.get(id);
    const patch = BotUpdate.parse(req.body);
    await checkAccount(
      req,
      { engine: patch.engine ?? before.engine, model: patch.model ?? before.model },
      patch.account,
      before.account ?? null,
    );
    if (patch.projectDir !== undefined && patch.projectDir !== before.projectDir) {
      checkProjectDir(req, patch.projectDir);
    }
    const moved = patch.groupId !== undefined && patch.groupId !== before.groupId;
    if (moved) await s.access.checkPlace(me(req), patch.groupId, before.ownerUserId);
    if (patch.personComputer && !before.personComputer) checkPersonComputer(req);
    if (patch.hostShell && !before.hostShell) checkHostShell(req);
    if (patch.engine !== undefined || patch.model !== undefined) {
      const engine = patch.engine ?? before.engine;
      if (engine === 'acp' && (engine !== before.engine || (patch.model ?? before.model) !== before.model))
        await checkAgent(req, engine, patch.model ?? before.model);
    }
    // A bot stopped on a retired ChatGPT sign-in is set going again by choosing its model anew: it
    // then runs on the provider's key, which the person chose by doing so.
    if (patch.model !== undefined && patch.model !== before.model && patch.account === undefined) {
      const was = before.model.includes('/') ? before.model.slice(0, before.model.indexOf('/')) : '';
      if (await s.subscriptions.retired(was, before.account)) patch.account = null;
    }
    const bot = await s.bots.update(id, patch);
    if (moved) await placeChanged();
    const relinked = !!bot.instructionsUrl && bot.instructionsUrl !== before.instructionsUrl;
    return leveled(req, relinked ? await s.instructionDocs.check(id) : bot);
  });
  // Who else may talk with the bot or change it: its owner and those who look after the server say.
  app.put('/api/bots/:id/access', async (req) => {
    const id = IdParams.parse(req.params).id;
    await requireBotOwner(req, id);
    const before = (await s.bots.get(id)).access ?? { everyone: 'none', people: {} };
    const bot = await s.bots.setAccess(id, BotAccess.parse(req.body));
    const after = bot.access ?? { everyone: 'none', people: {} };
    await s.audit.record(actorOf(req), 'bot.sharing', id, {
      name: bot.name,
      fields: [
        ...(before.everyone !== after.everyone ? ['everyone'] : []),
        ...(JSON.stringify(before.people) !== JSON.stringify(after.people) ? ['people'] : []),
      ],
    });
    s.access.forget();
    // Someone who lost the bot can no longer give a second yes on its steps.
    await s.approvals.refuseUnanswerable();
    return leveled(req, bot);
  });
  // The document a bot's instructions are kept in: read it now, take its text, or turn it down.
  app.post('/api/bots/:id/instructions/check', async (req) =>
    s.instructionDocs.check(IdParams.parse(req.params).id),
  );
  app.post('/api/bots/:id/instructions/accept', async (req) => {
    const { expected } = z.object({ expected: z.string().max(100_000).optional() }).parse(req.body ?? {});
    return s.instructionDocs.accept(IdParams.parse(req.params).id, expected, actorOf(req));
  });
  app.post('/api/bots/:id/instructions/decline', async (req) =>
    s.instructionDocs.decline(IdParams.parse(req.params).id),
  );
  app.post('/api/bots/:id/move', async (req) => {
    const id = IdParams.parse(req.params).id;
    const body = BotMove.parse(req.body);
    const before = await s.bots.get(id);
    // Pinning keeps the bot in its place.
    const groupId = body.pinned ? before.groupId : body.groupId;
    if (groupId === before.groupId) return s.bots.move(id, body);
    await s.access.checkPlace(me(req), groupId, before.ownerUserId);
    const bot = await s.bots.move(id, body);
    await placeChanged();
    return bot;
  });
  app.post('/api/bots/:id/archive', async (req) => {
    const { id } = IdParams.parse(req.params);
    const bot = await s.bots.archive(id);
    // An archived bot runs nothing: work it was in the middle of stops rather than going on
    // against a bot that is put away, and later deleted with its folders.
    await s.turns.stopBots([id], 'archived');
    return bot;
  });
  // A paused bot's running work stops at once; a person's waiting message starts on the resume.
  app.post('/api/bots/:id/pause', async (req) => {
    const id = IdParams.parse(req.params).id;
    const { paused } = PauseBody.parse(req.body);
    const bot = await s.bots.setPaused(id, paused);
    if (paused) await s.turns.stopBots([id]);
    else s.turns.schedule();
    return bot;
  });
  app.get('/api/bots/:id/spend', async (req) => {
    const id = IdParams.parse(req.params).id;
    await s.bots.get(id);
    return s.usage.botSpent(id);
  });
  app.post('/api/bots/pause-all', async (req) => {
    const { paused } = PauseBody.parse(req.body);
    const ids = await s.bots.setAllPaused(paused);
    if (paused) await s.turns.stopBots(ids);
    else s.turns.schedule();
    return { count: ids.length };
  });
  app.post('/api/bots/:id/restore', async (req) => s.bots.restore(IdParams.parse(req.params).id));
  app.delete('/api/bots/:id', async (req) => {
    const id = IdParams.parse(req.params).id;
    await requireBotOwner(req, id);
    const doomed = await s.bots.get(id);
    // An archived bot leaves its rooms first, so a room it started is not removed with it.
    if ((await s.bots.get(id)).archivedAt) await s.rooms.removeBot(id);
    // Work started after it was archived (a queued run, say) ends before its rows go.
    await s.turns.stopBots([id], 'archived');
    // Servers it left running on people's computers stop with it; nothing else would stop them.
    await s.personJobs.stopForBot(id).catch(() => {});
    await s.bots.purge(id);
    await s.audit.record(actorOf(req), 'bot.deleted', id, { name: doomed.name });
    await s.ctx.browser.close(id).catch(() => {});
    // Its folders go with it: files, conversations, the browser profile.
    const data = d.config.dataDir;
    for (const dir of [join(data, 'workspaces', 'bots', id), join(data, 'browsers', id)]) {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
    // And its browser's storage in the desktop app, where its sign-ins are when it browses there.
    if (d.config.desktopBrowser && deskAvailable())
      await askDesk({ op: 'forgetBrowser', botId: id }).catch(() => {});
    return { ok: true };
  });
  // The bot's browser as an ordinary window on this computer, for signing in by hand.
  app.post('/api/bots/:id/browser/window', async (req) => {
    const { id } = IdParams.parse(req.params);
    const { url } = z.object({ url: z.string().trim().max(2000).optional() }).parse(req.body ?? {});
    await s.bots.get(id);
    const browser = s.ctx.browser;
    if (!browser.windowAvailable) throw new HttpError(409, 'browser.windowUnavailable');
    try {
      await browser.openWindow(id, url || undefined);
    } catch (err) {
      throw browserHttpError(err);
    }
    return { ok: true };
  });
  app.delete('/api/bots/:id/browser/window', async (req) => {
    await s.ctx.browser.closeWindow(IdParams.parse(req.params).id);
    return { ok: true };
  });
  app.get('/api/bots/:id/audit', async (req) => s.tools.auditFor(IdParams.parse(req.params).id));
  app.get('/api/summaries', async (req) =>
    s.mutes.attach(
      me(req).userId,
      await s.reads.attach(me(req).userId, await s.threads.summaries(await s.access.summaryScope(me(req)))),
    ),
  );
  // Mutes a bot, or turns it on again, for every device of the person: the app stops showing its
  // notifications and the server stops sending them to the person's phones.
  app.put('/api/mutes/:id', async (req) => {
    const { id } = IdParams.parse(req.params);
    const { until, keepCards } = MuteSet.parse(req.body);
    const { userId } = me(req);
    if (!(await s.access.botIds(me(req))).includes(id)) throw new HttpError(403, 'error.botNotShared');
    await s.mutes.mute(userId, id, until ? new Date(until) : null, !!keepCards);
    s.ctx.bus.refresh({ scope: 'mutes', userId });
    return { ok: true };
  });
  app.delete('/api/mutes/:id', async (req) => {
    const { id } = IdParams.parse(req.params);
    const { userId } = me(req);
    await s.mutes.unmute(userId, id);
    s.ctx.bus.refresh({ scope: 'mutes', userId });
    return { ok: true };
  });
  // Marks bots read up to the reply the person had in front of them, or back to unread (null), for
  // every device of theirs. Bots they no longer reach are passed over.
  app.post('/api/reads', async (req) => {
    const body = z
      .object({
        marks: z
          .array(
            z.object({
              botId: z.string().min(1).max(64),
              at: z.string().datetime({ offset: true }).nullable(),
            }),
          )
          .max(500),
      })
      .parse(req.body);
    const { userId } = me(req);
    const reach = new Set(await s.access.botIds(me(req)));
    const changed = await s.reads.mark(
      userId,
      body.marks
        .filter((m) => reach.has(m.botId))
        .map((m) => ({ botId: m.botId, at: m.at ? new Date(m.at) : null })),
    );
    if (changed.length) {
      s.ctx.bus.refresh({ scope: 'reads', userId });
      const read = body.marks.filter((m) => m.at && changed.includes(m.botId)).map((m) => m.botId);
      void s.push
        .readElsewhere(userId, read)
        .catch((err) => req.log.warn({ err }, 'could not update phone counts'));
    }
    return { ok: true };
  });
  app.get('/api/search', async (req) => {
    const q = z
      .object({
        q: z.string().max(200),
        threadId: z.string().min(1).max(64).optional(),
        limit: z.coerce.number().int().min(1).max(500).optional(),
      })
      .parse(req.query);
    const { seen } = await s.access.summaryScope(me(req));
    return s.threads.search(q.q, { threadId: q.threadId, limit: q.limit, seen, noExchanges: true });
  });
  app.get('/api/usage', async (req) => {
    const q = z
      .object({ days: z.coerce.number().int().default(30), bot: z.string().min(1).max(64).optional() })
      .refine((v) => (USAGE_RANGES as readonly number[]).includes(v.days), 'validation.usageRange')
      .parse(req.query);
    return s.usage.report(q.days as UsageRange, q.bot);
  });
  // How much room the bots' folders take; read fresh, so it is asked for only when shown.
  app.get('/api/storage', async () => storageReport(s.ctx));
  // The plan's windows alone, for the meter beside the chat: everyone who talks with a Claude bot
  // spends the same plan, and its limit warnings already reach their conversations.
  // With `bot`, the Claude windows are those of the account that bot runs on.
  // What is kept older than a few minutes is read again in the background, with no turn running;
  // the meter hears of the new windows through the realtime refresh.
  app.get('/api/usage/plan', async (req) => {
    const q = z.object({ bot: z.string().min(1).max(64).optional() }).parse(req.query);
    const bot = q.bot ? await s.bots.get(q.bot).catch(() => null) : null;
    if (!q.bot || bot?.engine === 'claude') void s.usage.refreshClaude(bot?.id);
    return { plan: (await s.usage.plan(true, q.bot)) ?? null };
  });
  app.get('/api/today', async (req) => {
    // Every bot's level is read once, for what the person may talk with and what they may change.
    const levels = [...(await s.access.levels(me(req)))];
    const reach = (wanted: BotLevel) => levels.filter(([, l]) => atLeast(l, wanted)).map(([id]) => id);
    const notes: MemoryReach = {
      userId: me(req).userId,
      botIds: reach('edit'),
      places: await s.memory.placesFor(me(req).userId, managesServer(me(req).role)),
    };
    return {
      ...(await s.usage.today(canAdminister(me(req).role) ? undefined : reach('chat'))),
      staleMemory: (await s.memory.stale(new Date(), notes)).length,
      expiredMemory: (await s.memory.expired(new Date(), notes)).length,
      pendingMemory: (await s.memory.pending(notes)).length,
      pendingSkills: (await s.skills.changes(skillReach(req))).length,
      openFlags: await s.memoryFlags.openCount(notes),
      canaryAlarms: await s.canary.open(me(req).userId),
      week: await s.usage.week(me(req).userId),
    };
  });

  // A bot as an API: send it a message from a script and get its reply when the turn ends (or the
  // turn's id to ask again later when the wait runs out).
  app.post('/api/bots/:id/ask', async (req, reply) => {
    const id = IdParams.parse(req.params).id;
    const body = z
      .object({
        text: z.string().trim().min(1).max(100_000),
        threadId: z.string().min(1).max(64).optional(),
        wait: z.number().int().min(0).max(600).default(300),
      })
      .parse(req.body);
    const result = await s.botApi.ask(id, body.text, {
      threadId: body.threadId,
      waitMs: body.wait * 1000,
      userId: me(req).userId,
    });
    return reply.code(result.status === 'running' ? 202 : 200).send(result);
  });
  // How many turns run now, so the desktop app can ask before quitting stops them. It also says how
  // long ago a bot last used the person's Mac, so the desktop app keeps the screen on meanwhile.
  app.get('/api/turns/running', async () => ({
    count: s.turns.runningCount(),
    personComputerIdleMs: s.ctx.personComputer?.idleMs() ?? null,
  }));
  // What a turn changed in its bot's own world, and putting it back: only the person whose turn it
  // was, admins included; the handler keeps each person to their own.
  app.get('/api/threads/:id/turn-changes', async (req) =>
    s.changes.pending(IdParams.parse(req.params).id, me(req).userId),
  );
  app.get('/api/threads/:id/action-log', async (req) =>
    s.changes.log(IdParams.parse(req.params).id, me(req).userId),
  );
  app.get('/api/turns/:id/changes', async (req) =>
    s.changes.preview(IdParams.parse(req.params).id, me(req).userId),
  );
  app.get('/api/turn-changes/:id/diff', async (req) =>
    s.changes.fileDiff(IdParams.parse(req.params).id, me(req).userId),
  );
  app.post('/api/turns/:id/undo', async (req) =>
    s.changes.undo(IdParams.parse(req.params).id, me(req).userId, await s.settings.translator()),
  );
  app.get('/api/turns/:id/result', async (req, reply) => {
    const q = z.object({ wait: z.coerce.number().int().min(0).max(600).default(0) }).parse(req.query);
    const result = await s.botApi.result(IdParams.parse(req.params).id, q.wait * 1000);
    return reply.code(result.status === 'running' ? 202 : 200).send(result);
  });
  app.get('/api/usage/turns.csv', async (req, reply) => {
    const q = z
      .object({ days: z.coerce.number().int().default(30) })
      .refine((v) => (USAGE_RANGES as readonly number[]).includes(v.days), 'validation.usageRange')
      .parse(req.query);
    const csv = await s.usage.csv(q.days as UsageRange);
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="leafbot-usage-${q.days}d.csv"`)
      .send(csv);
  });

  // What the person's other AI tools on this computer have that LeafBot does not: skills and remote
  // MCP servers. Only when the server runs on the person's own computer, whose home folder it is.
  const foundSetup = async () =>
    findSetup({
      skills: (await s.skills.list()).map((k) => k.name),
      urls: (await s.connections.list()).map((c) => c.url),
    });
  app.get('/api/setup-import', async () => {
    if (!d.config.onUserComputer) return { available: false, skills: [], servers: [] };
    const found = await foundSetup();
    return {
      available: true,
      skills: found.skills.map(({ body: _b, ...k }) => k),
      servers: found.servers,
    };
  });
  // Folders the person's coding tools work in, each one a bot could be made to work in.
  app.get('/api/setup-import/projects', async () => {
    if (!d.config.onUserComputer) return { available: false, projects: [] };
    const bots = await s.bots.list({ includeArchived: true });
    const dirs = bots.map((b) => b.projectDir).filter((p): p is string => !!p);
    return { available: true, projects: await findProjects({ dirs }, { dataDir: d.config.dataDir }) };
  });
  app.post('/api/setup-import', async (req) => {
    if (!d.config.onUserComputer) throw new HttpError(404, 'error.notFound');
    const body = z
      .object({
        skills: z.array(z.string().max(64)).max(200).default([]),
        servers: z.array(z.string().max(2000)).max(100).default([]),
      })
      .parse(req.body);
    const found = await foundSetup();
    let skills = 0;
    let servers = 0;
    // Brought in switched off: no bot gets them until the person turns them on.
    for (const k of found.skills.filter((x) => body.skills.includes(x.name))) {
      await s.skills.create({ name: k.name, description: k.description, body: k.body, botIds: [] });
      skills++;
    }
    for (const c of found.servers.filter((x) => body.servers.includes(x.url))) {
      await s.connections.create(
        { name: c.name, url: c.url, auth: 'none', catalogId: null, allBots: false, botIds: [] },
        me(req).userId,
      );
      servers++;
    }
    return { skills, servers };
  });
  // Content sealed at rest: the switch, and how far the stored rows are converted.
  app.get('/api/content-encryption', async () => s.contentSeal.status());
  app.put('/api/content-encryption', async (req) => {
    await s.contentSeal.set(z.object({ on: z.boolean() }).parse(req.body).on);
    return s.contentSeal.status();
  });

  /**
   * The asker's own Mac: the one the server runs on for the owner, else the one their desktop app
   * offers from afar. `device` names the latter.
   */
  const macOf = (req: FastifyRequest) => {
    const { userId } = me(req);
    const local = userId === OWNER_ID ? (s.ctx.personComputer ?? null) : null;
    if (local) return { computer: local, device: null };
    const computer = s.ctx.macs?.for(userId) ?? null;
    return computer ? { computer, device: s.ctx.macs?.device(userId) ?? null } : null;
  };
  // Teaching a task by showing it, in the bot's browser or in any app on the person's own
  // computer; the steps come back as a skill draft.
  const computerTeaching = new ComputerTeaching();
  const trOf = async () => {
    const t = await s.settings.translator();
    return { t, tr: t as unknown as (key: string, params?: Record<string, string | number>) => string };
  };
  app.post('/api/bots/:id/teach', async (req) => {
    const bot = await s.bots.get(IdParams.parse(req.params).id);
    const { where } = TeachStart.parse(req.body ?? {});
    const { userId } = me(req);
    if (d.services.ctx.browser.teaching(bot.id) !== null || computerTeaching.active(bot.id, userId))
      throw new HttpError(409, 'error.teachActive');
    if (where === 'computer') {
      const mac = macOf(req);
      if (!mac) throw new HttpError(409, 'error.teachNoComputer');
      // A bot at work would take the same screen the person is about to show.
      if (s.turns.botWorking(bot.id)) throw new HttpError(409, 'error.teachBotBusy');
      try {
        await computerTeaching.start(bot.id, bot.name, userId, mac.computer);
      } catch (err) {
        throw teachComputerError(err);
      }
      return { steps: 0 };
    }
    if (!d.services.ctx.browser.available) throw new HttpError(409, 'error.teachNoBrowser');
    await d.services.ctx.browser.startTeaching(bot.id);
    return { steps: 0 };
  });
  app.get('/api/bots/:id/teach', async (req): Promise<TeachStatus> => {
    const id = IdParams.parse(req.params).id;
    const { userId } = me(req);
    if (computerTeaching.active(id, userId)) {
      const lesson = await computerTeaching.read(id, userId);
      if (!lesson) return { steps: null, where: null };
      // The recording was lost with its computer: said once, and nothing of it is kept.
      if (lesson.lost) return { steps: null, where: null, lost: true };
      const { tr } = await trOf();
      return {
        steps: lesson.steps.length,
        where: 'computer',
        lines: stepLines(lesson.steps, tr).slice(-MAX_LINES),
        ...(lesson.ended && { ended: true }),
      };
    }
    const steps = d.services.ctx.browser.teaching(id);
    return { steps, where: steps === null ? null : 'browser' };
  });
  app.post('/api/bots/:id/teach/stop', async (req) => {
    const bot = await s.bots.get(IdParams.parse(req.params).id);
    const { goal } = z.object({ goal: z.string().trim().max(500).default('') }).parse(req.body ?? {});
    const { userId } = me(req);
    const onComputer = computerTeaching.active(bot.id, userId);
    const steps = onComputer
      ? await computerTeaching.stop(bot.id, userId)
      : d.services.ctx.browser.stopTeaching(bot.id);
    if (!steps?.length)
      throw new HttpError(409, onComputer ? 'error.teachNothingComputer' : 'error.teachNothing');
    const { t, tr } = await trOf();
    const description = goal || t('teach.defaultGoal');
    return {
      name: skillSlug(goal) || 'taught-task',
      description,
      body: [
        t(onComputer ? 'teach.appIntro' : 'teach.intro', { goal: description }),
        '',
        stepsText(steps, tr),
        '',
        t('teach.outro'),
      ].join('\n'),
      steps: steps.length,
      // Kept with the skill, so the task can be replayed without the model: only what was shown in
      // the bot's browser, which is what a replay drives.
      taught: onComputer ? [] : steps,
    };
  });
  // The other way to teach: a written procedure or a narrated recording. Each file is read on its
  // own (a document as text, a recording as its narration), then one call drafts the skill.
  app.post('/api/bots/:id/teach/source', async (req) => {
    const id = IdParams.parse(req.params).id;
    await s.access.requireBot(me(req), id, 'edit');
    const { name } = z.object({ name: z.string().min(1).max(300) }).parse(req.query);
    if (!(req.body instanceof Readable)) throw new HttpError(415, 'error.uploadType');
    const locale = pickLocale(req.headers['accept-language'], await s.settings.locale());
    return new TeachSources(d.transcribe, d.config.ffmpegPath).read(name, req.body, locale);
  });
  app.post('/api/bots/:id/teach/draft', async (req) => {
    const bot = await s.bots.get(IdParams.parse(req.params).id);
    const viewer = me(req);
    await s.access.requireBot(viewer, bot.id, 'edit');
    const input = TeachDraftRequest.parse(req.body ?? {});
    if (!input.sources.length && !input.notes) throw new HttpError(400, 'error.teachDraftNothing');
    const locale = pickLocale(req.headers['accept-language'], await s.settings.locale());
    return s.teachDraft.draft(bot, viewer.userId, input, locale);
  });
  // Does a taught skill again in the bot's browser without the model; the answer says where it
  // stopped, if it did, so the person can hand the rest to the bot.
  app.post('/api/bots/:id/skills/:skillId/replay', async (req) => {
    const p = z.object({ id: z.string().min(1), skillId: z.string().min(1) }).parse(req.params);
    const bot = await s.bots.get(p.id);
    const skill = await s.skills.get(p.skillId, me(req).userId);
    if (!skill.botIds.includes(bot.id)) throw notFound('skill');
    if (!skill.steps?.length) throw new HttpError(409, 'error.notTaught');
    if (!d.services.ctx.browser.available) throw new HttpError(409, 'error.teachNoBrowser');
    if (await s.bots.isPaused(bot)) throw new HttpError(409, 'error.botPaused', { bot: bot.name });
    // The steps would cross the bot's own browser calls in a turn under way.
    if (s.turns.botWorking(bot.id) || d.services.ctx.browser.state(bot.id).status === 'bot') {
      throw new HttpError(409, 'browser.busy');
    }
    const t = await s.settings.translator();
    const tr = t as unknown as (key: string, params?: Record<string, string | number>) => string;
    await s.skills.markUsed(skill.id);
    return replaySteps(d.services.ctx.browser, bot.id, skill.steps, tr);
  });

  // The looks at a bot's conversations with people from outside, of the conversations the viewer sees.
  app.get('/api/bots/:id/evaluations', async (req) => {
    const id = IdParams.parse(req.params).id;
    const q = EvaluationQuery.parse(req.query);
    const viewer = me(req);
    await s.access.requireBot(viewer, id, 'chat');
    return s.evaluations.list(id, (ids) => s.access.visibleThreads(viewer, ids), {
      flagged: q.flagged === '1',
      limit: q.limit,
    });
  });
  app.get('/api/bots/:id/evaluations.csv', async (req, reply) => {
    const id = IdParams.parse(req.params).id;
    const viewer = me(req);
    await s.access.requireBot(viewer, id, 'chat');
    const t = await s.settings.translator();
    const text = await s.evaluations.csv(id, (ids) => s.access.visibleThreads(viewer, ids), t);
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', 'attachment; filename="evaluations.csv"')
      .send(text);
  });
  // Bots' tables: the person reads, corrects and clears what a bot keeps there.
  app.get('/api/bots/:id/tables', async (req) => s.tables.list(IdParams.parse(req.params).id));
  app.get('/api/tables/:id/rows', async (req) => s.tables.rows(IdParams.parse(req.params).id));
  app.get('/api/tables/:id/rows.csv', async (req, reply) => {
    const t = await s.settings.translator();
    const { name, text } = await s.tables.csv(
      IdParams.parse(req.params).id,
      t('tool.tableYes'),
      t('tool.tableNo'),
    );
    // The table's own name, in any letters, with a plain fallback for older clients.
    const file = `${name.replace(/[\\/:*?"<>|]|\p{Cc}/gu, '_')}.csv`;
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header(
        'content-disposition',
        `attachment; filename="table.csv"; filename*=UTF-8''${encodeURIComponent(file)}`,
      )
      .send(text);
  });
  /** A row the person adds or fills in can be work a routine picks up; the row is saved whether or not one starts. */
  const rowsForRoutines = async (tableId: string, rows: TableRow[], req: FastifyRequest) => {
    await s.routines
      .runFromTableRows(await s.tables.get(tableId), rows, me(req).userId)
      .catch((err) => console.error(`Routines for table ${tableId} failed to start`, err));
  };
  app.post('/api/tables/:id/rows', async (req) => {
    const id = IdParams.parse(req.params).id;
    const rows = await s.tables.addRows(id, [RowValues.parse(req.body)], me(req).userId);
    await rowsForRoutines(id, rows, req);
    return rows[0];
  });
  app.patch('/api/tables/:id/rows/:rowId', async (req) => {
    const p = z.object({ id: z.string(), rowId: z.string() }).parse(req.params);
    const row = await s.tables.updateRow(p.id, p.rowId, RowValues.parse(req.body), me(req).userId);
    await rowsForRoutines(p.id, [row], req);
    return row;
  });
  app.delete('/api/tables/:id/rows/:rowId', async (req) => {
    const p = z.object({ id: z.string(), rowId: z.string() }).parse(req.params);
    return { deleted: await s.tables.deleteRows(p.id, [p.rowId]) };
  });
  // Letting another bot into a table puts its rows before everyone who talks to that bot, so it
  // takes the right to change both bots; taking it back takes only the table's.
  app.get('/api/tables/:id/shares', async (req) => s.tables.shares(IdParams.parse(req.params).id));
  app.put('/api/tables/:id/shares/:botId', async (req) => {
    const p = z.object({ id: z.string(), botId: z.string() }).parse(req.params);
    const level = await s.access.level(me(req), p.botId);
    if (level === 'none') throw notFound('bot');
    if (level !== 'edit') throw new HttpError(403, 'error.tableShareEdit');
    return s.tables.share(p.id, p.botId, TableShareSet.parse(req.body ?? {}).write, me(req).userId);
  });
  app.delete('/api/tables/:id/shares/:botId', async (req) => {
    const p = z.object({ id: z.string(), botId: z.string() }).parse(req.params);
    await s.tables.unshare(p.id, p.botId);
    return { ok: true };
  });
  app.put('/api/tables/:id/view', async (req) =>
    s.tables.setView(IdParams.parse(req.params).id, TableView.parse(req.body)),
  );
  app.delete('/api/tables/:id', async (req) => {
    await s.tables.remove(IdParams.parse(req.params).id);
    return { ok: true };
  });

  // Dashboards: each person sees the tiles of the bots they may talk with; the service keeps to that.
  app.get('/api/dashboards', async (req) => s.dashboards.list({ userId: me(req).userId }));
  app.get('/api/dashboards/:id', async (req) =>
    s.dashboards.view(IdParams.parse(req.params).id, { userId: me(req).userId }),
  );
  app.delete('/api/dashboards/:id', async (req) => {
    await s.dashboards.remove(IdParams.parse(req.params).id, me(req).userId);
    return { ok: true };
  });
  app.delete('/api/dashboard-tiles/:id', async (req) => {
    await s.dashboards.removeTile(IdParams.parse(req.params).id, me(req).userId);
    return { ok: true };
  });
  // One step from the tile menu ({direction}), or straight to where it was dropped ({beforeId},
  // null for last); the step stays for the phone app and older ones.
  app.post('/api/dashboard-tiles/:id/move', async (req) => {
    const body = z
      .union([
        z.object({ direction: z.enum(['earlier', 'later']) }),
        z.object({ beforeId: z.string().min(1).nullable() }),
      ])
      .parse(req.body);
    const id = IdParams.parse(req.params).id;
    if ('direction' in body) await s.dashboards.moveTile(id, body.direction, me(req).userId);
    else await s.dashboards.placeTile(id, body.beforeId, me(req).userId);
    return { ok: true };
  });

  // The board: tickets the person and the bots work from.
  // The board: a person sees the tickets they opened and those of bots they may talk with; they
  // change those they opened or whose bot they may change.
  const seesTicket = (p: Principal, ticket: Ticket, levels: Map<string, BotLevel>) =>
    canAdminister(p.role) ||
    ticket.createdByUserId === p.userId ||
    (!!ticket.assigneeBotId && atLeast(levels.get(ticket.assigneeBotId) ?? 'none', 'chat'));
  const ticketFor = async (req: FastifyRequest, id: string, change: boolean) => {
    const p = me(req);
    const ticket = await s.tickets.get(id);
    const levels = await s.access.levels(p);
    if (!seesTicket(p, ticket, levels)) throw notFound('ticket');
    const mayChange =
      canAdminister(p.role) ||
      ticket.createdByUserId === p.userId ||
      (!!ticket.assigneeBotId && atLeast(levels.get(ticket.assigneeBotId) ?? 'none', 'edit'));
    if (change && !mayChange) throw new HttpError(403, 'error.botEditOnly');
    return ticket;
  };
  /** A ticket goes only to a bot the person may talk with. */
  const checkAssignee = async (req: FastifyRequest, botId: string | null | undefined) => {
    if (botId) await s.access.requireBot(me(req), botId, 'chat');
  };
  app.get('/api/tickets', async (req) => {
    const levels = await s.access.levels(me(req));
    return (await s.tickets.list()).filter((tk) => seesTicket(me(req), tk, levels));
  });
  app.post('/api/tickets', async (req) => {
    const body = TicketCreate.parse(req.body);
    await checkAssignee(req, body.assigneeBotId);
    return s.tickets.create(body, 'user', true, me(req).userId);
  });
  app.patch('/api/tickets/:id', async (req) => {
    const id = IdParams.parse(req.params).id;
    const body = TicketUpdate.parse(req.body);
    await ticketFor(req, id, true);
    await checkAssignee(req, body.assigneeBotId);
    return s.tickets.update(id, body);
  });
  app.delete('/api/tickets/:id', async (req) => {
    const id = IdParams.parse(req.params).id;
    await ticketFor(req, id, true);
    await s.tickets.remove(id);
    return { ok: true };
  });
  app.post('/api/tickets/:id/comments', async (req) => {
    const id = IdParams.parse(req.params).id;
    await ticketFor(req, id, false);
    return s.tickets.comment(id, TicketCommentCreate.parse(req.body).text);
  });
  // Files on a ticket: those who may change the ticket add and take them off, those who see it open
  // them. A file of a bot's folders is put on only by someone who may open it there.
  const TicketFileParams = z.object({ id: z.string().min(1).max(64), fileId: z.string().min(1).max(64) });
  app.post('/api/tickets/:id/files', async (req) => {
    const id = IdParams.parse(req.params).id;
    const { name } = z.object({ name: z.string().min(1).max(500) }).parse(req.query);
    if (!(req.body instanceof Readable)) throw new HttpError(415, 'error.uploadType');
    await ticketFor(req, id, true);
    const dir = ticketFolder(d.config.dataDir, id);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const saved = await saveUpload(dir, name, req.body);
    return s.tickets.addFile(
      id,
      {
        name: saved.name,
        size: saved.size,
        botId: null,
        path: relative(resolve(d.config.dataDir, 'workspaces'), join(dir, saved.name)),
      },
      'user',
    );
  });
  app.post('/api/tickets/:id/files/library', async (req) => {
    const id = IdParams.parse(req.params).id;
    const body = TicketFileAttach.parse(req.body);
    await ticketFor(req, id, true);
    await s.access.requireBot(me(req), body.botId, 'chat');
    const { full, st } = await libraryFile(body.botId, body.path, me(req));
    return s.tickets.addFile(
      id,
      {
        name: basename(full),
        size: st.size,
        botId: body.botId,
        path: relative(realpathSync(resolve(d.config.dataDir, 'workspaces')), full),
      },
      'user',
    );
  });
  app.get('/api/tickets/:id/files/:fileId', async (req, reply) => {
    const { id, fileId } = TicketFileParams.parse(req.params);
    const { inline } = z.object({ inline: z.enum(['1']).optional() }).parse(req.query);
    await ticketFor(req, id, false);
    const file = await s.tickets.fileRow(id, fileId);
    let full: string;
    let st;
    if (file.botId) {
      ({ full, st } = await libraryFile(file.botId, file.path));
    } else {
      try {
        full = realpathSync(join(d.config.dataDir, 'workspaces', file.path));
        if (!full.startsWith(realpathSync(ticketFolder(d.config.dataDir, id)) + sep))
          throw new Error('outside');
        st = statSync(full);
        if (!st.isFile()) throw new Error('not a file');
      } catch {
        throw new HttpError(404, 'error.fileMissing');
      }
    }
    // As in the library: only pictures, PDFs, sound and video may show on the page.
    const type = inline ? INLINE_TYPES[extname(full).toLowerCase()] : undefined;
    if (type === 'image/svg+xml') {
      reply.header(
        'content-security-policy',
        "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'",
      );
    }
    reply.header(
      'content-disposition',
      `${type ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file.name)}`,
    );
    reply.header('x-content-type-options', 'nosniff');
    reply.header('cache-control', 'no-cache');
    reply.header('content-length', st.size);
    return reply.type(type ?? 'application/octet-stream').send(createReadStream(full));
  });
  app.delete('/api/tickets/:id/files/:fileId', async (req) => {
    const { id, fileId } = TicketFileParams.parse(req.params);
    await ticketFor(req, id, true);
    return s.tickets.removeFile(id, fileId);
  });

  // Plugins: read first, so the person sees what each would add, then installed as connections
  // and skills.
  app.post('/api/plugins/preview', async (req) =>
    s.plugins.preview(z.object({ url: z.string().min(1).max(2000) }).parse(req.body).url),
  );
  app.post('/api/plugins/install', async (req) =>
    s.plugins.install(PluginInstall.parse(req.body), me(req).userId),
  );
  app.get('/api/skills', async (req) => s.skills.list(me(req).userId));
  // The skills the ready-made bots bring, to read and add one by one, and their routines' words.
  app.get('/api/starter-catalog', async () => s.starterKits.catalog());
  app.post('/api/starter-catalog/skills/:name', async (req) => {
    const { name } = z.object({ name: z.string().max(64) }).parse(req.params);
    const { botIds } = z.object({ botIds: z.array(z.string()).max(500).default([]) }).parse(req.body ?? {});
    // Turning a skill on for a bot changes the bot.
    for (const botId of botIds) await s.access.requireBot(me(req), botId, 'edit');
    return s.starterKits.addSkill(name, botIds, me(req).userId);
  });
  app.post('/api/skills', async (req) => {
    const body = SkillCreate.parse(req.body);
    // Turning a team skill on for a bot changes the bot; a personal one changes only the owner's turns.
    for (const botId of body.botIds ?? [])
      await s.access.requireBot(me(req), botId, body.scope === 'personal' ? 'chat' : 'edit');
    return s.skills.create(body, me(req).userId);
  });
  // A skill file from a link (a GitHub page of a SKILL.md, or any https address); read here, so
  // the page is not stopped by the other site's rules on who may read it.
  app.post('/api/skills/fetch', async (req) =>
    fetchSkillFile(z.object({ url: z.string().min(1).max(2000) }).parse(req.body).url),
  );
  /**
   * A team skill is changed by whoever made it and by those who look after the server. A personal
   * one is its owner's alone, and does not exist for anyone else.
   */
  const ownSkill = async (req: FastifyRequest, id: string) => {
    const p = me(req);
    const [row] = await s.ctx.db
      .select({ by: schema.skills.createdByUserId, scope: schema.skills.scope, owner: schema.skills.userId })
      .from(schema.skills)
      .where(eq(schema.skills.id, id))
      .limit(1);
    if (!row) throw notFound('skill');
    if (row.scope === 'personal') {
      if (row.owner !== p.userId) throw notFound('skill');
      return;
    }
    if (!canAdminister(p.role) && row.by !== p.userId) throw new HttpError(403, 'error.adminOnly');
  };
  // Copies between a person's own skills and the team's; each is the person's own doing.
  app.post('/api/skills/:id/share', async (req) => {
    const id = IdParams.parse(req.params).id;
    // The team copy is turned on only for the bots the person may change.
    const mine = await s.skills.get(id, me(req).userId);
    const botIds: string[] = [];
    for (const botId of mine.botIds) {
      if (
        await s.access.requireBot(me(req), botId, 'edit').then(
          () => true,
          () => false,
        )
      )
        botIds.push(botId);
    }
    return s.skills.share(id, me(req).userId, botIds);
  });
  app.post('/api/skills/:id/personal-copy', async (req) =>
    s.skills.personalCopy(IdParams.parse(req.params).id, me(req).userId),
  );
  app.patch('/api/skills/:id', async (req) => {
    const id = IdParams.parse(req.params).id;
    await ownSkill(req, id);
    return s.skills.update(id, SkillUpdate.parse(req.body));
  });
  app.delete('/api/skills/:id', async (req) => {
    const id = IdParams.parse(req.params).id;
    await ownSkill(req, id);
    await s.skills.remove(id);
    return { ok: true };
  });
  // Changes bots found for skills the person may not change, for those who decide on each skill.
  app.get('/api/skill-changes', async (req) => s.skills.changes(skillReach(req)));
  app.post('/api/skill-changes/:id/accept', async (req) =>
    s.skills.acceptChange(IdParams.parse(req.params).id, skillReach(req)),
  );
  app.post('/api/skill-changes/:id/reject', async (req) => {
    await s.skills.rejectChange(IdParams.parse(req.params).id, skillReach(req));
    return { ok: true };
  });
  app.put('/api/skills/:id/bots/:botId', async (req) => {
    const p = z.object({ id: z.string().min(1), botId: z.string().min(1) }).parse(req.params);
    // Another person's own skill is not found; a team skill is as it was.
    const skill = await s.skills.get(p.id, me(req).userId);
    // Turning a team skill on or off for a bot changes the bot; a personal one only the owner's turns.
    if (skill.scope !== 'personal') await s.access.requireBot(me(req), p.botId, 'edit');
    await s.skills.setBot(p.id, p.botId, SkillBot.parse(req.body).on);
    return s.skills.get(p.id);
  });

  // Each person sees the team spaces open to them and their own Private folders, and which closed
  // spaces they asked to join.
  app.get('/api/groups', async (req) => {
    const viewer = me(req);
    const asked = new Set(await s.bots.requestedSpaces(viewer.userId));
    return (await s.bots.listGroups())
      .filter((g) => seesGroup(viewer, g))
      .map((g) => (asked.has(g.id) ? { ...g, requested: true } : g));
  });
  /** A group the person may change: a folder of their own, or a team space when they look after the server. */
  const ownGroup = async (req: FastifyRequest) => {
    const group = await s.bots.getGroup(IdParams.parse(req.params).id);
    if (!seesGroup(me(req), group)) throw notFound('group');
    if (group.ownerUserId ? group.ownerUserId !== me(req).userId : !canAdminister(me(req).role)) {
      throw new HttpError(403, group.ownerUserId ? 'error.folderNotYours' : 'error.adminOnly');
    }
    return group;
  };
  app.post('/api/groups', async (req) => {
    const body = GroupCreate.parse(req.body);
    if (!body.space) return s.bots.createGroup(body.name, { ownerUserId: me(req).userId });
    requireAdmin(me(req));
    return s.bots.createGroup(body.name, { kind: body.kind });
  });
  app.patch('/api/groups/:id', async (req) => {
    const group = await ownGroup(req);
    const patch = GroupUpdate.parse(req.body);
    if (patch.kind !== undefined || patch.membersEdit !== undefined) {
      await s.bots.setSpace(group.id, patch);
      await placeChanged();
    }
    return patch.name ? s.bots.renameGroup(group.id, patch.name) : s.bots.getGroup(group.id);
  });
  app.put('/api/groups/:id/members', async (req) => {
    const group = await s.bots.setSpaceMembers(
      IdParams.parse(req.params).id,
      SpaceMembersChange.parse(req.body),
    );
    await placeChanged();
    return group;
  });
  /** A team space the asking person knows of; a secret one stays unknown to those outside it. */
  const knownSpace = async (req: FastifyRequest) => {
    const group = await s.bots.getGroup(IdParams.parse(req.params).id);
    if (group.ownerUserId || !seesGroup(me(req), group)) throw notFound('group');
    return group;
  };
  // An open space is joined at once; a closed one is asked for, and those who look after the server
  // are told. They themselves join any space at once.
  app.post('/api/groups/:id/join', async (req) => {
    const viewer = me(req);
    const group = await knownSpace(req);
    if (group.memberIds?.includes(viewer.userId)) return { state: 'joined' as const };
    if (group.kind === 'open' || canAdminister(viewer.role)) {
      await s.bots.setSpaceMembers(group.id, { add: [viewer.userId] });
      await placeChanged();
      return { state: 'joined' as const };
    }
    if (await s.bots.requestSpace(group.id, viewer.userId)) {
      void s.push.spaceRequest(viewer.userId, group.name);
    }
    return { state: 'requested' as const };
  });
  // Leaving takes back a request to join too.
  app.post('/api/groups/:id/leave', async (req) => {
    const viewer = me(req);
    const group = await knownSpace(req);
    await s.bots.dropSpaceRequest(group.id, viewer.userId);
    if (group.memberIds?.includes(viewer.userId)) {
      await s.bots.setSpaceMembers(group.id, { remove: [viewer.userId] });
      await placeChanged();
    }
    return { ok: true };
  });
  app.get('/api/space-requests', async () => s.bots.spaceRequests());
  app.post('/api/space-requests/:id', async (req) => {
    const { decision } = SpaceRequestAnswer.parse(req.body);
    await s.bots.answerSpaceRequest(IdParams.parse(req.params).id, decision === 'allow');
    if (decision === 'allow') await placeChanged();
    return { ok: true };
  });
  app.post('/api/groups/:id/move', async (req) =>
    s.bots.moveGroup((await ownGroup(req)).id, GroupMove.parse(req.body)),
  );
  app.post('/api/groups/:id/pause', async (req) => {
    const id = (await ownGroup(req)).id;
    const { paused } = PauseBody.parse(req.body);
    const group = await s.bots.setGroupPaused(id, paused);
    if (paused) await s.turns.stopBots(await s.bots.groupBotIds(id));
    else s.turns.schedule();
    return group;
  });
  // Its bots go back to their owners' Private: a team space's people no longer reach them.
  app.delete('/api/groups/:id', async (req) => {
    await s.bots.deleteGroup((await ownGroup(req)).id);
    await placeChanged();
    return { ok: true };
  });

  // Threads and messages
  app.get('/api/bots/:id/threads', async (req) => {
    const id = IdParams.parse(req.params).id;
    return s.threads.list(id, await s.access.listScope(me(req), id));
  });
  app.get('/api/bots/:id/main-thread', async (req) => {
    const id = IdParams.parse(req.params).id;
    await s.bots.get(id);
    return s.threads.main(id, me(req).userId);
  });
  app.post('/api/bots/:id/threads', async (req) => {
    const id = IdParams.parse(req.params).id;
    await s.bots.get(id);
    return s.threads.create(id, { title: ThreadCreate.parse(req.body ?? {}).title, userId: me(req).userId });
  });
  app.get('/api/threads/:id', async (req) => s.threads.get(IdParams.parse(req.params).id));
  app.patch('/api/threads/:id', async (req) => {
    const id = IdParams.parse(req.params).id;
    const body = z
      .object({
        title: z.string().max(120).optional(),
        goal: z.string().trim().max(2000).optional(),
        archived: z.boolean().optional(),
        /** Until when it stays out of the list; null brings it back. */
        snoozedUntil: z.iso
          .datetime({ offset: true })
          .refine((v) => new Date(v).getTime() > Date.now(), 'validation.snoozeFuture')
          .nullable()
          .optional(),
        pinned: z.boolean().optional(),
        /** One emoji (with its joiners and modifiers), or '' for none. */
        icon: z
          .string()
          .max(16)
          .refine((v) => v === '' || /^\p{Extended_Pictographic}/u.test(v), 'validation.emoji')
          .optional(),
      })
      .parse(req.body);
    if (body.icon !== undefined) await s.threads.setIcon(id, body.icon);
    if (body.title !== undefined) await s.threads.rename(id, body.title);
    if (body.archived !== undefined) await s.threads.archive(id, body.archived);
    if (body.snoozedUntil !== undefined)
      await s.threads.snooze(id, body.snoozedUntil ? new Date(body.snoozedUntil) : null);
    if (body.pinned !== undefined) await s.threads.pinInList(id, body.pinned);
    if (body.goal !== undefined) await s.threads.setGoal(id, body.goal);
    return s.threads.get(id);
  });
  /** Deletes a conversation with its turns, its folder and its staged uploads. */
  const deleteThread = (id: string, botId: string) => s.retention.deleteThread(id, botId);
  app.delete('/api/threads/:id', async (req) => {
    const id = IdParams.parse(req.params).id;
    const { botId } = await s.threads.row(id);
    await deleteThread(id, botId);
    await s.audit.record(actorOf(req), 'thread.deleted', id, { fields: [`bot:${botId}`] });
    return { ok: true };
  });
  // Every conversation of a bot but its main one: a clean slate without losing the bot.
  app.delete('/api/bots/:id/threads', async (req) => {
    const id = IdParams.parse(req.params).id;
    await s.bots.get(id);
    // Only the person's own conversations: the bot's own work and others' stay.
    const { userId } = me(req);
    const main = await s.threads.main(id, userId);
    const others = (await s.threads.list(id, { userId, botWork: false })).filter((th) => th.id !== main.id);
    for (const th of others) {
      await deleteThread(th.id, id);
      await s.audit.record(actorOf(req), 'thread.deleted', th.id, { fields: [`bot:${id}`] });
    }
    return { deleted: others.length };
  });
  app.get('/api/threads/:id/messages', async (req) => {
    const id = IdParams.parse(req.params).id;
    // A client asks for a smaller page to draw a conversation sooner; one that does not gets the
    // full page, which installed apps count on to tell whether older messages are left.
    const { before, limit } = z
      .object({
        before: z.string().max(100).optional(),
        limit: z.coerce.number().int().min(1).max(MESSAGE_PAGE).optional(),
      })
      .parse(req.query);
    await s.threads.row(id);
    return s.threads.messages(id, { before, limit });
  });
  // What the bot has written so far of the reply it is writing now, for a client that missed some
  // of it (a reconnect, a page opened mid-reply); null when nothing runs there.
  app.get('/api/threads/:id/live', async (req) => {
    const id = IdParams.parse(req.params).id;
    await s.threads.row(id);
    return { live: s.turns.liveText(id) };
  });
  app.post('/api/threads/:id/messages', async (req, reply) => {
    const id = IdParams.parse(req.params).id;
    const thread = await s.threads.row(id);
    // A room has its members answer in turn, not the one bot its thread points at.
    if (thread.kind === 'room') {
      const { message, created } = await s.rooms.post(id, RoomSend.parse(req.body), me(req).userId);
      return reply.code(created ? 201 : 200).send(message);
    }
    const { offline, spoken, chrome, ...body } = SendMessage.parse(req.body);
    // Sent from the side panel of the writer's Chrome while it shares it: that turn may read the tabs
    // of that Chrome. Only a panel of the writer that is connected and sharing now counts.
    const chromePanel = chrome && s.ctx.chromes?.shares(chrome, me(req).userId) ? chrome : undefined;
    const { message, created } = await s.inbox.send(id, {
      ...body,
      userId: me(req).userId,
      ...(chromePanel && { chromePanel }),
      // Kept on the message, so the conversation shows it was held while the app was offline, or
      // said aloud in a call.
      ...((offline || spoken) && {
        props: { ...(offline && { sentOffline: true }), ...(spoken && { spoken: true }) },
      }),
    });
    return reply.code(created ? 201 : 200).send(message);
  });

  /** A message still waiting for its turn, or a 409 once the bot has started on it. */
  const queuedMessage = async (id: string) => {
    const m = await s.threads.message(id);
    if (m.role !== 'user' || m.author !== 'user' || !m.turnId || !m.props.queued) {
      throw new HttpError(409, 'error.messageStarted');
    }
    return m;
  };

  // Change a message the bot has not started on yet; its turn takes the new text.
  app.patch('/api/messages/:id', async (req) => {
    const m = await queuedMessage(IdParams.parse(req.params).id);
    // A card's answer was checked against the card; changed words would no longer match it.
    if (m.props.cardAnswerOf) throw new HttpError(409, 'error.cardAnswerFixed');
    const { text } = z.object({ text: z.string().max(100_000) }).parse(req.body);
    const files = (m.props.files as { name: string }[] | undefined) ?? [];
    if (!text.trim() && !files.length) throw new HttpError(400, 'validation.emptyMessage');
    const thread = await s.threads.row(m.threadId);
    const bot = await s.bots.get(thread.botId);
    const quotedId = (m.props.replyTo as { id?: string } | undefined)?.id;
    const answered = quotedId ? await s.threads.message(quotedId).catch(() => undefined) : undefined;
    const prompt = await s.inbox.prompt(text.trim(), s.inbox.threadDir(bot, m.threadId), files, answered);
    if (!(await s.turns.editQueued(m.turnId!, prompt))) throw new HttpError(409, 'error.messageStarted');
    await s.threads.editText(m.id, text.trim());
    return s.threads.message(m.id);
  });

  // The person's answer on a work offer: taken sends its task as their message; or turned down.
  // Whether bots can use the person's own Mac, and opening macOS's prompts for its two permissions.
  // The coding agents a bot may run on, and which are installed; none where the server is elsewhere.
  const acpAgentStates = async (): Promise<AcpAgentState[]> => {
    if (!s.ctx.config.onUserComputer) {
      if (!s.ctx.config.agentsOnServer) return [];
      return Promise.all(
        ACP_AGENTS.filter((a) => onServer(a.id)).map(async (a) => ({
          id: a.id,
          name: a.name,
          installed: !!(await s.agentTools.where(a.id)),
        })),
      );
    }
    const path = await shellPath();
    const added = new Map((await s.acpAgents.added()).map((a) => [a.id, a]));
    const hidden = new Set(await s.agentTools.hidden());
    const builtIn = await Promise.all(
      ACP_AGENTS.filter((a) => !hidden.has(a.id) || added.has(a.id)).map(
        async (a): Promise<AcpAgentState> => {
          const own = added.get(a.id);
          return {
            id: a.id,
            name: a.name,
            installed: !!own || (await onPath(ACP_COMMANDS[a.id].command, path)),
            ...(own && { added: true, version: own.version }),
          };
        },
      ),
    );
    const extra = [...added.values()]
      .filter((a) => !ACP_AGENTS.some((b) => b.id === a.id))
      .map((a): AcpAgentState => ({
        id: a.id,
        name: a.name,
        installed: true,
        added: true,
        version: a.version,
      }));
    return [...builtIn, ...extra];
  };
  app.get('/api/acp-agents', acpAgentStates);
  // The registry's coding agents that run here, and adding, updating and removing them.
  const registryOn = () => {
    if (!s.ctx.config.onUserComputer) throw new HttpError(400, 'engine.acpOff');
  };
  /** A built-in agent's own tool: every one on the owner's computer, `SERVER_AGENTS` on a server for others. */
  const toolOn = (id: string) => {
    if (s.ctx.config.onUserComputer) return;
    if (onServer(id) && s.ctx.config.agentsOnServer) return;
    throw new HttpError(400, 'engine.acpOff');
  };
  const builtInAgent = (id: string) => ACP_AGENTS.some((a) => a.id === id);
  const AgentParams = z.object({ id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/) });
  const catalog = async (refresh: boolean): Promise<AcpCatalog> => {
    const { error, ...rest } = await s.acpAgents.catalog(refresh);
    const t = await s.settings.translator();
    const checks = await s.acpAgents.updateStates();
    const hidden = new Set(await s.agentTools.hidden());
    // A built-in agent whose tool is installed needs nothing from the registry.
    const path = await shellPath();
    const onComputer = new Set(
      (
        await Promise.all(
          ACP_AGENTS.map(async (b) => ((await onPath(ACP_COMMANDS[b.id].command, path)) ? b.id : null)),
        )
      ).filter(Boolean),
    );
    return {
      ...rest,
      agents: rest.agents.map((entry) => {
        const own = builtInOf(entry.id);
        const a =
          own && onComputer.has(own)
            ? { ...entry, onComputer: true, ...(hidden.has(own) && { hidden: true }) }
            : entry;
        const c = checks[a.id];
        return c && a.addedVersion
          ? {
              ...a,
              update: {
                checkedAt: new Date(c.checkedAt).toISOString(),
                ...(c.updated && { updatedTo: c.updated.version }),
                ...(c.waiting && { waitingFor: c.waiting }),
                ...(c.error && { error: t(c.error.key, c.error.params) }),
              },
            }
          : a;
      }),
      install: rest.install && error ? { ...rest.install, error: t(error.key, error.params) } : rest.install,
      ...(s.acpAgents.checking && { checking: true }),
    };
  };
  app.get('/api/acp-registry', async (req): Promise<AcpCatalog> => {
    registryOn();
    return catalog(z.object({ refresh: z.string().optional() }).parse(req.query).refresh === '1');
  });
  app.post('/api/acp-registry/:id/install', async (req, reply): Promise<AcpCatalogInstall> => {
    registryOn();
    const job = await s.acpAgents.start(AgentParams.parse(req.params).id);
    reply.code(202);
    return job;
  });
  // Looks for newer versions of the added agents now, instead of at the next hour; it runs in the
  // background and the page reads what it finds from the catalog.
  app.post('/api/acp-agents/check-updates', async (_req, reply) => {
    registryOn();
    const started = await s.acpAgents.check(true);
    if (started === 'off') throw new HttpError(400, 'acpAgent.updatesOff');
    if (started === 'busy') throw new HttpError(409, 'acpAgent.busy');
    reply.code(202);
    return { ok: true };
  });
  // The models an installed agent offers; reading them starts its tool once and is kept a while.
  app.get('/api/acp-agents/:id/models', async (req): Promise<AcpAgentModels> => {
    const { id } = AgentParams.parse(req.params);
    toolOn(id);
    const refresh = z.object({ refresh: z.literal('1').optional() }).parse(req.query).refresh === '1';
    // An id that is no agent, or one whose tool is not there, answers as an agent that did not start.
    if (!d.acpModels) throw new HttpError(404, 'error.notFound');
    return d.acpModels(id, refresh);
  });
  // A built-in agent's tool as installed here: its version, a newer one, and whether the person is
  // signed in; null when it is not installed.
  app.get('/api/acp-agents/:id/tool', async (req): Promise<AcpAgentTool | null> => {
    const { id } = AgentParams.parse(req.params);
    toolOn(id);
    if (!builtInAgent(id)) throw new HttpError(404, 'error.notFound');
    return s.agentTools.state(id);
  });
  // Updates a built-in agent's tool with its own update command, in the background.
  app.post('/api/acp-agents/:id/update', async (req, reply) => {
    const { id } = AgentParams.parse(req.params);
    toolOn(id);
    if (!builtInAgent(id)) throw new HttpError(404, 'error.notFound');
    await s.agentTools.update(id);
    reply.code(202);
    return { ok: true };
  });
  // Starts signing in to a tool: Codex in the browser (on this computer) or with a code (from
  // another device); the others in a terminal with their sign-in command.
  app.post('/api/acp-agents/:id/sign-in', async (req): Promise<AcpAgentSignIn> => {
    const { id } = AgentParams.parse(req.params);
    toolOn(id);
    if (!builtInAgent(id)) throw new HttpError(404, 'error.notFound');
    const local = !tunnelIdentity(req.raw.socket) && isLocalRequest(req.headers, req.ip, d.config);
    return s.agentTools.signIn(id, { local });
  });
  // Hands a sign-in that ends with a code on Google's page (Antigravity) what the person pasted.
  app.post('/api/acp-agents/:id/sign-in/code', async (req) => {
    const { id } = AgentParams.parse(req.params);
    toolOn(id);
    if (!builtInAgent(id)) throw new HttpError(404, 'error.notFound');
    s.agentTools.submitSignInCode(id, AcpAgentSignInCode.parse(req.body).code);
    return { ok: true };
  });
  app.delete('/api/acp-agents/:id/sign-in', async (req) => {
    const { id } = AgentParams.parse(req.params);
    toolOn(id);
    if (!builtInAgent(id)) throw new HttpError(404, 'error.notFound');
    s.agentTools.cancelSignIn(id);
    return { ok: true };
  });
  app.post('/api/acp-agents/:id/sign-out', async (req) => {
    const { id } = AgentParams.parse(req.params);
    toolOn(id);
    if (!builtInAgent(id)) throw new HttpError(404, 'error.notFound');
    await s.agentTools.signOut(id);
    return { ok: true };
  });
  // Every built-in agent, installed or not, for the settings.
  app.get('/api/agent-tools', async (): Promise<AcpAgentToolEntry[]> => {
    if (!s.ctx.config.onUserComputer && s.ctx.config.agentsOnServer)
      return (await s.agentTools.entries()).filter((e) => onServer(e.id));
    registryOn();
    return s.agentTools.entries();
  });
  // Installs a built-in agent's tool into the app's own folder, in the background.
  app.post('/api/acp-agents/:id/install', async (req, reply) => {
    const { id } = AgentParams.parse(req.params);
    toolOn(id);
    if (!builtInAgent(id)) throw new HttpError(404, 'error.notFound');
    await s.agentTools.install(id);
    reply.code(202);
    return { ok: true };
  });
  // Looks for a newer version of a tool now.
  app.post('/api/acp-agents/:id/check', async (req): Promise<AcpAgentTool | null> => {
    const { id } = AgentParams.parse(req.params);
    toolOn(id);
    if (!builtInAgent(id)) throw new HttpError(404, 'error.notFound');
    return s.agentTools.check(id);
  });
  // Keeps one of an agent's models out of the model menu, or shows it again.
  app.put('/api/acp-agents/:id/hidden-models', async (req) => {
    const { id } = AgentParams.parse(req.params);
    toolOn(id);
    if (!builtInAgent(id)) throw new HttpError(404, 'error.notFound');
    const { model, hidden } = z
      .object({ model: z.string().min(1).max(200), hidden: z.boolean() })
      .parse(req.body);
    return { hiddenModels: await s.agentTools.setModelHidden(id, model, hidden) };
  });
  // Hides a built-in agent from what bots may pick, or offers it again.
  app.put('/api/acp-agents/:id/hidden', async (req) => {
    const { id } = AgentParams.parse(req.params);
    toolOn(id);
    if (!builtInAgent(id)) throw new HttpError(404, 'error.notFound');
    await s.agentTools.setHidden(id, z.object({ hidden: z.boolean() }).parse(req.body).hidden);
    return { ok: true };
  });
  app.delete('/api/acp-registry/:id', async (req) => {
    registryOn();
    const { id } = AgentParams.parse(req.params);
    // A bridge to a tool the app now runs itself (`codex-acp`, `pi-acp`) hands its bots to the
    // app's own agent when that tool is on this computer; the bridge's model names may not be the
    // tool's, so they start on its default.
    const own = builtInOf(id);
    if (own && own !== id && (await s.agentTools.state(own))) {
      for (const b of await s.bots.list())
        if (b.engine === 'acp' && b.model === id) await s.bots.update(b.id, { model: own, agentModel: '' });
    }
    await s.acpAgents.remove(id);
    return { ok: true };
  });
  app.get('/api/acp-registry/:id/icon', async (req) => {
    registryOn();
    const svg = await s.acpAgents.registry.icon(AgentParams.parse(req.params).id);
    if (!svg) throw new HttpError(404, 'error.notFound');
    return { svg };
  });
  const NO_MAC: PersonComputerState = { available: false, accessibility: false, screen: false };
  // A Linux computer in a Wayland session answers no status, but its system is known: the page
  // shows the Linux note, not macOS's permissions.
  const isWayland = (err: unknown) => err instanceof PersonComputerError && err.code === 'wayland';
  const WAYLAND: PersonComputerStatus = {
    os: 'linux',
    accessibility: false,
    screen: false,
    width: 0,
    height: 0,
  };
  app.get('/api/person-computer', async (req): Promise<PersonComputerState> => {
    const mac = macOf(req);
    if (!mac) return { ...NO_MAC, remote: !s.ctx.personComputer };
    const st = await mac.computer.status().catch((err: unknown) => (isWayland(err) ? WAYLAND : null));
    return {
      available: true,
      accessibility: st?.accessibility ?? false,
      screen: st?.screen ?? false,
      ...(st?.input !== undefined && { input: st.input }),
      ...(st && { os: st.os }),
      remote: !!mac.device,
      device: mac.device,
    };
  });
  app.post('/api/person-computer/request', async (req): Promise<PersonComputerState> => {
    const { pane } = PersonComputerRequest.parse(req.body ?? {});
    const mac = macOf(req);
    if (!mac) return { ...NO_MAC, remote: !s.ctx.personComputer };
    const st = await mac.computer.request(pane).catch((err: unknown) => {
      if (isWayland(err)) return WAYLAND;
      throw err;
    });
    return {
      available: true,
      accessibility: st.accessibility,
      screen: st.screen,
      ...(st.input !== undefined && { input: st.input }),
      os: st.os,
      remote: !!mac.device,
      device: mac.device,
    };
  });
  // Sharing this server on the person's Tailscale network.
  // Linking the server to a Leaf Bot account: the owner only (access-rules.ts), and never over the
  // tunnel itself (TUNNEL_REFUSED), so a connection through one account cannot move the server to
  // another.
  app.get('/api/account-host', async () => d.accountHost.state());
  app.post('/api/account-host', async (req) => {
    const { code, name } = z
      .object({ code: z.string().min(1).max(64), name: z.string().max(80).optional() })
      .parse(req.body);
    return d.accountHost.link(code, name ?? '');
  });
  app.delete('/api/account-host', async () => d.accountHost.unlink());
  // "Only this network": the owner's choice, never over the tunnel (TUNNEL_REFUSED), where turning it on
  // would cut off the very connection that asked.
  app.post('/api/account-host/lan-only', async (req) => {
    const { on } = z.object({ on: z.boolean() }).parse(req.body);
    return d.accountHost.setLanOnly(on);
  });
  // Signing the owner in to their account from the app, which links the server on the way.
  app.post('/api/account-host/email', async (req) => {
    const { email } = z.object({ email: z.string().trim().min(3).max(254) }).parse(req.body);
    await d.accountSignIn.start(email, pickLocale(req.headers['accept-language'], await s.settings.locale()));
    return { ok: true as const };
  });
  app.post('/api/account-host/verify', async (req) => {
    const { email, code } = z
      .object({ email: z.string().trim().min(3).max(254), code: z.string().trim().min(1).max(16) })
      .parse(req.body);
    return d.accountSignIn.verify(email, code);
  });
  // A QR code that signs the owner's phone in to their account, shown at the server itself.
  app.post('/api/account-host/phone-code', async () => d.accountHost.phoneCode());
  app.post('/api/account-host/name', async (req) => {
    const { name } = z.object({ name: z.string().max(200) }).parse(req.body);
    return d.accountSignIn.setName(name);
  });
  // The desktop app's account name, for its page that opens this server without a ticket.
  app.post('/api/account-host/account-name', async (req) => {
    const { name } = z.object({ name: z.string().max(200) }).parse(req.body);
    await d.accountSignIn.accountName(name);
    return { ok: true as const };
  });

  app.get('/api/tailscale', async () => s.tailscale.state());
  app.post('/api/tailscale', async (req) => {
    const { on } = z.object({ on: z.boolean() }).parse(req.body);
    return s.tailscale.share(on);
  });

  // What a web link in a conversation shows on a hover; none when the page gives nothing.
  app.get('/api/link-preview', async (req) => {
    const { url } = z.object({ url: z.string().min(1).max(2048) }).parse(req.query);
    return { preview: await s.linkPreviews.get(url) };
  });

  app.post('/api/messages/:id/offer', async (req) => {
    const { take } = z.object({ take: z.boolean() }).parse(req.body);
    return s.offers.answer(IdParams.parse(req.params).id, take, me(req).userId);
  });
  // The person's press on a bot's card; the answer goes to the bot as their message.
  app.post('/api/messages/:id/card', async (req) => {
    const input = CardAnswer.parse(req.body);
    return s.chatCards.answer(IdParams.parse(req.params).id, input, me(req).userId);
  });
  // A tick on a card's checklist item: kept on the card, which stays open.
  app.post('/api/messages/:id/card/tick', async (req) => {
    return s.chatCards.tick(IdParams.parse(req.params).id, CardTick.parse(req.body));
  });
  // A mail draft a bot saved, shown as the mail itself: the draft as the account has it now, the
  // person's change to it, and their send. Which account and draft is the server's own record on
  // the message, never the request's.
  app.get('/api/messages/:id/mail-draft', async (req) =>
    s.mailDrafts.card(IdParams.parse(req.params).id, me(req).userId),
  );
  app.put('/api/messages/:id/mail-draft', async (req) =>
    s.mailDrafts.save(IdParams.parse(req.params).id, MailDraftEditBody.parse(req.body), me(req).userId),
  );
  app.post('/api/messages/:id/mail-draft/send', async (req) =>
    s.mailDrafts.send(IdParams.parse(req.params).id, MailDraftSendBody.parse(req.body), me(req).userId),
  );

  // Hand a waiting message to the turn running now, so the bot reads it at its next step.
  app.post('/api/messages/:id/steer', async (req) => {
    const m = await queuedMessage(IdParams.parse(req.params).id);
    if (!(await s.turns.steer(m.threadId, m.turnId!, m.id))) throw new HttpError(409, 'error.nothingRunning');
    return s.threads.message(m.id);
  });

  // Take back a message the bot has not started on yet, or remove one from the conversation.
  // A removed message leaves the chat; what the bot already read of it stays in its memory of
  // the conversation. Cards and bot-to-bot markers stay: they belong to work under way.
  // Runs again the request a failed or stopped turn left unanswered.
  app.post('/api/messages/:id/retry', async (req) => {
    const turn = await s.turns.retry(IdParams.parse(req.params).id);
    if (!turn) throw new HttpError(409, 'error.cannotRetry');
    return { ok: true, turnId: turn.id };
  });
  // "Stop" on a turn cut at the limit for one turn: the person does not want it to go on.
  app.post('/api/messages/:id/dismiss-limit', async (req) => {
    if (!(await s.turns.dismissSpendStop(IdParams.parse(req.params).id)))
      throw new HttpError(409, 'error.cannotRetry');
    return { ok: true };
  });
  app.delete('/api/messages/:id', async (req) => {
    const id = IdParams.parse(req.params).id;
    const m = await s.threads.message(id);
    if (m.props.queued) {
      const queued = await queuedMessage(id);
      if (!(await s.turns.cancelQueued(queued.turnId!))) throw new HttpError(409, 'error.messageStarted');
      // A card's answer taken back before the bot read it: the card can be answered again.
      if (typeof m.props.cardAnswerOf === 'string') await s.chatCards.reopen(m.props.cardAnswerOf);
    } else if (m.role === 'approval' || m.role === 'marker') {
      throw new HttpError(409, 'error.messageKept');
    }
    await s.threads.removeMessage(m.id);
    return { ok: true };
  });
  // Takes the conversation back to before one of the person's own messages, as if it had not
  // been sent: it and all after it leave, and so does the bot's memory of them. Refused while the
  // bot is at work there, so no turn under way carries the taken-back talk on. Not in a room: its
  // bots each keep a session of their own.
  app.post('/api/messages/:id/rewind', async (req) => {
    const m = await s.threads.message(IdParams.parse(req.params).id);
    if (m.role !== 'user' || m.author !== 'user' || m.props.queued)
      throw new HttpError(409, 'error.cannotRewind');
    if ((await s.threads.row(m.threadId)).kind === 'room') throw new HttpError(409, 'error.cannotRewind');
    if ((await s.threads.state(m.threadId)) !== 'idle') throw new HttpError(409, 'error.threadBusy');
    await s.threads.rewind(m.id);
    return { ok: true, text: m.text };
  });

  // The person's emoji on a bot message. Once it settles the bot hears of it and may answer or stay quiet.
  app.put('/api/threads/:id/pin', async (req) => {
    const id = IdParams.parse(req.params).id;
    const { messageId } = z.object({ messageId: z.string().min(1).max(64).nullable() }).parse(req.body);
    await s.threads.pin(id, messageId);
    return s.threads.get(id);
  });
  // A new conversation from the start of this one up to a message, to try another way from there.
  app.post('/api/messages/:id/fork', async (req) => {
    const id = IdParams.parse(req.params).id;
    const m = await s.threads.message(id);
    const source = await s.threads.get(m.threadId);
    // A branch is a talk with the bot outside the room: someone put in a room talks there with a
    // bot not shared with them, nowhere else.
    if (source.kind === 'room') await s.access.requireBot(me(req), source.botId, 'chat');
    const t = await s.settings.translator();
    const title = t('thread.forkTitle', { title: source.title || t('thread.untitled') });
    return s.threads.fork(id, truncate(title, 120), me(req).userId);
  });
  app.put('/api/messages/:id/reaction', async (req) => {
    const id = IdParams.parse(req.params).id;
    const { emoji } = MessageReaction.parse(req.body);
    if (emoji !== null && !EMOJI.test(emoji)) throw new HttpError(400, 'error.notOneEmoji');
    const m = await s.threads.message(id);
    if (m.role !== 'assistant') throw new HttpError(400, 'error.reactBotOnly');
    const updated = await s.threads.setReaction(id, emoji);
    s.reactions.changed(id);
    return updated;
  });

  // Files the person attaches wait in a staging folder; sending the message moves them into the
  // conversation's folder.
  app.addContentTypeParser('application/octet-stream', (_req, payload, done) => done(null, payload));
  // A recording from the message box's microphone button, as the browser made it.
  app.addContentTypeParser(/^audio\//, (_req, payload, done) => done(null, payload));
  app.get('/api/transcribe', async () => ({ available: await d.transcribe.available() }));
  // A reply read aloud by the speech service the settings name; the app plays it.
  app.get('/api/speech', async () => ({ available: await s.speech.available() }));
  app.post('/api/speech', async (req, reply) => {
    const { text, botId } = z
      .object({ text: z.string().min(1).max(100_000), botId: z.string().min(1).optional() })
      .parse(req.body);
    const { userId } = me(req);
    const prefs = await s.speechPrefs.get(userId);
    const locale = prefs.language ?? pickLocale(req.headers['accept-language'], await s.settings.locale());
    // The bot's own voice, else the person's; a bot the person cannot reach lends no voice.
    const reachable = botId && (await s.access.botIds(me(req))).includes(botId);
    const voice = await s.speechPrefs.voiceFor(userId, reachable ? botId : null);
    const { audio, type } = await s.speech.speak(text, locale, voice);
    return reply.header('cache-control', 'no-store').type(type).send(audio);
  });
  // The voices the speech service offers, for the voice pickers; `language` narrows a list the
  // service can narrow.
  app.get('/api/speech/voices', async (req) => {
    const { language } = z.object({ language: z.enum(LOCALES).optional() }).parse(req.query);
    return { voices: await s.speech.voices(language) };
  });
  // How this person has replies read to them, the same on every device of theirs.
  app.get('/api/speech/prefs', async (req) => s.speechPrefs.get(me(req).userId));
  app.put('/api/speech/prefs', async (req) =>
    s.speechPrefs.set(me(req).userId, SpeechPrefsSet.parse(req.body)),
  );
  app.post('/api/transcribe', async (req) => {
    if (!(req.body instanceof Readable)) throw new HttpError(415, 'error.uploadType');
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req.body) {
      size += (chunk as Buffer).length;
      if (size > MAX_AUDIO_BYTES) {
        throw new HttpError(413, 'error.fileTooLarge', { max: Math.round(MAX_AUDIO_BYTES / 1024 / 1024) });
      }
      chunks.push(chunk as Buffer);
    }
    const { lang } = z.object({ lang: z.enum(LOCALES).optional() }).parse(req.query);
    const text = await d.transcribe.transcribe(
      Buffer.concat(chunks),
      String(req.headers['content-type'] ?? 'audio/webm'),
      lang,
    );
    return { text };
  });
  app.post('/api/threads/:id/files', async (req) => {
    const id = IdParams.parse(req.params).id;
    const { name, uploadId } = z
      .object({
        name: z.string().min(1).max(500),
        uploadId: UploadId.optional(),
      })
      .parse(req.query);
    if (!(req.body instanceof Readable)) throw new HttpError(415, 'error.uploadType');
    const thread = await s.threads.row(id);
    const bot = await s.bots.get(thread.botId);
    if (bot.archivedAt) throw new HttpError(409, 'error.botArchived');
    return saveStagedUpload(d.config.dataDir, id, name, req.body, uploadId);
  });
  // A file taken off while it was still going up: removed whether its upload got through already
  // or gets through later, so nothing is left in the staging folder.
  app.delete('/api/threads/:id/uploads/:uploadId', async (req) => {
    const { id, uploadId } = z.object({ id: z.string().min(1), uploadId: UploadId }).parse(req.params);
    await s.threads.row(id);
    await cancelStagedUpload(d.config.dataDir, id, uploadId);
    return { ok: true };
  });
  // Removes a file attached in the composer but taken off (or left) before sending. Only staged
  // uploads: files already in the conversation folder are not reached from here.
  app.delete('/api/threads/:id/files/:name', async (req) => {
    const { id, name } = z.object({ id: z.string().min(1), name: FileName }).parse(req.params);
    await s.threads.row(id);
    const dir = stagingDir(d.config.dataDir, id);
    attachedFiles(dir, [name]);
    await rm(join(dir, name));
    return { ok: true };
  });
  // The bot starts this conversation afresh; refused while it is working on it.
  app.post('/api/threads/:id/reset', async (req) => {
    const id = IdParams.parse(req.params).id;
    if ((await s.threads.state(id)) !== 'idle') throw new HttpError(409, 'error.threadBusy');
    await s.threads.resetContext(id, await s.settings.translator());
    return { ok: true };
  });

  app.post('/api/threads/:id/stop', async (req) => {
    const id = IdParams.parse(req.params).id;
    const stopped = await s.turns.interrupt(id);
    // The work this bot handed to others stops with it.
    const teammates = await s.jobs.stopFrom(id);
    return { stopped: stopped || teammates > 0, teammates };
  });

  // Rooms: the person and several bots in one conversation. Its messages, cards and files are the
  // thread's own routes; a room's id is its thread's id.
  app.get('/api/rooms', async (req) => s.rooms.list(me(req).userId));
  app.post('/api/rooms', async (req) => {
    const body = RoomCreate.parse(req.body);
    // Every bot in the room must be one the person may talk with.
    for (const botId of body.botIds) await s.access.requireBot(me(req), botId, 'chat');
    return s.rooms.create(body, me(req).userId);
  });
  app.get('/api/rooms/:id', async (req) => s.rooms.get(IdParams.parse(req.params).id));
  /**
   * Refuses anyone but whoever opened the room, for what its rule lets everyone in it do but is
   * the opener's to choose. (Renaming, resetting and deleting it are `manage`, which is theirs.)
   */
  const ownRoom = async (req: FastifyRequest, id: string) => {
    if ((await s.threads.row(id)).userId !== me(req).userId) throw new HttpError(403, 'error.roomOwnerOnly');
  };
  app.patch('/api/rooms/:id', async (req) => {
    const body = RoomUpdate.parse(req.body);
    for (const botId of body.botIds ?? []) await s.access.requireBot(me(req), botId, 'chat');
    return s.rooms.update(IdParams.parse(req.params).id, body);
  });
  app.delete('/api/rooms/:id', async (req) => {
    await s.rooms.remove(IdParams.parse(req.params).id);
    return { ok: true };
  });
  // People put in a room, or taken out. Those put in are told; each may talk there with the room's
  // bots, even ones not shared with them.
  app.put('/api/rooms/:id/people', async (req) => {
    const id = IdParams.parse(req.params).id;
    await s.access.requireRoomPeople(me(req), id);
    const added = await s.rooms.setPeople(id, RoomPeopleChange.parse(req.body), me(req).userId);
    for (const userId of added) void s.push.roomAdded(userId, me(req).userId, id);
    return s.rooms.get(id);
  });
  // For each person who may sign in, the room's bots not shared with them: whoever puts them in
  // is told they will talk with these there all the same.
  app.get('/api/rooms/:id/unshared', async (req) => {
    const id = IdParams.parse(req.params).id;
    await s.access.requireRoomPeople(me(req), id);
    const room = await s.rooms.get(id);
    const names = new Map((room.faces ?? []).map((f) => [f.id, f.name]));
    const out: Record<string, string[]> = {};
    for (const [userId, botIds] of await s.access.unsharedWith(room.members)) {
      const missing = botIds.flatMap((b) => names.get(b) ?? []);
      if (missing.length) out[userId] = missing;
    }
    return out;
  });
  app.post('/api/rooms/:id/leave', async (req) => {
    const id = IdParams.parse(req.params).id;
    if ((await s.threads.row(id)).userId === me(req).userId)
      throw new HttpError(400, 'error.roomOwnerLeaves');
    await s.rooms.setPeople(id, { remove: [me(req).userId] }, me(req).userId);
    return { ok: true };
  });
  app.post('/api/rooms/:id/messages', async (req, reply) => {
    const { message, created } = await s.rooms.post(
      IdParams.parse(req.params).id,
      RoomSend.parse(req.body),
      me(req).userId,
    );
    return reply.code(created ? 201 : 200).send(message);
  });
  app.post('/api/rooms/:id/stop', async (req) => ({
    stopped: await s.rooms.stop(IdParams.parse(req.params).id),
  }));
  // The room starts afresh for its bots; refused while one of them speaks or waits.
  app.post('/api/rooms/:id/reset', async (req) => {
    await s.rooms.reset(IdParams.parse(req.params).id, await s.settings.translator());
    return { ok: true };
  });

  // A room's meetings: asked about when a talk starts, their minutes written once they end, and
  // approved by the person, who chooses which bots are to know them.
  const MeetingParams = z.object({ id: z.string().min(1).max(64), meetingId: z.string().min(1).max(64) });
  const meetingRoom = async (req: FastifyRequest) => {
    const { id } = IdParams.parse(req.params);
    if (!(await s.rooms.isRoom(id))) throw notFound('room');
    return id;
  };
  app.get('/api/rooms/:id/meetings', async (req) => s.meetings.list(await meetingRoom(req)));
  app.post('/api/rooms/:id/meetings', async (req) => s.meetings.begin(await meetingRoom(req)));
  app.post('/api/rooms/:id/meetings/:meetingId/answer', async (req) => {
    const { id, meetingId } = MeetingParams.parse(req.params);
    const answer = MeetingAnswer.parse(req.body);
    // "Always" and "never" change how the room is set, which is its opener's to choose.
    if (answer.answer === 'always' || answer.answer === 'never') await ownRoom(req, id);
    return s.meetings.answer(id, meetingId, answer);
  });
  app.post('/api/rooms/:id/meetings/:meetingId/end', async (req) => {
    const { id, meetingId } = MeetingParams.parse(req.params);
    return s.meetings.end(id, meetingId);
  });
  app.post('/api/rooms/:id/meetings/:meetingId/resume', async (req) => {
    const { id, meetingId } = MeetingParams.parse(req.params);
    return s.meetings.resume(id, meetingId);
  });
  app.post('/api/rooms/:id/meetings/:meetingId/retry', async (req) => {
    const { id, meetingId } = MeetingParams.parse(req.params);
    return s.meetings.retry(id, meetingId);
  });
  app.post('/api/rooms/:id/meetings/:meetingId/save', async (req) => {
    const { id, meetingId } = MeetingParams.parse(req.params);
    return s.meetings.save(id, meetingId, MeetingSave.parse(req.body), me(req));
  });
  app.delete('/api/rooms/:id/meetings/:meetingId', async (req) => {
    const { id, meetingId } = MeetingParams.parse(req.params);
    // The minutes are everyone's in the room; only its opener throws them away.
    await ownRoom(req, id);
    await s.meetings.remove(id, meetingId);
    return { ok: true };
  });

  // The person's library of saved meetings: their own folders, a search, and one question across a
  // folder. The service keeps each person to the meetings of the rooms they may see.
  const FolderParams = z.object({ id: z.string().min(1).max(64) });
  app.get('/api/meeting-library', async (req) => {
    const { q, folder } = z
      .object({ q: z.string().max(200).optional(), folder: z.string().min(1).max(64).optional() })
      .parse(req.query);
    return s.meetingLibrary.library(me(req), q, folder);
  });
  app.post('/api/meeting-library/folders', async (req) =>
    s.meetingLibrary.create(me(req), MeetingFolderInput.parse(req.body).name),
  );
  app.patch('/api/meeting-library/folders/:id', async (req) =>
    s.meetingLibrary.rename(
      me(req),
      FolderParams.parse(req.params).id,
      MeetingFolderInput.parse(req.body).name,
    ),
  );
  app.delete('/api/meeting-library/folders/:id', async (req) => {
    await s.meetingLibrary.remove(me(req), FolderParams.parse(req.params).id);
    return { ok: true };
  });
  app.put('/api/meeting-library/meetings/:id/folders', async (req) => ({
    folderIds: await s.meetingLibrary.setFolders(
      me(req),
      FolderParams.parse(req.params).id,
      MeetingFoldersSet.parse(req.body).folderIds,
    ),
  }));
  app.post('/api/meeting-library/ask', async (req) =>
    s.meetingLibrary.ask(me(req), MeetingAsk.parse(req.body)),
  );

  // Bot-to-bot exchange behind a marker line: that one request, not the pair's whole history.
  app.get('/api/jobs/:id', async (req) => {
    const job = await s.jobs.get(IdParams.parse(req.params).id);
    return { job, messages: await s.jobs.exchange(job) };
  });
  // Stops that one request and what it started; the conversation that made it goes on.
  app.post('/api/jobs/:id/stop', async (req) => ({
    stopped: (await s.jobs.stopByPerson(IdParams.parse(req.params).id)) > 0,
  }));
  app.get('/api/bots/:id/conversations', async (req) => {
    const id = IdParams.parse(req.params).id;
    const rows = await s.ctx.db.select().from(schema.threads).where(eq(schema.threads.peerBotId, id));
    // Each exchange is kept for the person it was done for: changing this bot opens none of theirs.
    const seen = [];
    for (const r of rows) if (await s.access.seesThread(me(req), r)) seen.push(r);
    return seen.map((r) => ({ threadId: r.id, botId: r.botId }));
  });

  // Approvals and rules
  app.get('/api/approvals', async (req) => {
    const q = z
      .object({ status: z.enum(['pending', 'allowed', 'denied', 'expired']).optional() })
      .parse(req.query);
    const { seen, answerable } = await s.access.summaryScope(me(req));
    return s.approvals.list({ ...q, seen, answerable });
  });
  // Stops a command a bot runs on the person's own computer: theirs only.
  app.post('/api/person-jobs/:id/stop', async (req) => ({
    stopped: await s.personJobs.stop(IdParams.parse(req.params).id, me(req).userId),
  }));
  app.get('/api/approvals/:id', async (req) => s.approvals.get(IdParams.parse(req.params).id));
  // What a waiting mail card shows beyond its call. Keyed by the card, and only for whoever may
  // answer it, so it cannot be used to read the account's mail by id.
  app.get('/api/approvals/:id/mail', async (req) => {
    const card = await s.approvals.get(IdParams.parse(req.params).id);
    if (card.kind !== 'tool' || card.status !== 'pending') throw new HttpError(404, 'error.notFound');
    if (!(await s.approvals.mayAnswer(card, me(req).userId))) throw new HttpError(403, 'error.cardNotYours');
    return s.connections.mailContext(card);
  });
  // Several waiting cards, one decision; each is checked and kept as its own answer.
  app.post('/api/approvals-batch', async (req) => {
    const body = ApprovalBatch.parse(req.body);
    const who = me(req);
    return s.approvals.answerMany(body.ids, body.decision, who.userId, (threadId) =>
      s.access.requireThread(who, threadId, false).then(
        () => true,
        () => false,
      ),
    );
  });
  app.post('/api/approvals/:id', async (req) =>
    s.approvals.answer(IdParams.parse(req.params).id, ApprovalDecision.parse(req.body), me(req).userId),
  );
  // Steps that wait for this person's second yes, without the conversations they come from.
  app.get('/api/approvals-second', async (req): Promise<SecondYes[]> => {
    const locale = await serverLocale(s.ctx);
    const names = await s.connections.names();
    const botNames = new Map((await s.bots.list()).map((b) => [b.id, b.name]));
    return (await s.approvals.waitingForSecond(me(req).userId)).map(({ card, askedBy }) => {
      const server = connectionToolParts(card.toolName)?.server;
      const said = describeAction(card.toolName, card.input, {
        bot: botNames.get(card.botId) ?? '',
        locale,
        service: server ? names.get(server) : undefined,
      });
      return {
        id: card.id,
        botId: card.botId,
        askedBy,
        summary: card.summary,
        step: said.step,
        detail: said.detail,
        firstApprover: card.firstApprover ?? null,
        firstAt: card.firstAt ?? card.createdAt,
        createdAt: card.createdAt,
      };
    });
  });
  // The second yes, given from that list: it only reaches a card waiting for one.
  app.post('/api/approvals-second/:id', async (req) =>
    s.approvals.answer(IdParams.parse(req.params).id, ApprovalDecision.parse(req.body), me(req).userId, {
      fromList: true,
    }),
  );
  // Who could give a second yes on a bot's steps (every bot's, without `botId`).
  app.get('/api/approvers', async (req): Promise<Approver[]> => {
    const { botId } = z.object({ botId: z.string().min(1).optional() }).parse(req.query);
    await checkRuleBot(req, botId);
    return s.approvals.approvers(botId ?? null);
  });
  // What a bot changed, and what let each step through.
  app.get('/api/bots/:id/actions', async (req) => {
    const { id } = IdParams.parse(req.params);
    const { limit } = z
      .object({ limit: z.coerce.number().int().min(1).max(500).default(100) })
      .parse(req.query);
    await s.bots.get(id);
    return s.actions.list(id, limit);
  });
  // Ways to ask less, from the person's own answers on the bot's cards.
  app.get('/api/bots/:id/suggestions', async (req) => {
    const bot = await s.bots.get(IdParams.parse(req.params).id);
    const locale = await serverLocale(s.ctx);
    const names = await s.connections.names();
    // The step the rule would let through, in the words a card uses for it.
    return s.approvals.suggestions(bot.id, me(req).userId, bot.permissionMode, (c, pattern) => {
      const server = connectionToolParts(c.toolName)?.server;
      // A rule for the whole tool is said without the latest card's details ("a routine", not "Morning").
      const input = pattern === c.toolName ? {} : c.input;
      return describeAction(c.toolName, input, {
        bot: bot.name,
        locale,
        service: server ? names.get(server) : undefined,
      }).step;
    });
  });
  app.post('/api/bots/:id/suggestions/dismiss', async (req) => {
    const bot = await s.bots.get(IdParams.parse(req.params).id);
    await s.approvals.dismissSuggestion(bot.id, SuggestionDismiss.parse(req.body).key);
    return { ok: true };
  });
  app.get('/api/bots/:id/actions.csv', async (req, reply) => {
    const { id } = IdParams.parse(req.params);
    await s.bots.get(id);
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="leafbot-steps-${id}.csv"`)
      .send(await s.actions.csv(id));
  });
  // Rules for every bot are the server's: those who look after it set them. A bot's own rules are
  // set by those who may change the bot.
  const checkRuleBot = async (req: FastifyRequest, botId: string | null | undefined) => {
    if (botId) await s.access.requireBot(me(req), botId, 'edit');
    else requireAdmin(me(req));
  };
  app.get('/api/rules', async (req) => {
    const editable = new Set(await s.access.botIds(me(req), 'edit'));
    // A command someone allowed on their own computer is theirs to see and take back, whatever
    // else they may change on the bot.
    return (await s.approvals.rules()).filter(
      (r) => !r.botId || editable.has(r.botId) || r.userId === me(req).userId,
    );
  });
  app.post('/api/rules', async (req) => {
    const body = PermissionRuleCreate.parse(req.body);
    await checkRuleBot(req, body.botId);
    return s.approvals.addRule(body, me(req).userId);
  });
  app.delete('/api/rules/:id', async (req) => {
    const id = IdParams.parse(req.params).id;
    const rule = (await s.approvals.rules()).find((r) => r.id === id);
    if (!rule) throw new HttpError(404, 'error.notFound');
    if (rule.userId !== me(req).userId) await checkRuleBot(req, rule.botId);
    await s.approvals.removeRule(id);
    return { ok: true };
  });

  // Connections: remote MCP servers. Tokens and secrets are write-only.
  const redirectUrl = (req: FastifyRequest) =>
    d.config.publicUrl
      ? `${d.config.publicUrl}${OAUTH_CALLBACK_PATH}`
      : oauthRedirectUrl({
          protocol: req.protocol,
          host: req.headers.host ?? req.host,
          forwardedProto: req.headers['x-forwarded-proto'],
          secure: d.config.secureCookies,
        });
  const ToolParams = z.object({ id: z.string().min(1), name: z.string().min(1).max(500) });
  /**
   * A connection a person may see: the team's or their own; another person's is not found. To
   * change the team's, they must look after the server.
   */
  const connectionFor = async (req: FastifyRequest, id: string, change: boolean) => {
    const c = await s.connections.get(id);
    const who = me(req);
    if (c.userId && c.userId !== who.userId) throw new HttpError(404, 'error.notFound.connection');
    if (change && !c.userId && !managesServer(who.role)) throw new HttpError(403, 'error.adminOnly');
    return c;
  };
  /** Who a connection or sign-in goes to: the team's only for those who look after the server. */
  const ownerFor = (req: FastifyRequest, team: boolean | undefined): string | null | undefined => {
    if (team === undefined) return undefined;
    if (!team) return me(req).userId;
    if (!managesServer(me(req).role)) throw new HttpError(403, 'error.adminOnly');
    return null;
  };
  /**
   * The server calls a connection's address itself: only those who look after it may point one
   * at this machine or the private network it sits in.
   */
  const checkConnectionUrl = async (req: FastifyRequest, url: string | undefined, mail?: MailSettings) => {
    if (managesServer(me(req).role)) return;
    // A mail account reaches two servers, neither by the address it is kept under.
    const hosts = mail ? [mail.imap.host, mail.smtp.host] : url ? [new URL(url).hostname] : [];
    for (const host of hosts)
      if (await privateHost(host)) throw new HttpError(400, 'error.connectionPrivate');
  };
  /** Whose a new connection or sign-in is: the team's when asked for, otherwise the person's. */
  const ownerOrSelf = (req: FastifyRequest, team: boolean | undefined): string | null => {
    const given = ownerFor(req, team);
    return given === undefined ? me(req).userId : given;
  };
  /** The bots a person opens their own connection or sign-in to must be ones they may talk with. */
  const checkOwnBots = async (req: FastifyRequest, botIds: readonly string[] | null | undefined) => {
    for (const botId of botIds ?? []) await s.access.requireBot(me(req), botId, 'chat');
  };
  app.get('/api/connections', async (req) => s.connections.list(me(req).userId));
  app.get('/api/connections/redirect-url', async (req) => ({ url: redirectUrl(req) }));
  app.post('/api/connections', async (req) => {
    const body = ConnectionCreate.parse(req.body);
    await checkConnectionUrl(req, body.url, body.mail);
    const owner = ownerOrSelf(req, body.team);
    if (owner) await checkOwnBots(req, body.botIds);
    return s.connections.create(body, owner);
  });
  app.get('/api/connections/:id', async (req) => connectionFor(req, IdParams.parse(req.params).id, false));
  app.patch('/api/connections/:id', async (req) => {
    const { id } = IdParams.parse(req.params);
    await connectionFor(req, id, true);
    const { team, ...patch } = ConnectionUpdate.parse(req.body);
    await checkConnectionUrl(req, patch.url, patch.mail);
    const owner = ownerFor(req, team);
    const changed = await s.connections.update(id, patch);
    return owner === undefined ? changed : s.connections.setOwner(id, owner);
  });
  app.delete('/api/connections/:id', async (req) => {
    const { id } = IdParams.parse(req.params);
    const doomed = await connectionFor(req, id, true);
    await s.connections.remove(id);
    await s.audit.record(actorOf(req), 'connection.deleted', id, { name: doomed.name });
    return { ok: true };
  });
  app.get('/api/connections/:id/sender', async (req) => {
    const { id } = IdParams.parse(req.params);
    await connectionFor(req, id, false);
    return s.connections.mailSender(id);
  });
  // A bounce the person knows to be wrong: the address gets this account's mail again.
  app.delete('/api/connections/:id/bounces', async (req) => {
    const { id } = IdParams.parse(req.params);
    const { address } = z.object({ address: z.string().min(3).max(320) }).parse(req.query);
    await connectionFor(req, id, true);
    return { lifted: await s.mailSuppressions.liftBounce(id, address) };
  });
  app.post('/api/connections/:id/refresh', async (req) => {
    const { id } = IdParams.parse(req.params);
    await connectionFor(req, id, true);
    return s.connections.refresh(id);
  });
  app.post('/api/connections/:id/signin', async (req) => {
    const { id } = IdParams.parse(req.params);
    await connectionFor(req, id, true);
    return s.connections.startSignIn(id, redirectUrl(req));
  });
  app.post('/api/connections/:id/signout', async (req) => {
    const { id } = IdParams.parse(req.params);
    await connectionFor(req, id, true);
    return s.connections.signOut(id);
  });
  app.patch('/api/connections/:id/tools/:name', async (req) => {
    const { id, name } = ToolParams.parse(req.params);
    await connectionFor(req, id, true);
    return s.connections.setTool(id, name, ConnectionToolPatch.parse(req.body));
  });
  app.put('/api/connections/:id/bots', async (req) => {
    const { id } = IdParams.parse(req.params);
    const c = await connectionFor(req, id, true);
    const body = ConnectionBots.parse(req.body);
    if (c.userId) await checkOwnBots(req, body.allBots ? [] : body.botIds);
    return s.connections.setBots(id, body);
  });
  // This server as an OAuth client, for a service that takes an address as the client's id: the
  // service reads it here, so the address names the callback it may send the person back to.
  app.get(OAUTH_CLIENT_PATH, async (req, reply) => {
    const redirect = redirectUrl(req);
    const id = clientMetadataUrlFor(redirect, OAUTH_CLIENT_PATH);
    if (!id) throw new HttpError(404, 'error.notFound');
    return reply
      .header('cache-control', 'public, max-age=3600')
      .send({ client_id: id, ...clientMetadata(redirect) });
  });
  // The service sends the person's browser back here, without the app's cookie: the one-time
  // state stands for the session that began the sign-in.
  app.get(OAUTH_CALLBACK_PATH, async (req, reply) => {
    const q = z
      .object({
        state: z.string().max(200).default(''),
        code: z.string().max(4000).optional(),
        error: z.string().max(500).optional(),
        error_description: z.string().max(1000).optional(),
      })
      .parse(req.query);
    const t = await s.settings.translator();
    let ok = true;
    let text: string;
    try {
      const name = await s.connections.finishSignIn({
        state: q.state,
        code: q.code,
        error: q.error ? `(${[q.error, q.error_description].filter(Boolean).join(': ')})` : undefined,
      });
      text = t('connection.page.done', { name });
    } catch (err) {
      ok = false;
      text = err instanceof HttpError ? err.localized(t) : (err as Error).message;
    }
    return reply
      .code(ok ? 200 : 400)
      .header('content-type', 'text/html; charset=utf-8')
      .header('content-security-policy', PLAIN_PAGE_POLICY)
      .header('cache-control', 'no-store')
      .send(
        callbackPage(
          t('connection.page.title'),
          ok ? text : t('connection.page.failed'),
          ok ? t('connection.page.doneHint') : text,
        ),
      );
  });

  // A mail program's one-click unsubscribe posts a form; the answer does not depend on its fields.
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_req, body, done) =>
    done(null, body),
  );
  // The link at the end of a mailing, and the button a mail program shows for its List-Unsubscribe
  // header. Only a post records that this address wants no more of that sender's mailings: opening
  // the link shows a page with a button, as mail scanners open links in mail on their own and would
  // otherwise opt people out. A mail program's one-click button posts. No list of anything is shown;
  // the signed token says whose opt-out it is.
  const unsubscribe = async (req: FastifyRequest, reply: FastifyReply) => {
    const token = z.object({ token: z.string().max(600) }).parse(req.params).token;
    const who = s.mailSuppressions.open(token);
    const t = await s.settings.translator();
    const asking = !!who && req.method === 'GET';
    if (who && !asking) await s.mailSuppressions.recordUnsubscribe(who.scope, who.address);
    return reply
      .code(who ? 200 : 400)
      .header('content-type', 'text/html; charset=utf-8')
      .header(
        'content-security-policy',
        asking ? PLAIN_PAGE_POLICY.replace("form-action 'none'", "form-action 'self'") : PLAIN_PAGE_POLICY,
      )
      .header('cache-control', 'no-store')
      .send(
        callbackPage(
          t('mail.unsubscribe.title'),
          t(!who ? 'mail.unsubscribe.invalid' : asking ? 'mail.unsubscribe.ask' : 'mail.unsubscribe.done'),
          !who ? '' : asking ? t('mail.unsubscribe.askHint') : t('mail.unsubscribe.doneHint'),
          asking
            ? { action: `${UNSUBSCRIBE_PATH}/${token}`, button: t('mail.unsubscribe.button') }
            : undefined,
        ),
      );
  };
  app.get(`${UNSUBSCRIBE_PATH}/:token`, unsubscribe);
  app.post(`${UNSUBSCRIBE_PATH}/:token`, unsubscribe);

  // Password vault: sign-ins are listed without their passwords.
  // Model services besides the bots' own: embeddings for memory search, speech in and out.
  const AiKindParams = z.object({ kind: z.enum(AI_KINDS) });
  app.get('/api/ai-endpoints', async () => ({
    ...(await s.ai.all()),
    memoryIndex: await s.embeddings.status(),
    libraryIndex: await s.librarySearch.status(),
  }));
  app.put('/api/ai-endpoints/:kind', async (req) =>
    s.ai.set(AiKindParams.parse(req.params).kind, AiEndpointSet.parse(req.body)),
  );
  app.delete('/api/ai-endpoints/:kind', async (req) => s.ai.clear(AiKindParams.parse(req.params).kind));
  app.post('/api/ai-endpoints/:kind/test', async (req) => {
    const { kind } = AiKindParams.parse(req.params);
    try {
      if (kind === 'embeddings') return { ok: true, detail: String((await s.embeddings.test()).dimensions) };
      if (kind === 'stt') return { ok: true, detail: await d.transcribe.test() };
      return { ok: true, detail: String((await s.speech.test()).bytes) };
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : String(err) };
    }
  });

  // OpenAPI documents whose operations bots may call, with a saved API key.
  app.get('/api/api-sources', async () => s.apiSources.list());
  app.post('/api/api-sources', async (req) => s.apiSources.create(ApiSourceCreate.parse(req.body)));
  app.post('/api/api-sources/:id/refresh', async (req) =>
    s.apiSources.refresh(IdParams.parse(req.params).id),
  );
  app.delete('/api/api-sources/:id', async (req) => {
    await s.apiSources.remove(IdParams.parse(req.params).id);
    return { ok: true };
  });

  // API keys bots call services with; listed without their values. Each is a person's own or the
  // team's, as sign-ins are.
  /** A key a person may change: their own, or the team's when they look after the server. */
  const keyFor = async (req: FastifyRequest, id: string) => {
    const k = await s.apiCredentials.get(id);
    const who = me(req);
    if (k.userId && k.userId !== who.userId) throw notFound('apiKey');
    if (!k.userId && !managesServer(who.role)) throw new HttpError(403, 'error.adminOnly');
    return k;
  };
  app.get('/api/api-keys', async (req) => s.apiCredentials.list(me(req).userId));
  app.post('/api/api-keys', async (req) => {
    const { team, ...body } = ApiCredentialCreate.parse(req.body);
    // Left out, a key is the team's for those who look after the server, as every key was before
    // keys had owners, and the person's own for everyone else.
    const owner = ownerFor(req, team ?? managesServer(me(req).role));
    if (owner) await checkOwnBots(req, body.botIds);
    return s.apiCredentials.create(body, owner ?? null);
  });
  // A trap key: always the person's own, with an address the server makes up.
  app.post('/api/api-keys/trap', async (req) => {
    const body = TrapKeyCreate.parse(req.body);
    await checkOwnBots(req, body.botIds);
    return s.apiCredentials.createTrap(body, me(req).userId);
  });
  // Alarms of a bot caught steered by text it read: the person's own, marked seen once read.
  app.post('/api/canary-alarms/:id/seen', async (req) => {
    await s.canary.seen(IdParams.parse(req.params).id, me(req).userId);
    return { ok: true };
  });
  // Promises made to the person by a bot, or by the person to others: their own, never anyone else's.
  app.get('/api/promises', async (req) => s.promises.list(me(req).userId));
  app.post('/api/promises/:id/done', async (req) =>
    s.promises.close(IdParams.parse(req.params).id, me(req).userId, 'done'),
  );
  app.post('/api/promises/:id/drop', async (req) =>
    s.promises.close(IdParams.parse(req.params).id, me(req).userId, 'dropped'),
  );
  // Routines suggested from what the person keeps asking by hand: their own, never anyone else's.
  app.get('/api/routine-suggestions', async (req) => s.routineSuggestions.list(me(req)));
  app.post('/api/routine-suggestions/:id/accept', async (req) =>
    s.routineSuggestions.accept(
      IdParams.parse(req.params).id,
      me(req),
      RoutineSuggestionAccept.parse(req.body ?? {}),
    ),
  );
  app.post('/api/routine-suggestions/:id/dismiss', async (req) =>
    s.routineSuggestions.dismiss(IdParams.parse(req.params).id, me(req).userId),
  );
  // Skills suggested from many-step tasks the person keeps asking for: their own, never anyone else's.
  app.get('/api/skill-suggestions', async (req) => s.skillSuggestions.list(me(req)));
  app.post('/api/skill-suggestions/:id/accept', async (req) =>
    s.skillSuggestions.accept(
      IdParams.parse(req.params).id,
      me(req),
      SkillSuggestionAccept.parse(req.body ?? {}),
    ),
  );
  app.post('/api/skill-suggestions/:id/dismiss', async (req) =>
    s.skillSuggestions.dismiss(IdParams.parse(req.params).id, me(req).userId),
  );
  app.post('/api/api-keys/import', async (req) => {
    const { team, ...body } = ApiKeyImport.parse(req.body);
    const owner = ownerFor(req, team ?? managesServer(me(req).role));
    if (owner) await checkOwnBots(req, body.botIds);
    return s.apiCredentials.importEnv(body, owner ?? null);
  });
  app.patch('/api/api-keys/:id', async (req) => {
    const { id } = IdParams.parse(req.params);
    const k = await keyFor(req, id);
    const { team, ...body } = ApiCredentialUpdate.parse(req.body);
    const owner = ownerFor(req, team);
    if ((owner === undefined ? k.userId : owner) && body.botIds) await checkOwnBots(req, body.botIds);
    return s.apiCredentials.update(id, body, owner);
  });
  app.delete('/api/api-keys/:id', async (req) => {
    const { id } = IdParams.parse(req.params);
    await keyFor(req, id);
    await s.apiCredentials.remove(id);
    return { ok: true };
  });
  /** A sign-in a person may change: their own, or the team's when they look after the server. */
  const loginFor = async (req: FastifyRequest, id: string) => {
    const v = await s.vault.get(id);
    const who = me(req);
    if (v.userId && v.userId !== who.userId) throw notFound('vault');
    if (!v.userId && !managesServer(who.role)) throw new HttpError(403, 'error.adminOnly');
    return v;
  };
  // The browsers a person keeps apart for their bots: one client's sign-ins, one team's, one
  // account's. A profile is only ever reached by its owner, so it never crosses accounts.
  app.get('/api/browser-profiles', async (req) => s.browserProfiles.list(me(req).userId));
  app.post('/api/browser-profiles', async (req) => {
    const { name } = BrowserProfileCreate.parse(req.body);
    return s.browserProfiles.create(me(req).userId, name);
  });
  app.patch('/api/browser-profiles/:id', async (req) => {
    const { id } = IdParams.parse(req.params);
    const { name } = BrowserProfileUpdate.parse(req.body);
    return s.browserProfiles.rename(me(req).userId, id, name);
  });
  // The desktop app's browser keeps a profile's sign-ins in storage of its own, which goes too.
  const forgetDeskProfile = async (profileId: string) => {
    if (d.config.desktopBrowser && deskAvailable())
      await askDesk({ op: 'forgetBrowserProfile', profileId }).catch(() => {});
  };
  app.post('/api/browser-profiles/:id/clear', async (req) => {
    const { id } = IdParams.parse(req.params);
    await s.browserProfiles.clear(me(req).userId, id);
    await forgetDeskProfile(id);
    return { ok: true };
  });
  app.delete('/api/browser-profiles/:id', async (req) => {
    const { id } = IdParams.parse(req.params);
    await s.browserProfiles.remove(me(req).userId, id);
    await forgetDeskProfile(id);
    return { ok: true };
  });
  // What one bot's browser runs in; null puts it on a profile of its own again.
  app.put('/api/bots/:id/browser-profile', async (req) => {
    const { id } = IdParams.parse(req.params);
    await requireBotOwner(req, id);
    const { profileId } = BrowserProfileAssign.parse(req.body);
    await s.browserProfiles.assign(id, profileId);
    return { ok: true };
  });
  app.get('/api/vault', async (req) => s.vault.list(me(req).userId));
  app.post('/api/vault', async (req) => {
    const { team, ...body } = VaultLoginCreate.parse(req.body);
    const owner = ownerOrSelf(req, team);
    if (owner) await checkOwnBots(req, body.botIds);
    return s.vault.save(body, owner);
  });
  app.patch('/api/vault/:id', async (req) => {
    const { id } = IdParams.parse(req.params);
    const v = await loginFor(req, id);
    const { team, ...body } = VaultLoginUpdate.parse(req.body);
    const owner = ownerFor(req, team);
    if ((owner === undefined ? v.userId : owner) && body.botIds) await checkOwnBots(req, body.botIds);
    return s.vault.update(id, body, owner);
  });
  app.post('/api/vault/import', async (req) => {
    const { team, ...body } = VaultImport.parse(req.body);
    const owner = ownerOrSelf(req, team);
    if (owner) await checkOwnBots(req, body.botIds);
    return s.vault.importCsv(body, owner);
  });
  app.delete('/api/vault/:id', async (req) => {
    const { id } = IdParams.parse(req.params);
    await loginFor(req, id);
    await s.vault.remove(id);
    return { ok: true };
  });

  /** A password manager a person may change: their own, or the team's when they look after the server. */
  const managerFor = async (req: FastifyRequest, id: string) => {
    const m = await s.passwordManagers.get(id);
    const who = me(req);
    if (m.userId && m.userId !== who.userId) throw notFound('vault');
    if (!m.userId && !managesServer(who.role)) throw new HttpError(403, 'error.adminOnly');
    return m;
  };
  app.get('/api/password-managers', async (req) => s.passwordManagers.list(me(req).userId));
  app.post('/api/password-managers', async (req) => {
    const { team, ...body } = PasswordManagerCreate.parse(req.body);
    const owner = ownerOrSelf(req, team);
    if (owner) await checkOwnBots(req, body.botIds);
    return s.passwordManagers.create(body, owner);
  });
  app.patch('/api/password-managers/:id', async (req) => {
    const { id } = IdParams.parse(req.params);
    const m = await managerFor(req, id);
    const { team, ...body } = PasswordManagerUpdate.parse(req.body);
    const owner = ownerFor(req, team);
    if ((owner === undefined ? m.userId : owner) && body.botIds) await checkOwnBots(req, body.botIds);
    return s.passwordManagers.update(id, body, owner);
  });
  app.post('/api/password-managers/:id/refresh', async (req) => {
    const { id } = IdParams.parse(req.params);
    await managerFor(req, id);
    return s.passwordManagers.refresh(id);
  });
  app.delete('/api/password-managers/:id', async (req) => {
    const { id } = IdParams.parse(req.params);
    await managerFor(req, id);
    await s.passwordManagers.remove(id);
    return { ok: true };
  });

  /** A card a person may change: their own, or the team's when they look after the server. */
  const cardFor = async (req: FastifyRequest, id: string) => {
    const c = await s.cards.get(id);
    const who = me(req);
    if (c.userId && c.userId !== who.userId) throw notFound('vault');
    if (!c.userId && !managesServer(who.role)) throw new HttpError(403, 'error.adminOnly');
    return c;
  };
  app.get('/api/cards', async (req) => s.cards.list(me(req).userId));
  app.post('/api/cards', async (req) => {
    const { team, ...body } = PaymentCardCreate.parse(req.body);
    const owner = ownerOrSelf(req, team);
    if (owner) await checkOwnBots(req, body.botIds);
    return s.cards.create(body, owner);
  });
  app.patch('/api/cards/:id', async (req) => {
    const { id } = IdParams.parse(req.params);
    const c = await cardFor(req, id);
    const { team, ...body } = PaymentCardUpdate.parse(req.body);
    const owner = ownerFor(req, team);
    if ((owner === undefined ? c.userId : owner) && body.botIds) await checkOwnBots(req, body.botIds);
    return s.cards.update(id, body, owner);
  });
  app.delete('/api/cards/:id', async (req) => {
    const { id } = IdParams.parse(req.params);
    await cardFor(req, id);
    await s.cards.remove(id);
    return { ok: true };
  });

  /** Contact details a person may change: their own, or the team's when they look after the server. */
  const contactFor = async (req: FastifyRequest, id: string) => {
    const c = await s.contacts.get(id);
    const who = me(req);
    if (c.userId && c.userId !== who.userId) throw notFound('vault');
    if (!c.userId && !managesServer(who.role)) throw new HttpError(403, 'error.adminOnly');
    return c;
  };
  app.get('/api/contacts', async (req) => s.contacts.list(me(req).userId));
  app.post('/api/contacts', async (req) => {
    const { team, ...body } = ContactDetailsCreate.parse(req.body);
    const owner = ownerOrSelf(req, team);
    if (owner) await checkOwnBots(req, body.botIds);
    return s.contacts.create(body, owner);
  });
  app.patch('/api/contacts/:id', async (req) => {
    const { id } = IdParams.parse(req.params);
    const c = await contactFor(req, id);
    const { team, ...body } = ContactDetailsUpdate.parse(req.body);
    const owner = ownerFor(req, team);
    if ((owner === undefined ? c.userId : owner) && body.botIds) await checkOwnBots(req, body.botIds);
    return s.contacts.update(id, body, owner);
  });
  app.delete('/api/contacts/:id', async (req) => {
    const { id } = IdParams.parse(req.params);
    await contactFor(req, id);
    await s.contacts.remove(id);
    return { ok: true };
  });

  // Chat apps: a bot's own Telegram bot.
  app.get('/api/bots/:id/telegram', async (req) => s.telegram.status(IdParams.parse(req.params).id));
  app.put('/api/bots/:id/telegram', async (req) =>
    s.telegram.connect(IdParams.parse(req.params).id, TelegramConnect.parse(req.body).token, me(req).userId),
  );
  app.patch('/api/bots/:id/telegram', async (req) =>
    s.telegram.update(IdParams.parse(req.params).id, TelegramUpdate.parse(req.body)),
  );
  app.post('/api/bots/:id/telegram/pair', async (req) => s.telegram.pair(IdParams.parse(req.params).id));
  app.delete('/api/bots/:id/telegram', async (req) => {
    await s.telegram.disconnect(IdParams.parse(req.params).id);
    return { ok: true };
  });

  // Chat apps: WhatsApp through a linked device, for whichever bot is chosen.
  app.get('/api/whatsapp', async () => s.whatsapp.status());
  app.put('/api/whatsapp', async (req) => {
    const body = WhatsAppSet.parse(req.body);
    if (body.botId) await s.access.requireBot(me(req), body.botId, 'chat');
    return s.whatsapp.configure(body, me(req).userId);
  });
  app.post('/api/whatsapp/link', async () => s.whatsapp.link());
  // Its groups are listed only to the person whose WhatsApp it is.
  app.get('/api/whatsapp/groups', async (req) => {
    if ((await s.whatsapp.ownerId()) !== me(req).userId)
      throw new HttpError(403, 'error.whatsappGroupNotYours');
    return s.whatsapp.groups();
  });
  app.delete('/api/whatsapp', async () => s.whatsapp.disconnect());
  // The server's Slack app, set up by those who look after the server; each person links their own
  // Slack account to it with a code.
  app.get('/api/slack', async () => s.slack.status());
  app.put('/api/slack', async (req) => s.slack.connect(SlackConnect.parse(req.body)));
  app.patch('/api/slack', async (req) => s.slack.update(SlackUpdate.parse(req.body)));
  app.delete('/api/slack', async () => {
    await s.slack.disconnect();
    return { ok: true };
  });
  app.get('/api/slack/me', async (req) => s.slack.link(me(req).userId));
  app.post('/api/slack/me/code', async (req) => s.slack.newCode(me(req).userId));
  app.delete('/api/slack/me', async (req) => s.slack.unlink(me(req).userId));
  // The server's Teams bot, set up by those who look after the server; each person links their own
  // Teams account to it with a code.
  app.get('/api/teams', async () => s.teams.status());
  app.put('/api/teams', async (req) => s.teams.connect(TeamsConnect.parse(req.body)));
  app.patch('/api/teams', async (req) => s.teams.update(TeamsUpdate.parse(req.body)));
  app.delete('/api/teams', async () => {
    await s.teams.disconnect();
    return { ok: true };
  });
  app.get('/api/teams/me', async (req) => s.teams.link(me(req).userId));
  app.post('/api/teams/me/code', async (req) => s.teams.newCode(me(req).userId));
  app.delete('/api/teams/me', async (req) => s.teams.unlink(me(req).userId));
  // The Teams app to upload to the organization, so the bot can be added to teams and group chats.
  app.get('/api/teams/package', async (_req, reply) => {
    const data = await s.teams.appPackage();
    reply.header('content-disposition', 'attachment; filename="leafbot-teams.zip"');
    reply.header('x-content-type-options', 'nosniff');
    reply.type('application/zip');
    return reply.send(data);
  });
  // What Teams delivers: no access key, each request carries the Bot Framework's signed token,
  // which the channel checks before it reads anything.
  app.post(TEAMS_PATH, { bodyLimit: TEAMS_BODY_MAX }, async (req, reply) => {
    const status = await s.teams.receive(req.headers.authorization, req.body);
    return reply.code(status).send(status === 200 ? {} : { ok: false });
  });
  // The server's Discord bot, set up by those who look after the server. People in the Discord
  // servers it is in have no account here and link nothing.
  app.get('/api/discord', async () => s.discord.status());
  app.put('/api/discord', async (req) => s.discord.connect(DiscordConnect.parse(req.body)));
  app.patch('/api/discord', async (req) => s.discord.update(DiscordUpdate.parse(req.body)));
  app.delete('/api/discord', async () => {
    await s.discord.disconnect();
    return { ok: true };
  });

  // Memory: each person's notes about themselves, and the notes of the bots they may change.
  const memoryReach = async (req: FastifyRequest): Promise<MemoryReach> => ({
    userId: me(req).userId,
    botIds: await s.access.botIds(me(req), 'edit'),
    places: await s.memory.placesFor(me(req).userId, managesServer(me(req).role)),
    managesServer: managesServer(me(req).role),
  });
  /** A note the person reaches; another's reads as missing. */
  const ownNote = async (req: FastifyRequest, id: string) => {
    const reach = await memoryReach(req);
    const note = await s.memory.get(id);
    if (!s.memory.canEdit(note, reach.botIds, reach.userId, reach.places, reach.managesServer)) {
      // Everyone sees the notes for every bot; only those who look after the server change them.
      if (note.scope === 'common') throw new HttpError(403, 'error.adminOnly');
      throw notFound('memory');
    }
    return note;
  };
  /**
   * A typed note's address as the person gave it: a whole address for a person, a domain for an
   * organisation (not a free mail service's). Refused when it does not fit; null clears it.
   */
  const addressFor = (kind: MemoryKind | null | undefined, given: string | null | undefined) => {
    if (given === undefined) return undefined;
    if (!given?.trim()) return null;
    const address = kind === 'person' || kind === 'org' ? noteAddress(kind, given) : null;
    if (!address)
      throw new HttpError(400, kind === 'org' ? 'error.memoryBadDomain' : 'error.memoryBadAddress');
    return address;
  };
  /** A waiting change the person decides on; another's reads as missing. */
  const ownChange = async (req: FastifyRequest, id: string) => {
    const change = (await s.memory.pending(await memoryReach(req))).find((c) => c.id === id);
    if (!change) throw notFound('memory');
    return change;
  };
  app.get('/api/memory', async (req) => {
    const q = z
      .object({
        scope: z.enum(['bot', 'user', 'room', 'common']).optional(),
        botId: z.string().optional(),
      })
      .parse(req.query);
    return s.memory.list({ ...q, reach: await memoryReach(req) });
  });
  app.get('/api/memory/graph', async (req) => s.memory.graph(await memoryReach(req)));
  app.post('/api/memory', async (req) => {
    const b = MemoryCreate.parse(req.body);
    // A bot's note needs its bot, and leave to change it.
    if (b.scope === 'bot') await s.access.requireBot(me(req), b.botId ?? '', 'edit');
    // A note for every bot reaches everyone's conversations: those who look after the server write it.
    if (b.scope === 'common') requireAdmin(me(req));
    const address = addressFor(b.kind, b.address);
    // `source` says a person wrote it; the history says which person.
    return s.memory.create({ ...b, address, userId: me(req).userId, source: 'user', actor: actorOf(req) });
  });
  app.patch('/api/memory/:id', async (req) => {
    const id = IdParams.parse(req.params).id;
    const before = await ownNote(req, id);
    // A change of the words may carry the version it was made on; pinning alone has none.
    const { updatedAt, verified, address: given, ...patch } = MemoryUpdate.parse(req.body);
    const kind = patch.kind === undefined ? before.kind : patch.kind;
    // A note made another kind of thing keeps its address only as far as it fits that kind.
    const address =
      given === undefined && kind !== before.kind && before.address
        ? kind === 'person' || kind === 'org'
          ? noteAddress(kind, before.address)
          : null
        : addressFor(kind, given);
    // A tie only to a note the person sees, so a tie never names one out of their reach.
    if (patch.links?.length) {
      const seen = await s.memory.reachableIds(patch.links, await memoryReach(req));
      if (patch.links.some((l) => !seen.has(l))) throw notFound('memory');
    }
    // Words the person wrote, or a note they say is right, are theirs: no longer outside text's.
    const vouched = verified || patch.content !== undefined;
    return s.memory.update(
      id,
      {
        ...patch,
        ...(address !== undefined && { address }),
        ...(vouched && { unverified: false }),
        expectedUpdatedAt: updatedAt,
      },
      actorOf(req),
    );
  });
  // Every note one bot keeps for itself.
  app.delete('/api/bots/:id/memory', async (req) =>
    s.memory.removeForBot(IdParams.parse(req.params).id, actorOf(req)),
  );
  app.delete('/api/memory/:id', async (req) => {
    const id = IdParams.parse(req.params).id;
    await ownNote(req, id);
    await s.memory.remove(id, actorOf(req));
    return { ok: true };
  });
  // What happened to the notes the person reaches now.
  app.get('/api/memory-history', async (req) => {
    return s.memory.history(100, await memoryReach(req));
  });
  // Memory changes still waiting from before every change was made at once; none waits now.
  app.get('/api/memory-changes', async (req) => s.memory.pending(await memoryReach(req)));
  app.post('/api/memory-changes/:id/accept', async (req) => {
    const id = IdParams.parse(req.params).id;
    const { content } = z.object({ content: z.string().trim().max(2000).optional() }).parse(req.body ?? {});
    await ownChange(req, id);
    await s.memory.accept(id, content);
    return { ok: true };
  });
  app.delete('/api/memory-changes/:id', async (req) => {
    const id = IdParams.parse(req.params).id;
    await ownChange(req, id);
    await s.memory.reject(id);
    return { ok: true };
  });
  // Gaps bots found in what they know and could not fill; the person answers or puts them aside.
  app.get('/api/memory/flags', async (req) => s.memoryFlags.list(await memoryReach(req)));
  app.post('/api/memory/flags/:id/answer', async (req) => {
    const id = IdParams.parse(req.params).id;
    const { text } = z.object({ text: z.string().trim().min(1).max(2000) }).parse(req.body);
    await s.memoryFlags.answer(id, text, await memoryReach(req));
    return { ok: true };
  });
  app.post('/api/memory/flags/:id/dismiss', async (req) => {
    await s.memoryFlags.dismiss(IdParams.parse(req.params).id, await memoryReach(req));
    return { ok: true };
  });
  // Notes no bot uses any more, offered to the user to keep or delete.
  app.get('/api/memory-stale', async (req) => s.memory.stale(new Date(), await memoryReach(req)));
  // Deletes the ones of `ids` that are still unused; a note a bot used since the list was shown stays.
  app.post('/api/memory-stale/delete', async (req) => {
    const { ids } = z.object({ ids: z.array(z.string().min(1).max(64)).max(5000) }).parse(req.body);
    const still = new Set((await s.memory.stale(new Date(), await memoryReach(req))).map((m) => m.id));
    return s.memory.removeMany(
      ids.filter((id) => still.has(id)),
      actorOf(req),
    );
  });

  // Routines
  // Bots exported from another assistant app, sent as the file itself. `preview` saves nothing.
  // The bots as an import file; `ids` picks some (comma separated), otherwise every active one.
  app.get('/api/export/bots', async (req, reply) => {
    const { ids } = z.object({ ids: z.string().max(20_000).optional() }).parse(req.query);
    const file = await s.botImport.export(ids ? ids.split(',').filter(Boolean) : undefined);
    const day = new Date().toISOString().slice(0, 10);
    reply.header('content-disposition', `attachment; filename="leafbot-bots-${day}.json"`);
    return file;
  });
  // The file, or the other app's reply pasted as it came: the document is found in its words,
  // repaired and its parts joined before the import reads it.
  app.post('/api/import/bots', async (req) => {
    const { preview } = z.object({ preview: z.enum(['1']).optional() }).parse(req.query);
    if (!(req.body instanceof Readable)) throw new HttpError(415, 'error.uploadType');
    const raw = importDocument(await readText(req.body, MAX_BOT_IMPORT_BYTES));
    return preview ? s.botImport.preview(raw) : s.botImport.commit(raw);
  });

  // Moving from Grok Bot on the person's own computer: the export files it wrote to Downloads,
  // and whether its desktop app is here, whose bots' chats can come over. Only the owner may, as
  // these read the computer's home folder; a server elsewhere has neither.
  app.get('/api/import/grok', async () => {
    const home = homedir();
    return {
      onComputer: d.config.onUserComputer,
      files: d.config.onUserComputer ? findExports(home) : [],
      appBots: d.config.onUserComputer ? grokBotNames(home) : null,
    };
  });
  app.post('/api/import/grok/files', async (req) => {
    if (!d.config.onUserComputer) throw new HttpError(404, 'error.notFound');
    const { names } = z.object({ names: z.array(z.string().max(200)).min(1).max(5) }).parse(req.body);
    try {
      return { text: readExports(homedir(), names) };
    } catch {
      throw new HttpError(404, 'error.fileMissing');
    }
  });
  // Each moved bot's chat from the Grok Bot app, by its name there, into a conversation here.
  app.post('/api/import/grok/chats', async (req) => {
    if (!d.config.onUserComputer) throw new HttpError(404, 'error.notFound');
    const { bots } = z
      .object({
        bots: z
          .array(z.object({ id: z.string().min(1).max(64), name: z.string().min(1).max(200) }))
          .min(1)
          .max(BOT_IMPORT_LIMITS.bots),
      })
      .parse(req.body);
    const t = await s.settings.translator();
    const userId = me(req).userId;
    const out = [];
    for (const bot of bots) {
      await s.bots.get(bot.id);
      out.push({
        id: bot.id,
        ...(await s.botImport.importGrokChat({
          botId: bot.id,
          name: bot.name,
          userId,
          title: t('import.grokChatTitle'),
          home: homedir(),
        })),
      });
    }
    return out;
  });
  // The link Grok Bot sends bots over, and the names of what has arrived on it.
  app.get('/api/import/grok/link', async () => moveLink.state());
  app.post('/api/import/grok/link', async () => {
    if (!moveLink.available()) throw new HttpError(404, 'error.moveUnavailable');
    try {
      return await moveLink.connect();
    } catch (err) {
      console.warn('grok move link:', (err as Error).message);
      throw new HttpError(502, 'error.moveFailed');
    }
  });
  app.delete('/api/import/grok/link', async () => moveLink.end());
  // The arrivals up to `upTo` as one text for the preview; they stay offered until imported.
  app.get('/api/import/grok/link/texts', async (req) => {
    const { upTo } = z.object({ upTo: z.coerce.number().int().min(1) }).parse(req.query);
    const text = moveLink.texts(upTo);
    if (text === null) throw new HttpError(404, 'error.moveUnavailable');
    return { text };
  });
  app.post('/api/import/grok/link/imported', async (req) =>
    moveLink.imported(z.object({ upTo: z.number().int().min(1) }).parse(req.body).upTo),
  );
  // The link itself, where the server has a public address: its key is the only way in. A wrong
  // key is turned away before the body is read; on the right one only POST carries a message.
  const moveKey = async (req: FastifyRequest, reply: FastifyReply) => {
    const key = (req.params as { key?: unknown }).key;
    if (typeof key !== 'string' || !moveLink.matches(key)) return reply.code(404).send();
  };
  app.post(`${MOVE_HOOK_PATH}/:key`, { bodyLimit: MOVE_BODY_MAX, onRequest: moveKey }, async (req, reply) => {
    reply.hijack();
    await moveLink.handle(req.raw, reply.raw, req.body);
  });
  app.route({
    method: ['GET', 'DELETE'],
    url: `${MOVE_HOOK_PATH}/:key`,
    onRequest: moveKey,
    handler: async (_req, reply) =>
      reply.code(405).header('allow', 'POST').type('application/json').send(MOVE_NOT_ALLOWED),
  });

  // What a Grok Bot share link shows: the bot's name, who shared it and its description. Read
  // here, since the page cannot read another site; the rest of the bot comes in the import file.
  app.post('/api/import/grok-link', async (req) =>
    readGrokLink(z.object({ url: z.string().min(1).max(2000) }).parse(req.body).url),
  );

  // A whole backup, sealed with a password: written on the server, then downloaded once.
  app.post('/api/backup', async (req) => {
    const { password } = z.object({ password: z.string().max(1000) }).parse(req.body);
    return d.backup.create(password);
  });
  app.get('/api/backup/:id', async (req, reply) => {
    const file = d.backup.path(IdParams.parse(req.params).id);
    if (!file) throw new HttpError(404, 'error.notFound');
    const day = new Date().toISOString().slice(0, 10);
    reply.header('content-disposition', `attachment; filename="leafbot-backup-${day}.ybk"`);
    reply.header('content-length', statSync(file).size);
    reply.type('application/octet-stream');
    // One download: the file holds everything, so it does not wait on the server once fetched.
    reply.raw.once('finish', () => void rm(file, { force: true }));
    return reply.send(createReadStream(file));
  });
  // The password comes in a header, URI-encoded, since the body is the file itself.
  app.post('/api/backup/restore', async (req) => {
    if (!(req.body instanceof Readable)) throw new HttpError(415, 'error.uploadType');
    const raw = req.headers['x-backup-password'];
    let password = '';
    try {
      password = decodeURIComponent(typeof raw === 'string' ? raw : '');
    } catch {
      throw new HttpError(400, 'error.backupWrongPassword');
    }
    return d.backup.restore(req.body, password);
  });

  app.get('/api/routines', async (req) => {
    const q = z.object({ botId: z.string().optional() }).parse(req.query);
    // A routine runs as its bot's work: those who may change the bot see and set it.
    const editable = new Set(await s.access.botIds(me(req), 'edit'));
    return (await s.routines.list(q.botId)).filter((r) => editable.has(r.botId));
  });
  app.post('/api/routines', async (req) => {
    const body = RoutineCreate.parse(req.body);
    await s.access.requireBot(me(req), body.botId, 'edit');
    return s.routines.create(body, me(req).userId);
  });
  app.patch('/api/routines/:id', async (req) =>
    s.routines.update(IdParams.parse(req.params).id, RoutineUpdate.parse(req.body), me(req).userId),
  );
  app.get('/api/routines/health', async (req) => s.routineHealth.list(me(req)));
  app.get('/api/unused', async (req) => s.unused.list(me(req)));
  app.post('/api/routines/:id/health/dismiss', async (req) =>
    s.routineHealth.dismiss(
      me(req),
      IdParams.parse(req.params).id,
      RoutineHealthDismiss.parse(req.body).finding,
    ),
  );
  app.delete('/api/routines/:id', async (req) => {
    await s.routines.remove(IdParams.parse(req.params).id, me(req).userId);
    return { ok: true };
  });
  // A script may start a routine and hand it some text: `{ "payload": "…" }`, or a text body.
  app.post('/api/routines/:id/failure-seen', async (req) => {
    await s.routines.failureSeen(IdParams.parse(req.params).id);
    return { ok: true };
  });
  app.post('/api/routines/:id/run', async (req) => {
    const body = req.body;
    const payload =
      typeof body === 'string'
        ? body
        : z
            .object({ payload: z.string().optional() })
            .catch({})
            .parse(body ?? {}).payload;
    if (payload !== undefined && payload.length > MAX_PAYLOAD) {
      throw new HttpError(413, 'error.payloadTooLarge', { max: MAX_PAYLOAD });
    }
    // Values typed for this run's inputs, when the app asked for them.
    const given =
      body && typeof body === 'object' && 'inputs' in body
        ? z.object({ inputs: RoutineInputs }).parse(body).inputs
        : undefined;
    return s.routines.runNow(IdParams.parse(req.params).id, payload?.trim() || undefined, given);
  });
  app.post('/api/routines/:id/webhook', async (req) =>
    s.routines.setWebhook(IdParams.parse(req.params).id, true),
  );
  app.delete('/api/routines/:id/webhook', async (req) =>
    s.routines.setWebhook(IdParams.parse(req.params).id, false),
  );
  app.put('/api/routines/:id/webhook-secret', async (req) =>
    s.routines.setWebhookSecret(IdParams.parse(req.params).id, RoutineWebhookSecret.parse(req.body).secret),
  );
  const WebhookParams = z.object({ id: z.string().min(1).max(64), token: z.string().min(1).max(100) });
  const webhookHooks: RouteShorthandOptions = {
    // The secret is in the address, so it is checked before a byte of the body is read: a caller
    // without it cannot make the server hold megabytes for nothing.
    async onRequest(req) {
      const p = WebhookParams.safeParse(req.params);
      if (!p.success || !(await s.routines.webhookOpen(p.data.id, p.data.token)))
        throw new HttpError(404, 'error.notFound');
    },
    // A signed call is checked against the body exactly as it was sent, before it is parsed.
    async preParsing(req, _reply, payload) {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of payload) {
        size += (chunk as Buffer).length;
        if (size > WEBHOOK_BODY_MAX)
          throw new HttpError(413, 'error.payloadTooLarge', { max: WEBHOOK_BODY_MAX });
        chunks.push(chunk as Buffer);
      }
      const raw = Buffer.concat(chunks);
      (req as { rawBody?: Buffer }).rawBody = raw;
      return Readable.from([raw]);
    },
  };
  // A service without the access key starts a routine through its secret address. The request's
  // body, whatever it is, goes to the bot as data.
  app.post(`${WEBHOOK_PATH}/:id/:token`, webhookHooks, async (req, reply) => {
    const p = WebhookParams.parse(req.params);
    const body = req.body;
    const raw =
      body === undefined || body === null
        ? ''
        : typeof body === 'string'
          ? body
          : JSON.stringify(body, null, 2);
    const payload = raw.length > MAX_PAYLOAD ? `${raw.slice(0, MAX_PAYLOAD)}…` : raw;
    // Senders that retry name each delivery; the same one sent again runs once.
    const header = (name: string) => {
      const v = req.headers[name];
      return typeof v === 'string' ? v : undefined;
    };
    const delivery =
      header('idempotency-key') ??
      header('x-github-delivery') ??
      header('webhook-id') ??
      header('x-webhook-id');
    // Apps name the kind of event in a header, and most sign the body (see `checkSignature`).
    const run = await s.routines.runFromWebhook(p.id, p.token, payload.trim() || undefined, delivery, {
      event: eventHeader(header),
      header,
      raw: (req as { rawBody?: Buffer }).rawBody,
    });
    if (run === false) throw new HttpError(404, 'error.notFound');
    if (run === 'signature') throw new HttpError(401, 'error.webhookSignature');
    if (run === 'ping') return reply.code(200).send({ ok: true, runId: null, status: 'ping' });
    if (run === 'filtered' || run === 'duplicate')
      return reply.code(202).send({ ok: true, runId: null, status: run });
    // An earlier run is still going: the sender is asked to deliver this one again in a minute.
    if (run === 'busy')
      return reply.code(429).header('retry-after', '60').send({ ok: false, status: 'busy' });
    return reply.code(202).send({ ok: true, runId: run?.id ?? null, status: run?.status ?? 'skipped' });
  });
  app.get('/api/routines/:id/runs', async (req) => s.routines.runs(IdParams.parse(req.params).id));
  // A run with steps that failed or was stopped goes on from that step.
  app.post('/api/routines/:id/runs/:runId/retry', async (req) => {
    const p = RunParams.parse(req.params);
    return s.routines.retryRun(p.id, p.runId);
  });
  app.post('/api/routines/:id/runs/:runId/end-wait', async (req) => {
    const p = RunParams.parse(req.params);
    return s.routines.endWait(p.id, p.runId);
  });
  app.get('/api/routines/:id/revisions', async (req) => s.routines.revisions(IdParams.parse(req.params).id));
  // Only proposed: the person applies it with a change of the routine, as any other.
  app.post('/api/routines/:id/fix', async (req) =>
    s.routines.proposeFix(IdParams.parse(req.params).id, me(req).userId),
  );
  app.get('/api/routines/:id/versions', async (req) =>
    s.routines.versionStats(IdParams.parse(req.params).id),
  );
  // Trying a routine without doing anything; each person sees only the rehearsals they asked for.
  app.post('/api/routines/:id/rehearse', async (req) =>
    s.rehearsals.start(IdParams.parse(req.params).id, me(req).userId, RehearsalStart.parse(req.body ?? {})),
  );
  app.get('/api/routines/:id/rehearsals', async (req) =>
    s.rehearsals.list(IdParams.parse(req.params).id, me(req).userId),
  );
  app.get('/api/routines/:id/rehearsals/:rehearsalId', async (req) => {
    const p = z
      .object({ id: z.string().min(1).max(64), rehearsalId: z.string().min(1).max(64) })
      .parse(req.params);
    return s.rehearsals.get(p.id, p.rehearsalId, me(req).userId);
  });
  app.get('/api/routines/:id/replayable', async (req) =>
    s.rehearsals.replayable(IdParams.parse(req.params).id, me(req).userId),
  );

  // Library: files in the bot's folders (read-only listing and download).
  const libraryRoots = async (botId: string) => {
    const bot = await s.bots.get(botId);
    const root = resolve(d.config.dataDir, 'workspaces');
    const roots = [join(root, 'bots', bot.id)];
    if (bot.groupId) roots.push(join(root, 'groups', bot.groupId, 'files'));
    return { root, roots, bot };
  };
  app.get('/api/bots/:id/library', async (req) => {
    const botId = IdParams.parse(req.params).id;
    const { root, roots } = await libraryRoots(botId);
    const out: LibraryFile[] = [];
    const madeByPerson = await s.threads.attachedPaths(botId);
    const pinned = await s.threads.libraryPins(me(req).userId, botId);
    const walk = (dir: string, depth: number) => {
      if (depth > 6 || out.length > 500) return;
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (e.name.startsWith('.')) continue;
        const full = join(dir, e.name);
        if (e.isSymbolicLink()) continue;
        const path = relative(root, full);
        if (e.isDirectory()) {
          if (!hiddenFromLibrary(path, { dir: true, size: 0 })) walk(full, depth + 1);
        } else if (e.isFile()) {
          const st = statSync(full);
          // Left out before the cap, so they no longer push the person's files off the list.
          if (hiddenFromLibrary(path, { dir: false, size: st.size })) continue;
          out.push({
            path,
            name: e.name,
            size: st.size,
            modifiedAt: st.mtime.toISOString(),
            madeBy: madeByPerson.has(path) ? 'person' : 'bot',
            pinned: pinned.has(path),
            preview: previewLine(full, e.name, st.size),
          });
        }
      }
    };
    for (const r of roots) walk(r, 0);
    // What the person pinned comes first, each group newest first.
    return out.sort(
      (a, b) => Number(b.pinned) - Number(a.pinned) || b.modifiedAt.localeCompare(a.modifiedAt),
    );
  });
  // When a file last changed, for a page open on screen to tell that the bot has made a new version.
  app.get('/api/bots/:id/library/stat', async (req) => {
    const { path } = z.object({ path: z.string().min(1) }).parse(req.query);
    const { st } = await libraryFile(IdParams.parse(req.params).id, path, me(req));
    return { modifiedAt: st.mtime.toISOString(), size: st.size };
  });
  app.put('/api/bots/:id/library/pin', async (req) => {
    const botId = IdParams.parse(req.params).id;
    const { path, pinned } = LibraryPin.parse(req.body);
    // Only a file the person can open can be pinned, so the list holds no path of someone else's.
    await libraryFile(botId, path, me(req));
    await s.threads.setLibraryPin(me(req).userId, botId, path, pinned);
    return { ok: true };
  });
  /** A file in the bot's folders, resolved past symlinks so a link cannot point outside them. */
  /**
   * A file of a bot's folders. `who`, when given, may open it only if they may change the bot, or
   * the file is in one of their own conversations' folders: those who only talk with a bot get the
   * files it hands them, not everyone's.
   */
  const libraryFile = async (botId: string, path: string, who?: Principal) => {
    const { root, roots, bot } = await libraryRoots(botId);
    let full: string;
    try {
      const found = findLinkedFile(root, path, bot);
      if (!found) throw new Error('missing');
      full = realpathSync(found);
    } catch {
      throw new HttpError(404, 'error.fileMissing');
    }
    const realRoots = roots.flatMap((r) => {
      try {
        return [realpathSync(r)];
      } catch {
        return [];
      }
    });
    if (!realRoots.some((r) => full.startsWith(r + sep))) throw new HttpError(403, 'error.fileForbidden');
    if (who && !atLeast(await s.access.level(who, botId), 'edit')) {
      let threads = '';
      try {
        threads = realpathSync(join(root, 'bots', botId, 'threads'));
      } catch {
        // No conversation of the bot has a folder yet.
      }
      const threadId =
        threads && full.startsWith(threads + sep) ? full.slice(threads.length + 1).split(sep)[0] : null;
      const own = threadId ? await s.access.visibleThreads(who, [threadId]) : new Set<string>();
      if (!threadId || !own.has(threadId)) throw new HttpError(403, 'error.fileForbidden');
    }
    const st = statSync(full);
    if (!st.isFile()) throw new HttpError(404, 'error.fileMissing');
    return { full, st };
  };

  // Several files of a message as one ZIP archive.
  app.get('/api/bots/:id/library/zip', async (req, reply) => {
    const botId = IdParams.parse(req.params).id;
    const q = z
      .object({
        path: z.union([z.string().min(1), z.array(z.string().min(1)).min(1).max(100)]),
        name: z.string().max(100).optional(),
      })
      .parse(req.query);
    const paths = [...new Set(Array.isArray(q.path) ? q.path : [q.path])];
    const taken = new Set<string>();
    const entries = [];
    let total = 0;
    for (const p of paths) {
      const { full, st } = await libraryFile(botId, p, me(req));
      total += st.size;
      if (total > MAX_ZIP_BYTES) {
        throw new HttpError(413, 'error.fileTooLarge', { max: Math.round(MAX_ZIP_BYTES / 1024 / 1024) });
      }
      const name = uniqueName(basename(full), taken);
      taken.add(name);
      entries.push({ name, data: await readFile(full), modifiedAt: st.mtime });
    }
    const file = encodeURIComponent(`${(q.name ?? 'files').replace(/[\\/:*?"<>|]+/g, '-')}.zip`);
    reply.header('content-disposition', `attachment; filename*=UTF-8''${file}`);
    reply.header('x-content-type-options', 'nosniff');
    reply.type('application/zip');
    return reply.send(zip(entries));
  });

  /** The MCP app view a card in the conversation shows, with the bot whose turn showed it. */
  const appView = async (messageId: string) => {
    const m = await s.threads.message(messageId);
    const app = m.props.app as
      { id: string; connectionId: string; connect?: string[]; resources?: string[] } | undefined;
    if (!app || !/^[\w-]{1,64}$/.test(app.id) || !m.author.startsWith('bot:')) {
      throw new HttpError(404, 'error.notFound');
    }
    const bot = await s.bots.get(m.author.slice(4));
    const dir = workspacePaths(d.config.dataDir, bot.id, m.threadId, bot.groupId).threadDir;
    return { app, bot, file: join(dir, APP_DIR, `${app.id}.html`) };
  };
  // The view's page, to run in the app's sandboxed frame under the policy its server asked for.
  app.get('/api/apps/:id/frame', async (req, reply) => {
    const { app: view, file } = await appView(IdParams.parse(req.params).id);
    const html = await readFile(file, 'utf8').catch(() => {
      throw new HttpError(404, 'error.notFound');
    });
    const csp = frameCsp({ resources: view.resources, connect: view.connect, images: [] });
    return reply
      .header('content-security-policy', frameHeader(csp, { embedder: req.framedBy }))
      .header('x-content-type-options', 'nosniff')
      .header('referrer-policy', 'no-referrer')
      .header('cache-control', 'no-cache')
      .type('text/html; charset=utf-8')
      .send(frameDocument(html, csp));
  });
  // A tool call the view makes: to its own connection only, as the bot that showed it may.
  app.post('/api/apps/:id/call', async (req) => {
    const { app: view, bot } = await appView(IdParams.parse(req.params).id);
    const body = z
      .object({ name: z.string().min(1).max(200), arguments: z.record(z.string(), z.unknown()).default({}) })
      .parse(req.body);
    return s.connections.callFromApp({
      connectionId: view.connectionId,
      bot,
      userId: me(req).userId,
      name: body.name,
      args: body.arguments,
    });
  });
  // A page a bot made, served to run in the app's sandboxed frame: scripts run, with an opaque
  // origin and a policy that lets it load only the usual libraries and fetch nothing.
  /**
   * A bot's page as a document of its own: scripts run sandboxed, with an opaque origin and a
   * policy that lets it load only the usual libraries and fetch nothing. `print` opens the print
   * dialog once it has drawn, so the person can save it as a PDF.
   */
  const sendPage = async (
    reply: FastifyReply,
    botId: string,
    path: string,
    o: {
      framed?: boolean;
      height?: number;
      print?: boolean;
      title?: string;
      shared?: boolean;
      who?: Principal;
      /** The theme the app shows, for the page to match. */
      theme?: 'light' | 'dark';
      /** A page besides the server's own that may frame it (`req.framedBy`). */
      embedder?: string | null;
    },
  ) => {
    const { full } = await libraryFile(botId, path, o.who);
    return sendPageFile(reply, full, o);
  };
  /** A page file served to run in the app's sandboxed frame (see `sendPage`). */
  const sendPageFile = async (
    reply: FastifyReply,
    full: string,
    o: {
      framed?: boolean;
      height?: number;
      print?: boolean;
      title?: string;
      shared?: boolean;
      theme?: 'light' | 'dark';
      embedder?: string | null;
    },
  ) => {
    if (!isPageFile(full) || statSync(full).size > 2 * 1024 * 1024)
      throw new HttpError(404, 'error.notFound');
    // The kit's libraries come from this server; nothing else the page asks of it is answered.
    const csp = frameCsp({ resources: PAGE_LIBRARIES, images: ['https:'], self: true });
    // Its own scripts, styles, pictures and data go inside it: the frame loads nothing from here.
    // A page opened by its share link carries only the data files it names: anyone with the link
    // gets the page, not every file that happens to sit in its folder.
    const page = isJsxPage(full)
      ? await (async () => {
          const locale = await s.settings.locale();
          return { html: await jsxPage(await readFile(full, 'utf8'), translator(locale), locale) };
        })()
      : await bundlePage(full, { data: o.shared ? 'named' : 'all' });
    // The theme and `window.leafbot` go first, before the page's own markup.
    const html = pageHead(o.theme ?? null) + page.html.replace(/^\s*<!doctype[^>]*>/i, '');
    return reply
      .header('content-security-policy', frameHeader(csp, { print: o.print, embedder: o.embedder }))
      .header('x-content-type-options', 'nosniff')
      .header('referrer-policy', 'no-referrer')
      .header('cache-control', 'no-cache')
      .type('text/html; charset=utf-8')
      .send(
        frameDocument(html, csp, {
          reportSize: o.framed,
          fallbackHeight: o.height,
          print: o.print,
          title: o.title,
        }),
      );
  };
  // A page a bot made, served to run in the app's sandboxed frame, or opened on its own to print.
  app.get('/api/bots/:id/library/page', async (req, reply) => {
    const { path, h, print, theme } = z
      .object({
        path: z.string().min(1),
        h: z.coerce.number().int().min(200).max(1200).optional(),
        print: z.enum(['1']).optional(),
        theme: PageTheme,
      })
      .parse(req.query);
    return sendPage(reply, IdParams.parse(req.params).id, path, {
      framed: !print,
      height: h,
      print: !!print,
      title: print ? basename(path) : undefined,
      who: me(req),
      theme,
      embedder: req.framedBy,
    });
  });

  // Mail for the bots. A relay posts each message here with the secret; the person sets the domain
  // in the settings and gives bots their addresses.
  app.addContentTypeParser('message/rfc822', (_req, payload, done) => done(null, payload));
  const relayToken = (req: FastifyRequest) => {
    const auth = req.headers.authorization;
    return typeof auth === 'string' ? /^Bearer\s+(.+)$/i.exec(auth)?.[1]?.trim() : undefined;
  };
  const relayHooks: RouteShorthandOptions = {
    // The secret comes in a header, so it is checked before the message (up to 25 MB) is read: a
    // caller without it cannot make the server hold the message for nothing.
    async onRequest(req) {
      if (!(await s.email.accepts(relayToken(req)))) throw new HttpError(401, 'error.emailSecret');
    },
  };
  app.post(EMAIL_INBOUND_PATH, relayHooks, async (req, reply) => {
    const { to } = z.object({ to: z.string().min(3).max(400) }).parse(req.query);
    if (!(req.body instanceof Readable)) throw new HttpError(415, 'error.uploadType');
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req.body) {
      size += (chunk as Buffer).length;
      if (size > MAX_EMAIL_BYTES) {
        throw new HttpError(413, 'error.fileTooLarge', { max: Math.round(MAX_EMAIL_BYTES / 1024 / 1024) });
      }
      chunks.push(chunk as Buffer);
    }
    // Every message accepted gets 200, kept or not, so the relay neither retries nor bounces it.
    const status = await s.email.receive(relayToken(req), to, Buffer.concat(chunks));
    return reply.code(200).send({ ok: true, status });
  });
  // The server's own check of its data, and the repairs that lose nothing.
  app.get('/api/doctor', () => s.doctor.check());
  // What a person may attach to a bug report: aggregates only, and nothing that names anyone.
  app.get('/api/diagnostics', async () =>
    gatherDiagnostics(s, {
      info: d.info(),
      account: await d.accountHost.state(),
      agents: await acpAgentStates(),
      version: d.info().version,
    }),
  );
  app.post('/api/doctor/repair', async (req) => s.doctor.repair(DoctorRepair.parse(req.body).checks));
  app.get('/api/email', () => s.email.settings());
  app.post('/api/email/secret', () => s.email.renewSecret());
  app.post('/api/bots/:id/email', async (req) => {
    if (!(await s.email.domain())) throw new HttpError(409, 'error.emailNoDomain');
    return s.email.claim(IdParams.parse(req.params).id, EmailClaim.parse(req.body).name);
  });
  // Lets the bot type sign-in codes from its mail into the site that sent them, or stops it.
  app.put('/api/bots/:id/email/codes', async (req) =>
    s.email.setCodes(IdParams.parse(req.params).id, EmailCodes.parse(req.body).on),
  );
  app.delete('/api/bots/:id/email', async (req) => {
    await s.email.release(IdParams.parse(req.params).id);
    return s.email.settings();
  });
  app.get('/api/bots/:id/emails', async (req) => s.email.inbox(IdParams.parse(req.params).id, { limit: 50 }));

  // Pages saved as apps. Each is its person's own copy of the page, with its own data: it opens
  // from that copy, and stays when the bot that made it is deleted.
  const AppIdParams = z.object({ id: z.string().regex(/^[\w-]{1,64}$/) });
  const ownApp = async (req: FastifyRequest) => {
    const found = await s.pageApps.get(me(req).userId, AppIdParams.parse(req.params).id);
    if (!found) throw new HttpError(404, 'error.notFound');
    return found;
  };
  /**
   * The page an app opens: its own copy, or, for one saved before apps had a copy and not given
   * one yet, the page in its bot's folder as long as the person may still see it.
   */
  const appPage = async (req: FastifyRequest, found: PageApp): Promise<{ full: string; own: boolean }> => {
    const own = await s.pageApps.page(me(req).userId, found.id);
    if (own) return { full: own, own: true };
    if (!found.botId) throw new HttpError(404, 'error.fileMissing');
    const { full } = await libraryFile(found.botId, found.path, me(req));
    if (!isPageFile(full)) throw new HttpError(404, 'error.notFound');
    return { full, own: false };
  };
  app.get('/api/page-apps', async (req) => {
    const { archived } = z.object({ archived: z.enum(['0', '1']).optional() }).parse(req.query);
    return s.pageApps.list(me(req).userId, { archived: archived === '1' });
  });
  // The app, and whether its page still opens.
  app.get('/api/page-apps/:id', async (req) => {
    const found = await ownApp(req);
    const available = await appPage(req, found).then(
      () => true,
      () => false,
    );
    return { ...found, available };
  });
  app.get('/api/bots/:id/library/app', async (req) => {
    const { path } = z.object({ path: z.string().min(1) }).parse(req.query);
    return { app: await s.pageApps.find(me(req).userId, IdParams.parse(req.params).id, path) };
  });
  app.post('/api/bots/:id/library/app', async (req) => {
    const botId = IdParams.parse(req.params).id;
    const body = PageAppCreate.parse(req.body);
    // Saved before, and put in the archive since (an app removed and then undone): back it comes.
    const before = await s.pageApps.find(me(req).userId, botId, body.path);
    if (before) return before.archivedAt ? s.pageApps.restore(me(req).userId, before.id) : before;
    // Only a page the person may open now, and only an HTML page, becomes an app.
    const { full } = await libraryFile(botId, body.path, me(req));
    if (!isPageFile(full)) throw new HttpError(400, 'error.appNotPage');
    if (body.threadId && !(await s.access.visibleThreads(me(req), [body.threadId])).has(body.threadId)) {
      throw new HttpError(404, 'error.notFound');
    }
    // The icon the bot gave the page when it showed it; one that does not pass is left out.
    const drawn = body.icon ? appIcon(body.icon) : null;
    const icon = drawn && 'icon' in drawn ? drawn.icon : null;
    return s.pageApps.save(me(req).userId, { botId, ...body, icon }, full);
  });
  app.patch('/api/page-apps/:id', async (req) => {
    const { name } = PageAppRename.parse(req.body);
    const renamed = await s.pageApps.rename(me(req).userId, AppIdParams.parse(req.params).id, name);
    if (!renamed) throw new HttpError(404, 'error.notFound');
    return renamed;
  });
  app.post('/api/page-apps/:id/archive', async (req) => {
    const done = await s.pageApps.archive(me(req).userId, AppIdParams.parse(req.params).id);
    if (!done) throw new HttpError(404, 'error.notFound');
    return done;
  });
  app.post('/api/page-apps/:id/restore', async (req) => {
    const done = await s.pageApps.restore(me(req).userId, AppIdParams.parse(req.params).id);
    if (!done) throw new HttpError(404, 'error.notFound');
    return done;
  });
  // Deleted for good only when asked for in so many words. Apps that remove one without asking
  // (and offer to undo it) put it in the archive, where it can still be brought back.
  app.delete('/api/page-apps/:id', async (req) => {
    const id = AppIdParams.parse(req.params).id;
    const { forever } = z.object({ forever: z.enum(['1']).optional() }).parse(req.query);
    if (forever) await s.pageApps.remove(me(req).userId, id);
    else await s.pageApps.archive(me(req).userId, id);
    return { ok: true };
  });
  // What a bot's page asks through `window.leafbot` (its own data, the bot's tables, connected
  // apps, a message to its bot), as the person viewing it: only for a page they may open, of a bot
  // they may talk with.
  const callPage = pageCalls(s, (line) => app.log.info(line));
  const pageCall = async (
    req: FastifyRequest,
    botId: string,
    path: string,
    body: Omit<PageCall, 'path'>,
    name?: string,
  ) => {
    const { full } = await libraryFile(botId, path, me(req));
    if (!isPageFile(full)) throw new HttpError(404, 'error.notFound');
    const level = await s.access.level(me(req), botId);
    if (!atLeast(level, 'chat')) throw new HttpError(404, 'error.notFound');
    return {
      result: (await callPage({ userId: me(req).userId, level }, { botId, path, full, name }, body)) ?? null,
    };
  };
  app.post('/api/bots/:id/library/page-call', async (req) => {
    const { path, ...body } = PageCall.parse(req.body);
    return pageCall(req, IdParams.parse(req.params).id, path, body);
  });
  // A saved app keeps its own data; its bot's tables, connected apps and messages go through as
  // long as the bot is there and the person may still talk with it.
  app.post('/api/page-apps/:id/call', async (req) => {
    const found = await ownApp(req);
    const { full, own } = await appPage(req, found);
    // A saved app writes to the conversation it was saved from, whatever its page says.
    const body = { ...PageCall.omit({ path: true }).parse(req.body), threadId: found.threadId ?? undefined };
    const level = found.botId ? await s.access.level(me(req), found.botId) : 'none';
    const page = {
      botId: found.botId,
      path: found.path,
      full,
      name: found.name,
      ...(own && { appId: found.id }),
    };
    return { result: (await callPage({ userId: me(req).userId, level }, page, body)) ?? null };
  });
  // The app's page, filling its view: sandboxed like the page in the conversation.
  app.get('/api/page-apps/:id/page', async (req, reply) => {
    const found = await ownApp(req);
    const { theme } = z.object({ theme: PageTheme }).parse(req.query);
    const { full } = await appPage(req, found);
    return sendPageFile(reply, full, {
      title: found.name,
      theme,
      embedder: req.framedBy,
    });
  });

  // Links that open a page for anyone who has them.
  app.get('/api/page-shares', async (req) =>
    s.pageShares.list(canAdminister(me(req).role) ? undefined : await s.access.botIds(me(req), 'edit')),
  );
  app.get('/api/bots/:id/library/share', async (req) => {
    const { path } = z.object({ path: z.string().min(1) }).parse(req.query);
    return { share: await s.pageShares.find(IdParams.parse(req.params).id, path) };
  });
  app.post('/api/bots/:id/library/share', async (req) => {
    const botId = IdParams.parse(req.params).id;
    const body = PageShareCreate.parse(req.body);
    // Only a page in the bot's own folders, and only an HTML page, can be shared.
    const { full } = await libraryFile(botId, body.path);
    if (!isPageFile(full)) throw new HttpError(400, 'error.shareNotPage');
    return s.pageShares.share(botId, body.path, body.name);
  });
  app.delete('/api/page-shares/:token', async (req) => {
    const { token } = z.object({ token: z.string().min(1).max(100) }).parse(req.params);
    const botId = await s.pageShares.botOf(token);
    if (botId) await s.access.requireBot(me(req), botId, 'edit');
    await s.pageShares.unshare(token);
    return { ok: true };
  });
  // The libraries a bot's page loads (React, icons, charts, Tailwind): outside /api, since a page
  // opened by its share link loads them too, and the same for everyone. An address names its
  // version, so a browser keeps a file for good.
  app.get(`${PAGE_KIT_PATH}/:version/:file`, async (req, reply) => {
    const { version, file } = z
      .object({ version: z.string().max(40), file: z.string().max(40) })
      .parse(req.params);
    const kit = await pageKit();
    const text = kit.files.get(file);
    if (!text || version !== kit.version) throw new HttpError(404, 'error.notFound');
    return (
      reply
        .header('cache-control', 'public, max-age=31536000, immutable')
        .header('x-content-type-options', 'nosniff')
        // The page that loads it is sandboxed, so it asks from an origin of its own.
        .header('cross-origin-resource-policy', 'cross-origin')
        .type('text/javascript; charset=utf-8')
        .send(text)
    );
  });
  // The shared page itself: outside /api, so it opens without signing in. It runs sandboxed like
  // in the app, so it cannot reach this server with the visitor's sign-in either.
  app.get(`${SHARE_PATH}/:token`, async (req, reply) => {
    const { token } = z.object({ token: z.string().max(100) }).parse(req.params);
    const { print } = z.object({ print: z.enum(['1']).optional() }).parse(req.query);
    reply.header('x-robots-tag', 'noindex, nofollow');
    const share = await s.pageShares.resolve(token);
    try {
      if (share)
        return await sendPage(reply, share.botId, share.path, {
          print: !!print,
          title: share.name,
          shared: true,
        });
    } catch (err) {
      if (!(err instanceof HttpError)) throw err;
      // The page was moved or deleted since it was shared: the link says it is gone, like an old link.
    }
    const t = translator(pickLocale(req.headers['accept-language'], await s.settings.locale()));
    return reply
      .code(404)
      .header('content-security-policy', PLAIN_PAGE_POLICY)
      .type('text/html; charset=utf-8')
      .send(callbackPage(t('share.gone.title'), t('share.gone.title'), t('share.gone.body')));
  });
  app.get('/api/bots/:id/library/file', async (req, reply) => {
    const { path, inline, thumb } = z
      .object({ path: z.string().min(1), inline: z.enum(['1']).optional(), thumb: z.enum(['1']).optional() })
      .parse(req.query);
    const { full, st } = await libraryFile(IdParams.parse(req.params).id, path, me(req));
    // Only images, PDFs, sound and video are shown on the page; anything else (HTML included)
    // downloads, since the page could otherwise run it as its own.
    const type = inline ? INLINE_TYPES[extname(full).toLowerCase()] : undefined;
    // An SVG opened on its own would be a page of this site: it gets no scripts and no requests.
    if (type === 'image/svg+xml') {
      reply.header(
        'content-security-policy',
        "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'",
      );
    }
    const name = encodeURIComponent(basename(full));
    reply.header('content-disposition', `${type ? 'inline' : 'attachment'}; filename*=UTF-8''${name}`);
    reply.header('x-content-type-options', 'nosniff');
    // A bot may rewrite the file at any time; the preview asks again rather than trusting a copy.
    reply.header('cache-control', 'no-cache');
    // A conversation shows pictures small; the full file is fetched only when one is opened.
    if (thumb && type?.startsWith('image/') && type !== 'image/svg+xml' && st.size <= THUMB_SOURCE_MAX) {
      // The copy is made again only when the file changed; asked again, the browser keeps its own.
      const tag = `"t${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`;
      reply.header('etag', tag);
      if (req.headers['if-none-match'] === tag) return reply.code(304).send();
      const small = await keptThumbnail(`${full}\0${tag}`, () => readFile(full));
      if (small) return reply.type('image/webp').send(small);
      reply.removeHeader('etag');
    }
    reply.header('accept-ranges', 'bytes');
    // Names this version of the file, so a download that broke off asks for the rest of the same
    // file (`If-Range`) and never stitches two versions together.
    const version = `"f${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`;
    reply.header('etag', version);
    // The copy the browser has is this version: nothing is sent again (before Range, as HTTP orders them).
    if (req.headers['if-none-match'] === version) return reply.code(304).send();
    reply.type(type ?? 'application/octet-stream');
    // A player asks for parts of the file to seek in it, a download for what is left of it.
    const ifRange = req.headers['if-range'];
    const range = ifRange && ifRange !== version ? null : byteRange(req.headers.range, st.size);
    if (range) {
      reply.code(206);
      reply.header('content-range', `bytes ${range.start}-${range.end}/${st.size}`);
      reply.header('content-length', range.end - range.start + 1);
      return reply.send(createReadStream(full, range));
    }
    // The size lets a download that broke off ask for the rest, and show how far it got.
    reply.header('content-length', st.size);
    return reply.send(createReadStream(full));
  });
}

/** A request body read as UTF-8 text, refused past `max` bytes. */
async function readText(body: Readable, max: number): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of body) {
    size += (chunk as Buffer).length;
    if (size > max) throw new HttpError(413, 'error.fileTooLarge', { max: Math.round(max / 1024 / 1024) });
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** The import document in a file or a pasted reply, or the reason there is none. */
export function importDocument(text: string): Record<string, unknown> {
  try {
    return botImportFromText(text);
  } catch (err) {
    if (!(err instanceof BotImportTextProblem)) throw err;
    throw new HttpError(err.code === 'tooLarge' ? 413 : 400, `error.importText.${err.code}`, {
      keys: err.keys.join(', '),
    });
  }
}

const escapeHtml = (v: string) =>
  v.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** The small page the person's browser lands on after signing in to a service. */
function callbackPage(
  title: string,
  heading: string,
  body: string,
  form?: { action: string; button: string },
): string {
  const button = form
    ? `<form method="post" action="${escapeHtml(form.action)}"><button type="submit" style="font:inherit;padding:.5rem 1rem;border-radius:.5rem;border:1px solid currentColor;background:none;color:inherit;cursor:pointer">${escapeHtml(form.button)}</button></form>`
    : '';
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><style>body{font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;background:#fff;color:#111}@media(prefers-color-scheme:dark){body{background:#111;color:#eee}}main{max-width:28rem;padding:2rem;text-align:center}h1{font-size:1.25rem;font-weight:600}p{opacity:.75;line-height:1.5}</style></head><body><main><h1>${escapeHtml(heading)}</h1><p>${escapeHtml(body)}</p>${button}</main></body></html>`;
}

/**
 * The export instructions the other app follows, served with the app; read once, when first
 * asked. Where the built app is not present (a server run from source), the copy in its source.
 */
function exportInstructions(appDir: string | null): () => string {
  let text: string | null = null;
  return () => {
    if (text === null) {
      const built = appDir && join(appDir, 'import', 'grok-bot-export.md');
      const source = resolve(import.meta.dirname, '../../app/public/import/grok-bot-export.md');
      text = readFileSync(built && existsSync(built) ? built : source, 'utf8');
    }
    return text;
  };
}
