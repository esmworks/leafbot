import { keepEarlier, refreshLimit, type Message, type UsageRange } from '@leafbot/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError } from './api';
import { useApi, useServer } from './server';

/**
 * Every server read the screens share, keyed `[name, origin, ...]` so live pushes (realtime.tsx)
 * refresh the same entries and two servers never mix.
 */
function useOrigin(): string {
  return useServer().origin ?? '';
}

export const useBots = () => {
  const api = useApi();
  return useQuery({ queryKey: ['bots', useOrigin()], queryFn: api.bots });
};
export const useGroups = () => {
  const api = useApi();
  return useQuery({ queryKey: ['groups', useOrigin()], queryFn: api.groups });
};
export const useRooms = () => {
  const api = useApi();
  return useQuery({ queryKey: ['rooms', useOrigin()], queryFn: api.rooms });
};
export const useSummaries = () => {
  const api = useApi();
  return useQuery({ queryKey: ['summaries', useOrigin()], queryFn: api.summaries });
};
export const useInfo = () => {
  const api = useApi();
  return useQuery({ queryKey: ['info', useOrigin()], queryFn: api.info });
};
export const useSettings = () => {
  const api = useApi();
  return useQuery({ queryKey: ['settings', useOrigin()], queryFn: api.settings });
};
export const useSession = () => {
  const api = useApi();
  return useQuery({ queryKey: ['session', useOrigin()], queryFn: api.session });
};
/** Whether the one signed in looks after the server: its owner or an admin. */
export const useManagesServer = () => {
  const role = useSession().data?.user?.role;
  return role === 'owner' || role === 'admin';
};
/** Null on a server older than the in-app Claude sign-in. */
export const useClaudeAuth = () => {
  const api = useApi();
  return useQuery({
    queryKey: ['claude-auth', useOrigin()],
    queryFn: () =>
      api.claudeAuth().catch((e) => (e instanceof ApiError && e.status === 404 ? null : Promise.reject(e))),
  });
};
export const useClaudeModels = (enabled = true) => {
  const api = useApi();
  return useQuery({
    queryKey: ['claude-models', useOrigin()],
    queryFn: () =>
      api.claudeModels().catch((e) => (e instanceof ApiError && e.status === 404 ? [] : Promise.reject(e))),
    enabled,
    staleTime: 5 * 60_000,
  });
};
export const useProviders = () => {
  const api = useApi();
  return useQuery({ queryKey: ['providers', useOrigin()], queryFn: api.providers });
};
export const useProviderModels = (id: string | null) => {
  const api = useApi();
  return useQuery({
    queryKey: ['provider-models', useOrigin(), id],
    queryFn: () => api.providerModels(id!),
    enabled: !!id,
    staleTime: Infinity,
  });
};
export const useApprovals = () => {
  const api = useApi();
  return useQuery({ queryKey: ['approvals', useOrigin()], queryFn: api.approvals });
};
export const useRules = () => {
  const api = useApi();
  return useQuery({ queryKey: ['rules', useOrigin()], queryFn: api.rules });
};
export const useVault = () => {
  const api = useApi();
  return useQuery({ queryKey: ['vault', useOrigin()], queryFn: api.vault });
};
/** A mail draft's card: the draft as the account has it now. Read only while the card is live. */
export const useMailDraft = (messageId: string, enabled: boolean) => {
  const api = useApi();
  return useQuery({
    queryKey: ['mail-draft', useOrigin(), messageId],
    queryFn: () => api.mailDraft(messageId),
    enabled,
    staleTime: 30_000,
    retry: false,
  });
};
/** Who a mail account sends as, for the signature switch on a draft's card. */
export const useMailSender = (connectionId: string | undefined) => {
  const api = useApi();
  return useQuery({
    queryKey: ['connection-sender', useOrigin(), connectionId],
    queryFn: () => api.connectionSender(connectionId!),
    enabled: !!connectionId,
    staleTime: 10 * 60_000,
  });
};
export const useConnections = () => {
  const api = useApi();
  return useQuery({ queryKey: ['connections', useOrigin()], queryFn: api.connections });
};
export const useMemory = () => {
  const api = useApi();
  return useQuery({ queryKey: ['memory', useOrigin()], queryFn: api.memory });
};
/** Under `memory`, so a change to any note brings the list up to date. */
export const useStaleMemory = () => {
  const api = useApi();
  return useQuery({ queryKey: ['memory', useOrigin(), 'stale'], queryFn: api.staleMemory });
};
/** Under `memory` too: memory changes waiting for the person's yes. */
export const useMemoryChanges = () => {
  const api = useApi();
  return useQuery({ queryKey: ['memory', useOrigin(), 'changes'], queryFn: api.memoryChanges });
};
/** Each routine's health over its last 30 days, for routines of bots the person may change. */
export const useRoutineHealth = () => {
  const api = useApi();
  return useQuery({ queryKey: ['routine-health', useOrigin()], queryFn: api.routineHealth });
};
export const useRoutines = () => {
  const api = useApi();
  return useQuery({ queryKey: ['routines', useOrigin()], queryFn: api.routines });
};
export const useSkills = () => {
  const api = useApi();
  return useQuery({ queryKey: ['skills', useOrigin()], queryFn: api.skills });
};
/** What the ready-made bots and the skill catalog are made of; it changes only with the server. */
export const useStarterCatalog = () => {
  const api = useApi();
  return useQuery({
    queryKey: ['starter-catalog', useOrigin()],
    queryFn: api.starterCatalog,
    staleTime: 5 * 60_000,
  });
};
export const useUsage = (days: UsageRange, botId?: string) => {
  const api = useApi();
  return useQuery({
    queryKey: ['usage', useOrigin(), days, botId],
    queryFn: () => api.usage(days, botId),
    staleTime: 30_000,
  });
};
/** How much room the bots' folders take; read from disk, so only while it is on screen. */
export const useStorage = () => {
  const api = useApi();
  return useQuery({ queryKey: ['storage', useOrigin()], queryFn: api.storage, staleTime: 60_000 });
};
export const useDashboards = () => {
  const api = useApi();
  return useQuery({ queryKey: ['dashboards', useOrigin()], queryFn: api.dashboards });
};
export const useDashboard = (id: string) => {
  const api = useApi();
  return useQuery({ queryKey: ['dashboard', useOrigin(), id], queryFn: () => api.dashboard(id) });
};
/** The pages the person saved as apps. */
export const usePageApps = () => {
  const api = useApi();
  return useQuery({ queryKey: ['page-apps', useOrigin()], queryFn: api.pageApps });
};
/** The apps the person put in the archive, to bring back or delete for good. */
export const useArchivedPageApps = () => {
  const api = useApi();
  return useQuery({ queryKey: ['page-apps', useOrigin(), 'archived'], queryFn: api.archivedPageApps });
};
/** One saved app, and whether its page still opens for the person. */
export const usePageApp = (id: string) => {
  const api = useApi();
  return useQuery({ queryKey: ['page-app', useOrigin(), id], queryFn: () => api.pageApp(id), retry: false });
};
/** The app the person made of a bot's page, if they saved it. */
export const usePageAppOf = (botId: string, path: string) => {
  const api = useApi();
  return useQuery({
    queryKey: ['page-app-of', useOrigin(), botId, path],
    queryFn: () => api.pageAppOf(botId, path),
    enabled: !!botId,
  });
};
export const useToday = () => {
  const api = useApi();
  return useQuery({ queryKey: ['today', useOrigin()], queryFn: api.today });
};
export const useThreads = (botId: string | null | undefined) => {
  const api = useApi();
  return useQuery({
    queryKey: ['threads', useOrigin(), botId],
    queryFn: () => api.threads(botId!),
    enabled: !!botId,
  });
};
export const useMainThread = (botId: string | null | undefined) => {
  const api = useApi();
  return useQuery({
    queryKey: ['main-thread', useOrigin(), botId],
    queryFn: () => api.mainThread(botId!),
    enabled: !!botId,
  });
};
export const useThread = (threadId: string | null | undefined) => {
  const api = useApi();
  return useQuery({
    queryKey: ['thread', useOrigin(), threadId],
    queryFn: () => api.thread(threadId!),
    enabled: !!threadId,
  });
};
export const useMessages = (threadId: string | null | undefined) => {
  const api = useApi();
  return useQuery({
    queryKey: ['messages', useOrigin(), threadId],
    queryFn: () => api.messages(threadId!),
    enabled: !!threadId,
  });
};
/**
 * A conversation's messages on screen: its latest page at first, with the older pages the person
 * scrolled to kept above. Reading it again reads all of them that the server sends in one page.
 */
