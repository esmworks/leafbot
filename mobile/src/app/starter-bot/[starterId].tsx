import { useLocalSearchParams } from 'expo-router';
import { StarterBotView } from '@/components/discover/Discover';

/** One ready-made bot, with what it brings. */
export default function Screen() {
  const { starterId } = useLocalSearchParams<{ starterId: string }>();
  return <StarterBotView id={starterId} />;
}
