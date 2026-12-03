import { useLocalSearchParams } from 'expo-router';
import { DiscoverView, isDiscoverTab } from '@/components/discover/Discover';

/** Discover: the app connections, the ready-made bots and the skill catalog, as tabs; `tab` picks one. */
export default function Screen() {
  const { tab } = useLocalSearchParams<{ tab?: string }>();
  return <DiscoverView initial={isDiscoverTab(tab) ? tab : undefined} />;
}
