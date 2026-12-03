import type { Bot } from '@leafbot/shared';
import { and, eq } from 'drizzle-orm';
import type { Ctx } from '../context';
import { schema } from '../db';
import type { Engine } from '../engine/types';
import { TurnManager } from '../runtime/turns';
import { ToolFactory } from '../tools';
import { AccessService } from './access';
import { ActionService } from './actions';
import { TurnChangeService } from './turn-changes';
import { ApprovalService } from './approvals';
import { InstructionDocService } from './instruction-docs';
import { BotImportService } from './bot-import';
import { BotService } from './bots';
import { AiAccountService } from './ai-accounts';
import { RemoteServerService } from './remote-servers';
import { ClaudeAuthService } from './claude-auth';
import { ConnectionService } from './connections';
import { DiscordChannel } from '../channels/discord';
import { TeamsChannel } from '../channels/teams';
import { SlackChannel } from '../channels/slack';
import { TelegramChannels } from '../channels/telegram';
import { WhatsAppChannel } from '../channels/whatsapp';
import { Inbox } from './inbox';
import { PageAppService } from './page-apps';
import { PageShareService } from './page-shares';
import { ApiCredentialService } from './api-credentials';
import { BrowserProfileService } from './browser-profiles';
import { CanaryService } from './canary';
import { EmailService } from './email';
import { AiEndpointService } from './ai-endpoints';
import { EmbeddingService } from './embeddings';
import { LibrarySearchService } from './library-search';
import { TranscribeService } from './transcribe';
import { SpeechService } from './speech';
import { SpeechPrefsService } from './speech-prefs';
import { PluginService } from './plugins';
import { ApiSourceService } from './api-sources';
import { TicketService } from './tickets';
import { TableService } from './tables';
import { DashboardService } from './dashboards';
import { ContentSealService } from './content-seal';
import { DoctorService } from './doctor';
import { ReviewerService } from './reviewer';
import { TeachDraftService } from './teach-draft';
import { TitleService } from './titles';
import { LinkPreviews } from './link-preview';
import { OfferService } from './offers';
import { NextMessageService } from './next-message';
import { CardService } from './cards';
import { MailDraftService } from './mail-drafts';
import { JobService } from './jobs';
import { MemoryService } from './memory';
import { MemoryFlagService } from './memory-flags';
import { MeetingLibraryService } from './meeting-library';
import { MeetingService } from './meetings';
import { MemoryReviewService } from './memory-review';
import { MemoryTidyService } from './memory-tidy';
import { EvaluationService } from './evaluations';
import { PromiseService } from './promises';
import { RoutineSuggestionService } from './routine-suggestions';
import { SkillSuggestionService } from './skill-suggestions';
import { FollowUpService } from './follow-ups';
import { MeetingBriefService } from './meeting-briefs';
import { RoutineCalendarService } from './routine-calendar';
import { CallService } from './calls';
import { PushService } from './push';
import { ReadService } from './reads';
import { MuteService } from './mutes';
import { RoutineService } from './routines';
import { RehearsalService } from './rehearsals';
import { RoutineHealthService } from './routine-health';
import { CheckInService } from './check-ins';
import { PersonJobService } from './person-jobs';
import { UnusedService } from './unused';
import { AuditService } from './audit';
import { RetentionService } from './retention';
import { readCodexWindows } from './chatgptPlan';
import { SubscriptionService } from './subscriptions';
import { CodexAccountService } from './codex-accounts';
import { ProviderKeyService } from './keys';
import { AcpAgentService } from './acp-agents';
import { AgentToolService } from './agent-tools';
import { ModelCatalogService } from './model-catalog';
import { ImageService } from './images';
import { VideoService } from './videos';
import { TailscaleService } from './tailscale';
import { SkillService } from './skills';
import { StarterKitService } from './starter-kits';
import { ReactionNotifier } from './reactions';
import { RoomService } from './rooms';
import { SettingsService } from './settings';
import { ThreadService } from './threads';
import { UsageService } from './usage';
import { BotApi } from './bot-api';
import { VaultService } from './vault';
import { MailSuppressions } from './mail-suppressions';
import { PasswordManagerService } from './password-managers';
import { PaymentCardService } from './payment-cards';
import { ContactDetailsService } from './contact-details';

