import { warmCardPool } from "@/db/queries/cards";

/**
 * Vercel Cron (vercel.json) calls this ten minutes before each six-hour period
 * to write that period's card-pool entry before any page needs it. A route
 * handler keeps its cache writes alive; a page under Suspense or a loading
 * boundary does not (src/db/cache.ts).
 *
 * Unauthenticated on purpose, like the popularity cron: it returns nothing,
 * and calling it early costs at most one read a minute (the warm is memoised).
 * See docs/security.md.
 */
export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  try {
    await warmCardPool();
    return new Response(null, { status: 204 });
  } catch (error) {
    console.error("card pool warm failed", error);
    return new Response(null, { status: 500 });
  }
}
