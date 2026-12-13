import * as Sentry from "@sentry/nextjs";
import { unstable_cache } from "next/cache";

/**
 * A read shared by every server instance, through Next's data cache.
 *
 * **This exists for Supabase egress, not for speed.** The free tier meters the
 * bytes a query returns, and an in-process `memoize` (`src/lib/memo.ts`) pays
 * its read once per *instance*: on Vercel instances come and go all day, so a
 * whole-table read memoised in-process was being paid thousands of times a
 * month. Through this layer it is paid about once per `revalidate`, for the
 * whole site. See docs/page-speed.md.
 *
 * It sits **behind** a `memoize`, never instead of one: `unstable_cache` does
 * not share an in-flight read between concurrent requests, which is the burst
 * that exhausted the pool in August, and every read from it is a network hop to
 * the cache. So: memoize in-process, then this, then the database.
 *
 * What the data cache does, read from Next's source rather than assumed:
 * - The value is stored as JSON. **Maps, Sets and Dates do not survive**, so
 *   cache the raw rows and build any index in-process afterwards.
 * - An entry over 2 MB is silently not stored in production (it throws in
 *   dev), and the egress comes back with no error. `warnAboveBytes` reports to
 *   Sentry well before that.
 * - A stale entry is served at once and refreshed in the background, and a
 *   failed background refresh is swallowed by Next. `read` must report its own
 *   failures if they are to reach Sentry.
 * - That refresh is deduped per request (`workStore.pendingRevalidates`), not
 *   per instance: until it lands, every request that reaches this layer starts
 *   its own `read`.
 * - **A page only keeps alive the refreshes that exist when its shell is
 *   ready** (`executeRevalidates` in app-render copies `pendingRevalidates`
 *   once, then hands that copy to `waitUntil`). A refresh started inside a
 *   `<Suspense>` section or under a `loading.tsx` is frozen with the function
 *   when the response ends and fails on the next thaw as `CONNECT_TIMEOUT`. A
 *   route handler or server action keeps its refreshes alive. So an entry read
 *   under Suspense should never be allowed to go stale in use: key it by
 *   period and have a cron write the next one ahead (card popularity does).
 *
 * Arguments are passed through and become part of the cache key, which is how
 * a period-keyed entry is read.
 *
 * **Outside a Next server it reads directly.** `unstable_cache` throws without
 * Next's incremental cache, and the check scripts call these readers under
 * plain tsx. That also keeps `resetCardPopularityMemo` meaningful for
 * `check:moderation`: under tsx there is no shared layer to outlive the reset.
 *
 * `key` must change whenever the shape of the value does. The cache can
 * outlive a deploy, and Next keys on the callback's source text, which does
 * not change when a column list it spreads changes in another place.
 */
export function sharedCache<A extends unknown[], T>(
  read: (...args: A) => Promise<T>,
  key: string[],
  options: { revalidate: number; tags: string[]; warnAboveBytes?: number },
): (...args: A) => Promise<T> {
  if (!process.env.NEXT_RUNTIME) return read;

  return unstable_cache(
    async (...args: A) => {
      const value = await read(...args);
      if (options.warnAboveBytes) {
        const bytes = JSON.stringify(value).length;
        if (bytes > options.warnAboveBytes) {
          Sentry.captureMessage(
            `shared cache entry ${key.join("/")} is ${bytes} bytes, nearing the 2 MB limit`,
            "warning",
          );
        }
      }
      return value;
    },
    key,
    { revalidate: options.revalidate, tags: options.tags },
  );
}
