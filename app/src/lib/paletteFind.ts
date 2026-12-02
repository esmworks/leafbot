/**
 * The items whose texts hold every word typed, those whose first text starts with the first word
 * before the rest, at most `limit`; none for no words. Used by ⌘K for the things it lists next to
 * bots: routines, connections and a bot's files.
 */
export function matchItems<T>(
  items: readonly T[],
  query: string,
  intl: string,
  texts: (item: T) => readonly string[],
  limit = 4,
): T[] {
  const needles = query.trim().toLocaleLowerCase(intl).split(/\s+/).filter(Boolean);
  if (!needles.length) return [];
  const found: { item: T; starts: boolean }[] = [];
  for (const item of items) {
    const all = texts(item).map((x) => x.toLocaleLowerCase(intl));
    if (!needles.every((n) => all.some((x) => x.includes(n)))) continue;
    found.push({ item, starts: !!all[0]?.startsWith(needles[0]!) });
  }
  // `sort` is stable: items that match equally well stay in the order given.
  return found
    .sort((a, b) => Number(b.starts) - Number(a.starts))
    .slice(0, limit)
    .map((f) => f.item);
}
