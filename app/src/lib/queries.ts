import { keepEarlier, refreshLimit, type Message, type ModelInfo, type UsageRange } from '@leafbot/shared';
import { queryOptions, type QueryClient, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from './api';
import { useServerFeature } from './transport';

export const useBots = () => useQuery({ queryKey: ['bots'], queryFn: api.bots });
/** Who this device is signed in as. */
export const useSession = () => useQuery({ queryKey: ['session'], queryFn: api.session, staleTime: 60_000 });
/** Whether the one signed in looks after the server: its owner or an admin. */
export const useManagesServer = () => {
  const role = useSession().data?.user?.role;
  return role === 'owner' || role === 'admin';
};
export const usePeople = () => useQuery({ queryKey: ['people'], queryFn: api.people });
/** The person this device is signed in as, among the people the server lists; undefined until both are known. */
export function useMyPerson() {
  const id = useSession().data?.user?.id;
  const { data: people } = usePeople();
  return id ? people?.find((p) => p.id === id) : undefined;
}
export const useGroups = () => useQuery({ queryKey: ['groups'], queryFn: api.groups });
/** A server that does not offer rooms has none to list. */
export const useRooms = () => {
  const rooms = useServerFeature('rooms');
  return useQuery({ queryKey: ['rooms'], queryFn: api.rooms, enabled: rooms });
};
export const useMeetings = (roomId: string) =>
  useQuery({ queryKey: ['meetings', roomId], queryFn: () => api.meetings(roomId) });
export const useSummaries = () => useQuery({ queryKey: ['summaries'], queryFn: api.summaries });
export const useInfo = () => useQuery({ queryKey: ['info'], queryFn: api.info });
export const useSettings = () => useQuery({ queryKey: ['settings'], queryFn: api.settings });
/** Null on a server older than the in-app Claude sign-in. */
export const useClaudeAuth = () =>
  useQuery({
    queryKey: ['claude-auth'],
    queryFn: () =>
      api.claudeAuth().catch((e) => (e instanceof ApiError && e.status === 404 ? null : Promise.reject(e))),
  });
/** Every account of every AI the server signs in to; empty on a server older than accounts. */
export const useAccounts = () =>
  useQuery({
    queryKey: ['accounts'],
    queryFn: () =>
      api.accounts().catch((e) => (e instanceof ApiError && e.status === 404 ? [] : Promise.reject(e))),
  });
export const useClaudeModels = (enabled = true) =>
  useQuery({
    queryKey: ['claude-models'],
    queryFn: () =>
      api.claudeModels().catch((e) => (e instanceof ApiError && e.status === 404 ? [] : Promise.reject(e))),
    enabled,
    staleTime: 5 * 60_000,
  });
export const useProviders = () => useQuery({ queryKey: ['providers'], queryFn: api.providers });
/**
 * Models that make pictures through a saved key; under `providers` so a key saved or removed
 * refreshes it. Null on a server older than the choice.
 */
export const useImageModels = () =>
  useQuery({
    queryKey: ['providers', 'image-models'],
    queryFn: () =>
      api.imageModels().catch((e) => (e instanceof ApiError && e.status === 404 ? null : Promise.reject(e))),
  });
export const useProviderModels = (id: string | null) =>
  useQuery({
    queryKey: ['provider-models', id],
    queryFn: () => api.providerModels(id!),
    enabled: !!id,
    staleTime: Infinity,
  });
/**
 * A provider's models with names and thinking levels. A server older than that list gives names
 * alone; their thinking levels are then unknown (null).
 */
export const useProviderModelInfo = (id: string | null) =>
  useQuery({
    queryKey: ['provider-models', id, 'info'],
    queryFn: () =>
      api.providerModelInfo(id!).catch(async (e): Promise<ModelInfo[]> => {
        if (!(e instanceof ApiError && e.status === 404)) throw e;
        return (await api.providerModels(id!)).map((m) => ({
          id: m,
          name: m,
          efforts: null,
          images: false,
          contextWindow: null,
          released: null,
        }));
      }),
    enabled: !!id,
    staleTime: 5 * 60_000,
  });
export const useApprovals = () => useQuery({ queryKey: ['approvals'], queryFn: api.approvals });
export const useRules = () => useQuery({ queryKey: ['rules'], queryFn: api.rules });
export const useVault = () => useQuery({ queryKey: ['vault'], queryFn: api.vault });
export const useConnections = () => useQuery({ queryKey: ['connections'], queryFn: api.connections });
/** Who a mail connection sends as; it changes rarely, so it is read again only now and then. */
export const useMailSender = (connectionId: string | undefined) =>
  useQuery({
    queryKey: ['connection-sender', connectionId],
    queryFn: () => api.connectionSender(connectionId!),
    enabled: !!connectionId,
    staleTime: 10 * 60_000,
  });
/**
 * What a waiting mail card shows beyond its call: the mail a reply answers, recipients mail is not
 * to go to again, and whether the card may change the sender, signature and copies.
 */
export const useMailCard = (approvalId: string, enabled: boolean) =>
  useQuery({
    queryKey: ['approval-mail', approvalId],
    queryFn: () => api.approvalMail(approvalId),
    enabled,
    staleTime: 60_000,
    retry: false,
  });
/**
 * A mail draft a bot saved, as its card shows it: read from the account each time the card opens,
 * so a change made in the mail app itself shows too.
 */
export const useMailDraft = (messageId: string, enabled: boolean) =>
  useQuery({
    queryKey: ['mail-draft', messageId],
    queryFn: () => api.mailDraft(messageId),
    enabled,
    staleTime: 30_000,
    retry: false,
  });
export const useMemory = () => useQuery({ queryKey: ['memory'], queryFn: api.memory });
// Under `memory`, so a change to any note brings the list up to date.
export const useStaleMemory = () => useQuery({ queryKey: ['memory', 'stale'], queryFn: api.staleMemory });

/** The turns of a conversation the person may take back: those that changed something. */
export const useTurnChanges = (threadId: string) =>
  useQuery({
    queryKey: ['turn-changes', threadId],
    queryFn: () => api.turnChangesPending(threadId),
    // Rarely changes, and only while a turn runs or after one is taken back.
    staleTime: 30_000,
  });
/** The person's open promises: a bot's, and their own to others. */
/** Routines offered because the person keeps asking a bot for the same thing by hand. */
export const useRoutineSuggestions = (enabled = true) =>
  useQuery({ queryKey: ['routine-suggestions'], queryFn: api.routineSuggestions, enabled });
export const useSkillSuggestions = (enabled = true) =>
  useQuery({ queryKey: ['skill-suggestions'], queryFn: api.skillSuggestions, enabled });
export const useRoutines = () => useQuery({ queryKey: ['routines'], queryFn: api.routines });
export const useRoutineHealth = (enabled = true) =>
  useQuery({ queryKey: ['routine-health'], queryFn: api.routineHealth, enabled });
export const useSkills = () => useQuery({ queryKey: ['skills'], queryFn: api.skills });
export const useUsage = (days: UsageRange, botId?: string) =>
  useQuery({ queryKey: ['usage', days, botId], queryFn: () => api.usage(days, botId), staleTime: 30_000 });
/** How much room the bots' folders take; read from disk, so only while it is on screen. */
export const useStorage = () => useQuery({ queryKey: ['storage'], queryFn: api.storage, staleTime: 60_000 });
/** What sat unused: skills and bots not used for a while, connections no bot can use. */
export const useUnused = () => useQuery({ queryKey: ['unused'], queryFn: api.unused, staleTime: 60_000 });
/**
 * The Claude plan's usage windows, as the last Claude turn heard them. A turn that hears new ones
 * pushes a refresh; the slow poll keeps a page left open from showing a reset as still to come.
 */
export const usePlanUsage = (botId?: string) =>
  useQuery({
    queryKey: ['plan-usage', botId ?? null],
    // A server older than the meter has no such route: nothing to show, nothing to retry.
    queryFn: () =>
      api
        .planUsage(botId)
        .then((r) => r.plan)
        .catch((e) => (e instanceof ApiError && e.status === 404 ? null : Promise.reject(e))),
    staleTime: 60_000,
    refetchInterval: 10 * 60_000,
  });

export const useThreads = (botId: string | null) =>
  useQuery({ queryKey: ['threads', botId], queryFn: () => api.threads(botId!), enabled: !!botId });
/** A bot's main conversation, the one its chat opens to. */
export const mainThreadQuery = (botId: string) =>
  queryOptions({ queryKey: ['main-thread', botId], queryFn: () => api.mainThread(botId) });
export const useMainThread = (botId: string | null) =>
  useQuery({ ...mainThreadQuery(botId ?? ''), enabled: !!botId });
/** How a room's messages are read; read ahead of a click the same way. */
export const roomMessagesQuery = (threadId: string) =>
  queryOptions({ queryKey: ['messages', threadId], queryFn: () => api.messages(threadId) });
export const useMessages = (threadId: string | null) =>
  useQuery({ ...roomMessagesQuery(threadId ?? ''), enabled: !!threadId });

/**
 * A conversation's messages on screen: its latest page at first, with the older pages the person
 * scrolled to kept above. Reading it again reads all of them that the server sends in one page.
 */
export const useChatMessages = (threadId: string) => {
  const qc = useQueryClient();
  return useQuery(chatMessagesQuery(qc, threadId));
};

/** How a conversation's messages on screen are read; read ahead of a click the same way. */
export const chatMessagesQuery = (qc: QueryClient, threadId: string) =>
  queryOptions({
    queryKey: ['messages', threadId],
    queryFn: async () => {
      const key = ['messages', threadId];
      const limit = refreshLimit(qc.getQueryData<Message[]>(key)?.length ?? 0);
      const latest = await api.messages(threadId, undefined, limit);
      // Read after the answer: an older page may have come in while it was on its way.
      return keepEarlier(qc.getQueryData<Message[]>(key) ?? [], latest);
    },
  });
export const useJob = (jobId: string | null) =>
  useQuery({ queryKey: ['job', jobId], queryFn: () => api.job(jobId!), enabled: !!jobId });
export const useLibrary = (botId: string | null) =>
  useQuery({ queryKey: ['library', botId], queryFn: () => api.library(botId!), enabled: !!botId });
