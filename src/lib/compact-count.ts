/**
 * A count short enough for a phone tile: 999, then 1k, 1.2k, 12k, 1.2m.
 *
 * Used where the exact figure matters less than fitting: the follower count
 * beside the heart on a cube's Follow tile. Rounds down rather than to nearest,
 * so a cube with 1,999 followers never claims 2k. Pure and locale-free, so the
 * server render and the client's optimistic update print the same text.
 */
export function compactCount(n: number): string {
  if (n < 1000) return String(n);
  for (const [size, suffix] of [[1_000_000, "m"], [1000, "k"]] as const) {
    if (n >= size) {
      const tenths = Math.floor((n / size) * 10);
      return `${tenths % 10 === 0 || tenths >= 100 ? Math.floor(tenths / 10) : tenths / 10}${suffix}`;
    }
  }
  return String(n);
}
