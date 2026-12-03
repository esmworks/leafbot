import { addressKey, sharesApp, type CatalogEntry, type Connection } from '@leafbot/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';
import { toastError } from '@/components/overlay';
import { nav } from '@/lib/nav';
import { useConnections } from '@/lib/queries';
import { useApi, useServer } from '@/lib/server';
import { openSignIn } from './shared';

/**
 * Connects a catalog service: one already added opens its connection; one that needs a token, or an
 * app registered with the service, opens the form first; any other is added and its sign-in opened.
 */
export function useConnectEntry() {
  const api = useApi();
  const qc = useQueryClient();
  const { origin } = useServer();
  const { data: connections = [] } = useConnections();

  // A catalog service already added opens its connection instead of adding it again.
  const byAddress = useMemo(() => {
    const m = new Map<string, Connection[]>();
    for (const x of connections) m.set(addressKey(x.url), [...(m.get(addressKey(x.url)) ?? []), x]);
    return m;
  }, [connections]);
  const accountsOf = (e: CatalogEntry) => byAddress.get(addressKey(e.url)) ?? [];

  // A connection of the same provider whose registered app this service can sign in with.
  const lenderOf = (e: CatalogEntry) =>
    e.auth === 'oauth' && e.client?.family
      ? connections.find(
          (x) => x.auth === 'oauth' && !!x.clientId && sharesApp(x, { url: e.url, catalogId: e.id }),
        )
      : undefined;

  const connect = useMutation({
    mutationFn: async ({ entry, lender }: { entry: CatalogEntry; lender?: Connection }) => {
      const made = await api.addConnection({
        name: entry.name,
        url: entry.url,
        auth: entry.auth,
        catalogId: entry.id,
        ...(lender ? { sameAppAs: lender.id } : {}),
      });
      if (entry.auth !== 'oauth') return { id: made.id, url: undefined };
      const started = await api.signInConnection(made.id);
      return { id: made.id, url: started.url ?? undefined };
    },
    onSuccess: ({ id, url }) => {
      void qc.invalidateQueries({ queryKey: ['connections', origin] });
      nav.apps({ connectionId: id });
      if (url) void openSignIn(url, qc, origin);
    },
    onError: toastError,
  });

  const start = (entry: CatalogEntry) => {
    const existing = accountsOf(entry)[0];
    if (existing) return nav.apps({ connectionId: existing.id });
    // A token, or an app registered with the service, is asked for first, unless another service
    // of the same provider already has the app: then only the sign-in opens.
    const lender = lenderOf(entry);
    if (entry.auth === 'token' || (entry.client && !lender)) return nav.apps({ catalogId: entry.id });
    connect.mutate({ entry, lender });
  };

  const busy = (e: CatalogEntry) => connect.isPending && connect.variables?.entry.id === e.id;
  return { accountsOf, lenderOf, start, busy };
}