export class Services {
  readonly access: AccessService;
  readonly bots: BotService;
  readonly threads: ThreadService;
  readonly rooms: RoomService;
  readonly approvals: ApprovalService;
  readonly actions: ActionService;
  readonly changes: TurnChangeService;
  readonly instructionDocs: InstructionDocService;
  readonly vault: VaultService;
  readonly mailSuppressions: MailSuppressions;
  readonly passwordManagers: PasswordManagerService;
  readonly cards: PaymentCardService;
  readonly contacts: ContactDetailsService;
  readonly accounts: AiAccountService;
  /** Servers a person gave the desktop app over SSH, for the setup bot. */
  readonly remoteServers: RemoteServerService;
  readonly claudeAuth: ClaudeAuthService;
  readonly connections: ConnectionService;
  readonly memory: MemoryService;
  readonly memoryReview: MemoryReviewService;
  readonly memoryTidy: MemoryTidyService;
  readonly evaluations: EvaluationService;
  readonly memoryFlags: MemoryFlagService;
  readonly promises: PromiseService;
  readonly routineSuggestions: RoutineSuggestionService;
  readonly skillSuggestions: SkillSuggestionService;
  readonly followUps: FollowUpService;
  readonly meetingBriefs: MeetingBriefService;
  readonly routineCalendar: RoutineCalendarService;
  readonly calls: CallService;
  readonly meetings: MeetingService;
  readonly meetingLibrary: MeetingLibraryService;
  readonly push: PushService;
  /** How far each person has read each bot, the same on all their devices. */
  readonly reads: ReadService;
  /** Bots each person has muted, the same on all their devices. */
  readonly mutes: MuteService;
  /** Who changed routines, sharing, people and settings, and what was deleted. */
  readonly audit: AuditService;
  /** Deletes conversations idle past the admin's chosen number of days. */
  readonly retention: RetentionService;
  readonly settings: SettingsService;
  readonly botImport: BotImportService;
  readonly keys: ProviderKeyService;
  readonly modelCatalog: ModelCatalogService;
  readonly acpAgents: AcpAgentService;
  readonly agentTools: AgentToolService;
  readonly codexAccounts: CodexAccountService;
  readonly images: ImageService;
  readonly videos: VideoService;
  readonly tailscale: TailscaleService;
  readonly skills: SkillService;
  readonly jobs: JobService;
  readonly routines: RoutineService;
  readonly rehearsals: RehearsalService;
  readonly routineHealth: RoutineHealthService;
  readonly checkIns: CheckInService;
  readonly personJobs: PersonJobService;
  readonly unused: UnusedService;
  readonly subscriptions: SubscriptionService;
  readonly tools: ToolFactory;
  readonly turns: TurnManager;
  readonly reactions: ReactionNotifier;
  readonly usage: UsageService;
  readonly botApi: BotApi;
  readonly inbox: Inbox;
  readonly pageApps: PageAppService;
  readonly pageShares: PageShareService;
  readonly apiCredentials: ApiCredentialService;
  readonly browserProfiles: BrowserProfileService;
  readonly canary: CanaryService;
  readonly email: EmailService;
  readonly ai: AiEndpointService;
  readonly embeddings: EmbeddingService;
  readonly librarySearch: LibrarySearchService;
  readonly transcribe: TranscribeService;
  readonly speech: SpeechService;
  readonly speechPrefs: SpeechPrefsService;
  readonly plugins: PluginService;
  /** What a ready-made bot brings: its skills, routines (off) and the apps it is offered. */
  readonly starterKits: StarterKitService;
  readonly apiSources: ApiSourceService;
  readonly tickets: TicketService;
  readonly tables: TableService;
  readonly dashboards: DashboardService;
  readonly contentSeal: ContentSealService;
  readonly doctor: DoctorService;
  readonly titles: TitleService;
  readonly teachDraft: TeachDraftService;
  readonly reviewer: ReviewerService;
  readonly offers: OfferService;
  readonly nextMessage: NextMessageService;
  /** Interactive cards bots show in conversations; `cards` are the vault's payment cards. */
  readonly chatCards: CardService;
  /** Mail drafts bots saved, shown in conversations as the mail the person changes and sends. */
  readonly mailDrafts: MailDraftService;
  readonly linkPreviews = new LinkPreviews();
  readonly telegram: TelegramChannels;
  readonly whatsapp: WhatsAppChannel;
  readonly slack: SlackChannel;
  readonly discord: DiscordChannel;
  readonly teams: TeamsChannel;

