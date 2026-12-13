import { warmCardPopularity } from "@/db/queries/discovery";

/**
 * Vercel Cron (vercel.json) calls this at :50 every hour to write the next
 * hour's card-popularity entry before any page needs it. A route handler keeps
 * its cache writes alive; a page under Suspense does not (src/db/cache.ts).
 *
 * Unauthenticated on purpose: it returns nothing, and calling it early costs at
 * most one read a minute (the warm is memoised), which is what the hourly read
 * costs anyway. See docs/security.md.
 */
export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  try {
    await warmCardPopularity();
    return new Response(null, { status: 204 });
  } catch (error) {
    console.error("card popularity warm failed", error);
    return new Response(null, { status: 500 });
  }
}
