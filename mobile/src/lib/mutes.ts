import { summaryMutes, summaryQuiet, type BotSummary } from '@leafbot/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo } from 'react';
import { isMuted, MUTED_KEY, withMute, withoutMute, type Mutes } from '@/components/sidebar/mutes';
import { apiFor } from './api';
import { useStored } from './stored';

/**
 * The bots the person has muted: on all their devices when the server keeps them, and then a
 * closed phone gets no notice of theirs either; on this phone alone with an older server, as before.
 */
export interface MuteState {
  mutes: Mutes;
  /** Bots whose replies alone are muted: their cards and failures still notify. */
  quiet: Mutes;
  /** Whether the server keeps a mute that leaves the cards on; an older one would mute them all. */
  quietKept: boolean;
  /** Whether the server keeps the mutes; this phone then tells it none of its own. */
  synced: boolean;
  /** Whether the list is known yet: this phone's own is read from storage first. */
  loaded: boolean;
  /** With `keepCards` only the bot's replies, on servers that keep such a mute. */
  mute(botId: string, until: number | null, keepCards?: boolean): void;
  unmute(botId: string): void;
}

const iso = (until: number | null) => (until === null ? null : new Date(until).toISOString());

export function useMutes(origin: string | null): MuteState {
  const qc = useQueryClient();
  const key = useMemo(() => ['summaries', origin ?? ''], [origin]);
  // Only what the bot list fetched: this reads the same entry and asks for nothing itself.
  const { data: summaries } = useQuery({
    queryKey: key,
    queryFn: () => apiFor().summaries(),
    enabled: false,
  });
  const [local, setLocal, localLoaded] = useStored<Mutes>(MUTED_KEY, {});
  const server = summaries ? summaryMutes(summaries) : null;
  const quiet = summaries ? summaryQuiet(summaries) : null;
  const synced = server !== null;

  // Mutes this phone kept before the server did are handed to it once, for the bots it lists, and
  // are then the server's to keep: a bot turned on elsewhere is not muted again from here.
  useEffect(() => {
    if (!synced || !summaries || !localLoaded) return;
    const listed = new Set(summaries.map((s) => s.botId));
    const handed = Object.keys(local).filter((id) => listed.has(id));
    if (!handed.length) return;
    const api = apiFor();
    const onServer = new Set(summaries.filter((s) => s.mute).map((s) => s.botId));
    for (const id of handed) {
      if (isMuted(local, id) && !onServer.has(id)) {
        api.muteBot(id, iso(local[id] ?? null)).catch((err: unknown) => console.warn('mute', err));
      }
    }
    setLocal(Object.fromEntries(Object.entries(local).filter(([id]) => !listed.has(id))));
    void qc.invalidateQueries({ queryKey: key });
  }, [synced, summaries, local, localLoaded, setLocal, qc, key]);

  /** Shows the change in the bot list at once, tells the server, then reads the list again. */
  const send = (botId: string, until: number | null | undefined, keepCards = false) => {
    const set = until === undefined ? null : { until: iso(until) };
    qc.setQueryData<BotSummary[]>(key, (list) =>
      list?.map((s) =>
        s.botId === botId
          ? {
              ...s,
              mute: keepCards ? null : set,
              ...(s.quiet !== undefined && { quiet: keepCards ? set : null }),
            }
          : s,
      ),
    );
    const api = apiFor();
    (until === undefined ? api.unmuteBot(botId) : api.muteBot(botId, iso(until), keepCards))
      .catch((err: unknown) => console.warn('mute', err))
      .finally(() => void qc.invalidateQueries({ queryKey: key }));
  };

  return {
    mutes: server ?? local,
    quiet: quiet ?? {},
    quietKept: synced && quiet !== null,
    synced,
    loaded: synced || localLoaded,
    mute: (botId, until, keepCards = false) => {
      if (keepCards) return synced && quiet !== null ? send(botId, until, true) : undefined;
      return synced ? send(botId, until) : setLocal(withMute(local, botId, until));
    },
    unmute: (botId) => (synced ? send(botId, undefined) : setLocal(withoutMute(local, botId))),
  };
}
