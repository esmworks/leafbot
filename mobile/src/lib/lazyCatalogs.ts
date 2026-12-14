/** An object whose entries are made the first time each is read, then kept. */
export function lazyCatalogs<K extends string, V>(
  loaders: Partial<Record<K, () => V>>,
): Partial<Record<K, V>> {
  const out: Partial<Record<K, V>> = {};
  for (const [key, load] of Object.entries(loaders) as [K, () => V][]) {
    let loaded: V | undefined;
    Object.defineProperty(out, key, { enumerable: true, get: () => (loaded ??= load()) });
  }
  return out;
}
