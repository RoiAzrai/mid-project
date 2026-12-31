/** One value for the whole server process. Next builds pages and actions apart, each with its own copy of a module. */
export function processWide<T>(name: string, make: () => T): T {
  const all = globalThis as unknown as Record<symbol, T | undefined>;
  return (all[Symbol.for(`therabrief.${name}`)] ??= make());
}