export const useChatMessages = (threadId: string) => {
  const api = useApi();
  const qc = useQueryClient();
  const key = ['messages', useOrigin(), threadId];
  return useQuery({
    queryKey: key,
    queryFn: async () => {
      const limit = refreshLimit(qc.getQueryData<Message[]>(key)?.length ?? 0);
      const latest = await api.messages(threadId, undefined, limit);
      // Read after the answer: an older page may have come in while it was on its way.
      return keepEarlier(qc.getQueryData<Message[]>(key) ?? [], latest);
    },
  });
};
export const useJob = (jobId: string | null | undefined) => {
  const api = useApi();
  return useQuery({
    queryKey: ['job', useOrigin(), jobId],
    queryFn: () => api.job(jobId!),
    enabled: !!jobId,
  });
};
export const useLibrary = (botId: string | null | undefined) => {
  const api = useApi();
  return useQuery({
    queryKey: ['library', useOrigin(), botId],
    queryFn: () => api.library(botId!),
    enabled: !!botId,
  });
};
export const useSecondYes = () => {
  const api = useApi();
  return useQuery({ queryKey: ['second-yes', useOrigin()], queryFn: api.secondYes });
};
/** The turns of a conversation that changed something and can be taken back, by turn id. */
export const useTurnChanges = (threadId: string) => {
  const api = useApi();
  return useQuery({
    queryKey: ['turn-changes', useOrigin(), threadId],
    queryFn: () => api.turnChangesPending(threadId),
    // Rarely changes, and only while a turn runs or after one is taken back.
    staleTime: 30_000,
  });
};
export const useRoutineSuggestions = () => {
  const api = useApi();
  return useQuery({ queryKey: ['routine-suggestions', useOrigin()], queryFn: api.routineSuggestions });
};
export const useSkillSuggestions = () => {
  const api = useApi();
  return useQuery({ queryKey: ['skill-suggestions', useOrigin()], queryFn: api.skillSuggestions });
};
export const usePeople = () => {
  const api = useApi();
  return useQuery({ queryKey: ['people', useOrigin()], queryFn: api.people });
};
/** Ways to ask less on one bot, read from the person's answers on its cards. */
export const usePermissionSuggestions = (botId: string) => {
  const api = useApi();
  return useQuery({
    queryKey: ['suggestions', useOrigin(), botId],
    queryFn: () => api.suggestions(botId),
  });
};
export const useBotTables = (botId: string) => {
  const api = useApi();
  return useQuery({ queryKey: ['tables', useOrigin(), botId], queryFn: () => api.botTables(botId) });
};
export const useTableRows = (tableId: string) => {
  const api = useApi();
  return useQuery({ queryKey: ['table-rows', useOrigin(), tableId], queryFn: () => api.tableRows(tableId) });
};
