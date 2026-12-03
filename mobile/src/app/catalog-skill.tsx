import { useLocalSearchParams } from 'expo-router';
import { CatalogSkillView } from '@/components/discover/Discover';

/** One skill: the catalog's, or the person's own in `id`. */
export default function Screen() {
  const { name, id } = useLocalSearchParams<{ name: string; id?: string }>();
  return <CatalogSkillView name={name} id={id || undefined} />;
}
