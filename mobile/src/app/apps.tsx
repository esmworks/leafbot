import { addressKey, catalogEntry } from '@leafbot/shared';
import { useLocalSearchParams } from 'expo-router';
import { Browse } from '@/components/apps/Browse';
import { Detail } from '@/components/apps/Detail';
import { ServicePage } from '@/components/apps/Service';
import { Setup } from '@/components/apps/Setup';
import { useConnections } from '@/lib/queries';

/**
 * The apps screen. No params: the catalog and the connections made. `connectionId`: that
 * connection. `serviceId`: a catalog service read about before it is connected, or its connection
 * once it is. `catalogId`: adding that catalog service (`custom` for any other server); with a
 * `connectionId` too, a further account of that connection's service.
 */
export default function Screen() {
  const { connectionId, catalogId, serviceId } = useLocalSearchParams<{
    botId?: string;
    serviceId?: string;
    connectionId?: string;
    catalogId?: string;
  }>();
  if (catalogId) return <Setup catalogId={catalogId} siblingId={connectionId} />;
  if (connectionId) return <Detail id={connectionId} />;
  if (serviceId) return <Service id={serviceId} />;
  return <Browse />;
}

/** A catalog service's page, or its connection once one is made. */
function Service({ id }: { id: string }) {
  const { data: connections = [] } = useConnections();
  const entry = catalogEntry(id);
  const made = entry && connections.find((c) => addressKey(c.url) === addressKey(entry.url));
  return made ? <Detail id={made.id} /> : <ServicePage id={id} />;
}
