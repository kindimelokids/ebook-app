/**
 * Runs `work` on each of `items`, at most `limit` at once, and answers the results in the items' order, whatever order they finish in.
 * Once one throws, no item not yet begun is begun: those under way finish (each a step, kept for a run after a crash), and the error of
 * the first failing item, in the items' order, is thrown. With `limit` 1 the items run one after another, as a `for` loop runs them.
 */
export async function atMost<T, R>(limit: number, items: readonly T[], work: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  const errors = new Map<number, unknown>();
  let next = 0;
  const lane = async () => {
    while (next < items.length && errors.size === 0) {
      const i = next++;
      try {
        results[i] = await work(items[i], i);
      } catch (e) {
        errors.set(i, e);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
  if (errors.size) throw errors.get(Math.min(...errors.keys()));
  return results;
}

/** `items` in runs of `size`, in order. */
export const runsOf = <T>(size: number, items: readonly T[]): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));
