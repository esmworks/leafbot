import { useLocalSearchParams } from 'expo-router';
import { PageAppScreen } from '@/components/apps/PageApps';

/** One saved app, filling the screen. */
export default function Screen() {
  const { appId } = useLocalSearchParams<{ appId: string }>();
  return <PageAppScreen id={appId} />;
}