  constructor(
    readonly ctx: Ctx,
    engineFor: (bot: Bot) => Engine,
    clock?: () => Date,
  ) {
    this.access = new AccessService(ctx);
    this.bots = new BotService(ctx, clock);
    // A card goes through a manager only for someone who can open that manager.
    this.threads = new ThreadService(ctx, async (botId, userId) =>
      (await this.access.botPeople(botId, 'chat')).includes(userId),
    );
    this.instructionDocs = new InstructionDocService(ctx, this.threads);
    this.rooms = new RoomService(ctx, this);
    this.vault = new VaultService(ctx);
    this.passwordManagers = new PasswordManagerService(ctx, this.vault);
    this.vault.useOthers(this.passwordManagers);
    this.cards = new PaymentCardService(ctx, this.vault);
    this.contacts = new ContactDetailsService(ctx, this.vault);
    this.accounts = new AiAccountService(ctx, this.vault);
    this.remoteServers = new RemoteServerService(ctx, this.vault);
    this.claudeAuth = new ClaudeAuthService(this.accounts);
    this.mailSuppressions = new MailSuppressions(ctx, this.vault);
    this.connections = new ConnectionService(ctx, this.vault, this.mailSuppressions);
    this.approvals = new ApprovalService(ctx, this.vault, this.threads);
    this.actions = new ActionService(ctx);
    this.changes = new TurnChangeService(ctx, this);
    this.memory = new MemoryService(ctx);
    this.push = new PushService(ctx, this.vault);
    this.reads = new ReadService(ctx);
    this.mutes = new MuteService(ctx);
    this.audit = new AuditService(ctx);
    this.settings = new SettingsService(ctx);
    this.botImport = new BotImportService(ctx, this.settings);
    this.subscriptions = new SubscriptionService(ctx, this.vault, undefined, this.accounts);
    this.modelCatalog = new ModelCatalogService(ctx, () => [
      ...this.keys.builtIn(),
      ...this.subscriptions.providers(),
    ]);
    this.agentTools = new AgentToolService(ctx, { translate: () => this.settings.translator() });
    this.codexAccounts = new CodexAccountService(ctx, this.accounts, {
      run: () => this.agentTools.codexRun(),
      version: '0.16.1',
    });
    this.acpAgents = new AcpAgentService(ctx, {
      // A turn running on an agent holds its program's files, so its bots' turns say when it is busy.
      busy: async (agentId) => {
        const bots = await ctx.db
          .select({ id: schema.bots.id })
          .from(schema.bots)
          .where(and(eq(schema.bots.engine, 'acp'), eq(schema.bots.model, agentId)));
        return bots.some((b) => this.turns.botWorking(b.id));
      },
    });
    this.keys = new ProviderKeyService(ctx, this.vault, fetch, this.subscriptions, this.modelCatalog);
    this.images = new ImageService(this.keys);
    this.videos = new VideoService(this.keys);
    this.tailscale = new TailscaleService(ctx.config.dataDir, ctx.config.port);
    this.skills = new SkillService(ctx);
    this.jobs = new JobService(ctx, this);
    this.routines = new RoutineService(ctx, this, engineFor, clock);
    this.tools = new ToolFactory(ctx, this, clock);
    this.turns = new TurnManager(ctx, this, engineFor);
    this.turns.onFinished((t, o) => this.jobs.onTurnFinished(t, o));
    // A newer coding agent waits for its turns to end before it is switched to.
    this.turns.onFinished(() => this.acpAgents.settleSwitches());
    this.turns.onFinished((t, o) => this.routines.onTurnFinished(t, o));
    this.rehearsals = new RehearsalService(ctx, this, clock);
    this.turns.onRehearsalFinished((t, o) => this.rehearsals.onTurnFinished(t, o));
    this.routineHealth = new RoutineHealthService(ctx, this, clock);
    this.unused = new UnusedService(ctx, this, clock);
    this.retention = new RetentionService(ctx, this, clock);
    this.turns.onFinished((t, o) => this.rooms.onTurnFinished(t, o));
    this.reactions = new ReactionNotifier(ctx, this);
    this.usage = new UsageService(ctx, this.settings, clock);
    this.usage.claudeAccounts = {
      defaultId: async () => (await this.accounts.defaultOf('claude'))?.id ?? null,
      forBot: async (botId) => (await this.claudeAuth.accountFor(botId))?.id ?? null,
      isApiKey: async (id) => (await this.claudeAuth.credential(undefined, id))?.kind === 'apiKey',
    };
    // The Codex tool's own login is read only where the server runs on the person's own computer,
    // as for the coding agents; after a turn of a Codex bot.
    if (ctx.config.onUserComputer) this.usage.chatgptRead = () => readCodexWindows();
    this.turns.onFinished(async (t) => {
      const bot = await this.bots.get(t.botId).catch(() => null);
      // The windows read are those of the Codex tool's own sign-in: only a Codex bot that runs on it
      // changes them, not one on a ChatGPT plan of its own (`codexAccounts`).
      if (
        bot &&
        bot.engine === 'acp' &&
        bot.model === 'codex' &&
        (await this.codexAccounts.homeFor(bot.id)) === this.codexAccounts.serverHome()
      )
        await this.usage.refreshChatgpt();
    });
    this.botApi = new BotApi(ctx, this);
    this.inbox = new Inbox(ctx, this);
    this.pageApps = new PageAppService(ctx);
    this.pageShares = new PageShareService(ctx);
    this.apiCredentials = new ApiCredentialService(ctx, this.vault);
    this.browserProfiles = new BrowserProfileService(ctx);
    this.canary = new CanaryService(ctx, this);
    this.email = new EmailService(ctx, this);
    this.ai = new AiEndpointService(ctx, this.vault, this.keys);
    this.embeddings = new EmbeddingService(ctx, this.ai);
    this.memory.useEmbeddings(this.embeddings);
    this.librarySearch = new LibrarySearchService(ctx, this.ai, this.embeddings);
    this.transcribe = new TranscribeService(this.keys, this.ai);
    this.speech = new SpeechService(this.ai);
    this.speechPrefs = new SpeechPrefsService(ctx);
    this.plugins = new PluginService(this);
    this.starterKits = new StarterKitService(this);
    this.apiSources = new ApiSourceService(ctx, this.apiCredentials);
    this.tickets = new TicketService(ctx, this);
    this.tables = new TableService(ctx);
    this.contentSeal = new ContentSealService(ctx);
    this.doctor = new DoctorService(ctx, this);
    this.turns.onFinished((t, o) => this.tickets.onTurnFinished(t, o));
    this.memoryReview = new MemoryReviewService(ctx, this, engineFor);
    this.turns.onFinished((t, o) => this.memoryReview.onTurnFinished(t, o));
    this.memoryTidy = new MemoryTidyService(ctx, this, engineFor, clock);
    this.evaluations = new EvaluationService(ctx, this, engineFor, clock);
    this.memoryFlags = new MemoryFlagService(ctx, this, clock);
    this.titles = new TitleService(ctx, this, engineFor);
    this.teachDraft = new TeachDraftService(ctx, this, engineFor);
    this.reviewer = new ReviewerService(ctx, this, engineFor);
    this.turns.onFinished((t, o) => this.titles.onTurnFinished(t, o));
    this.offers = new OfferService(ctx, this);
    this.chatCards = new CardService(ctx, this, clock);
    this.mailDrafts = new MailDraftService(ctx, this);
    this.dashboards = new DashboardService(ctx, this, clock);
    this.nextMessage = new NextMessageService(ctx, this, engineFor);
    this.turns.onFinished((t, o) => this.nextMessage.onTurnFinished(t, o));
    this.threads.onContextReset((id) => this.memoryReview.onContextReset(id));
    this.promises = new PromiseService(ctx, this, engineFor, clock);
    this.turns.onFinished((t, o) => this.promises.onTurnFinished(t, o));
    this.routineSuggestions = new RoutineSuggestionService(ctx, this, engineFor, clock);
    this.skillSuggestions = new SkillSuggestionService(ctx, this, engineFor, clock);
    this.followUps = new FollowUpService(ctx, this, engineFor, clock);
    this.meetingBriefs = new MeetingBriefService(ctx, this, clock);
    this.routineCalendar = new RoutineCalendarService(ctx, this, clock);
    this.checkIns = new CheckInService(ctx, this, clock);
    this.personJobs = new PersonJobService(ctx, this, clock);
    this.turns.onFinished((t, o) => this.checkIns.onTurnFinished(t, o));
    this.calls = new CallService(ctx, this, clock);
    this.turns.onFinished((t, o) => this.followUps.onTurnFinished(t, o));
    this.meetings = new MeetingService(ctx, this, engineFor, clock);
    this.turns.onFinished((t) => this.meetings.onTurnFinished(t));
    this.meetingLibrary = new MeetingLibraryService(ctx, this, engineFor);
    this.telegram = new TelegramChannels(ctx, this, this.vault);
    this.whatsapp = new WhatsAppChannel(ctx, this, this.vault);
    this.turns.onFinished((t, o) => this.whatsapp.onTurnFinished(t, o));
    this.slack = new SlackChannel(ctx, this, this.vault);
    this.discord = new DiscordChannel(ctx, this, this.vault);
    this.teams = new TeamsChannel(ctx, this, this.vault);
  }
}
