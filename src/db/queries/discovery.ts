import { and, desc, eq, exists, ilike, inArray, isNull, ne, or, sql } from "drizzle-orm";

import * as Sentry from "@sentry/nextjs";
import { alias } from "drizzle-orm/pg-core";

import { db } from "..";
import { sharedCache } from "../cache";
import { cards, cubeCards, cubeFollows, cubes, draftPicks, drafts, users } from "../schema";
import { collapseKeyOf, realCard } from "./cards";
import { cubeCoverImageSql, type CubeVisibility } from "./cubes";
import {
  type CubeCardSet,
  type PopularitySnapshot,
  STATS_MIN_CARDS,
  summarise,
} from "@/lib/card-popularity";
import type { PickStats } from "@/lib/draft/pick-quality";
import { memoize } from "@/lib/memo";

/**
 * Finding cubes, and following them.
 *
 * **Explore lists public cubes only.** Unlisted means "reachable by link but
 * not advertised", so putting one in a search result would defeat the setting;
 * private is never visible to anyone but its owner. That rule lives here rather
 * than in the page so a second caller cannot forget it.
 */

export const CUBES_PAGE_SIZE = 20;

export type CubeSort = "follows" | "updated";

export interface CubeSearchResult {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  visibility: CubeVisibility;
  ownerUsername: string;
  updatedAt: Date;
  cardCount: number;
  followers: number;
  /** The cube's cover art, falling back to a card from it. Null when empty. */
  coverImage: string | null;
  /** Whether the *viewer* follows it; false when signed out. */
  following: boolean;
}

export interface CubeSearchOptions {
  /** Matched against name, description and primer. */
  keywords?: string;
  /** Only cubes holding a card whose name matches this. */
  cardName?: string;
  sort?: CubeSort;
  limit?: number;
  offset?: number;
  /** Whose follow state to report. */
  viewerId?: string | null;
  /** Restrict to one owner, for the "your cubes" listings. */
  ownerId?: string;
  /** Restrict to cubes this user follows. */
  followedBy?: string;
  /** Explore passes false; the owner's own listings pass true. */
  includeNonPublic?: boolean;
  /** Only cubes holding at least this many cards, maybeboard excluded. */
  minCards?: number;
  /**
   * Skip the cover art and return `coverImage: null`. The cover subquery is
   * most of what this query costs (see page-speed.md), so a list that shows
   * no art should not pay for it.
   */
  omitCover?: boolean;
}

/**
 * Every keyword must appear somewhere in the name, description or primer.
 *
 * AND across terms rather than OR: typing two words to narrow a list and
 * getting *more* results is the wrong surprise. Each term is matched as a
 * substring, which is enough at this scale and avoids committing to a
 * full-text configuration before we know what people search for.
 */
function keywordFilter(keywords: string | undefined) {
  const terms = (keywords ?? "").trim().split(/\s+/).filter(Boolean).slice(0, 8);
  if (terms.length === 0) return undefined;

  return and(
    ...terms.map((term) => {
      const pattern = `%${term.replace(/[%_]/g, (c) => `\\${c}`)}%`;
      return or(
        ilike(cubes.name, pattern),
        ilike(cubes.description, pattern),
        ilike(cubes.primer, pattern),
      );
    }),
  );
}

/**
 * Cubes holding a card whose name matches.
 *
 * An EXISTS rather than a join, so a cube running three copies or two
 * printings still appears once. The maybeboard is excluded: it is a shortlist
 * of cards someone is *considering*, and "which cubes run this card" should
 * not answer with cubes that don't.
 */
function cardFilter(cardName: string | undefined) {
  const term = (cardName ?? "").trim();
  if (!term) return undefined;
  const pattern = `%${term.replace(/[%_]/g, (c) => `\\${c}`)}%`;

  return exists(
    db
      .select({ one: sql`1` })
      .from(cubeCards)
      .innerJoin(cards, eq(cards.id, cubeCards.cardId))
      .where(
        and(
          eq(cubeCards.cubeId, cubes.id),
          ne(cubeCards.section, "maybeboard"),
          ilike(cards.name, pattern),
        ),
      ),
  );
}

function conditions(options: CubeSearchOptions) {
  const parts = [
    // **Moderation applies to every list, unconditionally.** Not behind
    // `includeNonPublic`: that flag is what lets an owner see their own private
    // cubes on /cubes, and a hidden cube must drop out of that list too, or the
    // one place the owner looks still advertises it. Every listing on the site
    // — Explore, /cubes, a profile, the followed tab and the sitemap — goes
    // through here, which is exactly why the rule lives here and not in a page.
    isNull(cubes.hiddenAt),
    isNull(users.suspendedAt),
    options.includeNonPublic ? undefined : eq(cubes.visibility, "public"),
    options.ownerId ? eq(cubes.ownerId, options.ownerId) : undefined,
    keywordFilter(options.keywords),
    cardFilter(options.cardName),
    options.minCards ? sql`${cardCount} >= ${options.minCards}` : undefined,
    options.followedBy
      ? exists(
          db
            .select({ one: sql`1` })
            .from(cubeFollows)
            .where(
              and(
                eq(cubeFollows.cubeId, cubes.id),
                eq(cubeFollows.userId, options.followedBy),
              ),
            ),
        )
      : undefined,
  ].filter(Boolean);
  return parts.length > 0 ? and(...parts) : undefined;
}

const followerCount = sql<number>`(
  select count(*)::int from ${cubeFollows} where ${cubeFollows.cubeId} = ${cubes.id}
)`;

const cardCount = sql<number>`(
  select coalesce(sum(${cubeCards.quantity}), 0)::int from ${cubeCards}
  where ${cubeCards.cubeId} = ${cubes.id} and ${cubeCards.section} <> 'maybeboard'
)`;

export async function searchCubes(
  options: CubeSearchOptions = {},
): Promise<CubeSearchResult[]> {
  const where = conditions(options);
  const viewerId = options.viewerId ?? null;

  const rows = await db
    .select({
      id: cubes.id,
      name: cubes.name,
      slug: cubes.slug,
      description: cubes.description,
      visibility: cubes.visibility,
      ownerUsername: users.username,
      updatedAt: cubes.updatedAt,
      cardCount,
      followers: followerCount,
      coverImage: options.omitCover ? sql<string | null>`null` : cubeCoverImageSql,
    })
    .from(cubes)
    .innerJoin(users, eq(users.id, cubes.ownerId))
    .where(where)
    // Follows first when asked, then recency as the tie-break: among cubes
    // nobody follows yet, the freshest is the more useful answer.
    .orderBy(
      ...(options.sort === "follows"
        ? [desc(followerCount), desc(cubes.updatedAt)]
        : [desc(cubes.updatedAt)]),
    )
    .limit(options.limit ?? CUBES_PAGE_SIZE)
    .offset(options.offset ?? 0);

  if (rows.length === 0) return [];

  const followed = viewerId
    ? new Set(
        (
          await db
            .select({ cubeId: cubeFollows.cubeId })
            .from(cubeFollows)
            .where(
              and(
                eq(cubeFollows.userId, viewerId),
                inArray(cubeFollows.cubeId, rows.map((row) => row.id)),
              ),
            )
        ).map((row) => row.cubeId),
      )
    : new Set<string>();

  return rows.map((row) => ({ ...row, following: followed.has(row.id) }));
}

/**
 * A page of cubes and the total, together.
 *
 * The two queries are independent, and running them in sequence cost a whole
 * extra Supabase round trip on every cube list on the site. The page clamp has
 * to happen *after* the count, so the caller passes the requested page and gets
 * the resolved one back rather than awaiting the count first.
 */
export async function searchCubesPage(
  options: CubeSearchOptions & { page?: number } = {},
): Promise<{ cubes: CubeSearchResult[]; total: number; page: number; pageCount: number }> {
  const limit = options.limit ?? CUBES_PAGE_SIZE;
  const requested = Math.max(1, options.page ?? 1);

  const [firstGuess, total] = await Promise.all([
    searchCubes({ ...options, limit, offset: (requested - 1) * limit }),
    countCubes(options),
  ]);

  const pageCount = Math.max(1, Math.ceil(total / limit));
  const page = Math.min(requested, pageCount);

  // An out-of-range ?page= clamps rather than 404s — deleting the last cube on
  // a page still lands somewhere real. Only that case pays for a second query.
  const cubes =
    page === requested
      ? firstGuess
      : await searchCubes({ ...options, limit, offset: (page - 1) * limit });

  return { cubes, total, page, pageCount };
}

/**
 * Just enough to build a sitemap entry, for as many cubes as it asks for.
 *
 * Deliberately not `searchCubes`: that selects a cover image and a follower
 * count as correlated subqueries per row, which is right for a page of twenty
 * and wasteful for two thousand. A crawler needs a URL and a date.
 *
 * It does share `conditions()`, though, so public-only and the moderation
 * exclusion are the one rule every other listing uses rather than a
 * restatement that can drift. It restated them once, and the two that went
 * missing were the moderation pair: a hidden cube and a suspended owner's
 * public cube both stayed in the sitemap, which is the single worst place for
 * a leak — it is submitted, indexed and cached long after the row changed.
 */
/**
 * Cubes worth crawling: public, and holding at least `SITEMAP_MIN_CARDS`.
 *
 * The floor is the point. A near-empty cube is thin content — the page is a
 * name, a byline and nothing to read — and on a site this size a handful of
 * them is a large share of everything indexable, which drags the whole domain.
 * Two abandoned test cubes were a sixth of the sitemap. Submitting a page is a
 * claim that it is worth reading, so the sitemap makes that claim only where
 * it is true; the cubes themselves stay reachable and public either way.
 */
export const SITEMAP_MIN_CARDS = 20;

export async function listPublicCubesForSitemap(
  limit: number,
): Promise<{ slug: string; ownerUsername: string; updatedAt: Date }[]> {
  return db
    .select({
      slug: cubes.slug,
      ownerUsername: users.username,
      updatedAt: cubes.updatedAt,
    })
    .from(cubes)
    .innerJoin(users, eq(users.id, cubes.ownerId))
    .where(conditions({ minCards: SITEMAP_MIN_CARDS }))
    .orderBy(desc(cubes.updatedAt))
    .limit(limit);
}

/**
 * A basic rune, which nobody chose to cube.
 *
 * Every rune deck is basics, so counting them would put six cards at the top of
 * every pairing list on the site saying nothing. Kept local rather than beside
 * `realCard`: this is the popularity reader's idea of "a card someone picked",
 * not the site's idea of what a card is, and the browser is right to show them.
 *
 * `is distinct from`, not `<>`, for the same reason `tokenCard` needs it — an
 * ordinary card's supertype is null, and `null <> 'Basic'` is null, which would
 * drop the entire pool. Outer column qualified by hand, so `cards` must be in
 * scope unaliased.
 */
const notBasicRune = sql`("cards"."supertype" is distinct from 'Basic')`;

/**
 * Every cube in the statistics denominator, reduced to the set of cards it
 * holds — one row per cube, one statement.
 *
 * **Through `conditions()`, deliberately, and never through `searchCubes`.**
 * The percentages are computed over cubes their owners marked private, so the
 * one thing that must not slip is the moderation exclusion: a hidden cube or a
 * suspended owner's cube counting toward a published number would be
 * moderation that did not take. `conditions()` is where that rule lives for
 * every listing on the site, and reusing it means the popularity numbers cannot
 * drift from it. `searchCubes` would also drag the cover-image subquery in per
 * row, which is most of what that query costs and all of it wasted here.
 *
 * What the joins decide, each one a rule from the brief:
 *  - `includeNonPublic` puts private and unlisted cubes in. They are the bulk
 *    of the pool, and leaving them out would make the numbers describe the
 *    handful of people who publish rather than the format.
 *  - `minCards` is the `STATS_MIN_CARDS` floor, over the same quantity-aware,
 *    maybeboard-excluding count every cube list on the site shows.
 *  - the maybeboard is out again at the join, because it is a shortlist of
 *    cards someone is *considering*; `array_agg(distinct …)` then collapses
 *    quantity and printings, so a cube running three foil copies counts once.
 *  - tokens and basic runes are nobody's pick.
 *
 * The correlated `cardCount` inside `conditions()` stays correct even though
 * the outer query now joins `cube_cards` itself: the subquery's own `from
 * cube_cards` shadows the outer range variable, while `cubes` still correlates
 * outward. Worth knowing before adding a second join here.
 *
 * **`keys` is decoded by `.mapWith(cards.tags)`, and must stay that way.** The
 * driver no longer learns array types (`fetch_types: false`, src/db/index.ts),
 * so `array_agg` arrives as a literal like `{"ahri, alluring|Unit",…}`.
 * Borrowing a `text[]` column's decoder parses it either way. Without it nothing
 * throws: `summarise` iterates the string, counts characters as cards, and
 * every percentage on the site is quietly wrong. `check:pool` asserts it.
 */
export async function readCubeCardSets(): Promise<CubeCardSet[]> {
  return db
    .select({
      cubeId: cubes.id,
      ownerId: cubes.ownerId,
      keys: sql<string[]>`array_agg(distinct ${collapseKeyOf(cards.name, cards.type)})`.mapWith(
        cards.tags,
      ),
    })
    .from(cubes)
    .innerJoin(users, eq(users.id, cubes.ownerId))
    .innerJoin(cubeCards, eq(cubeCards.cubeId, cubes.id))
    .innerJoin(cards, eq(cards.id, cubeCards.cardId))
    .where(
      and(
        conditions({ includeNonPublic: true, minCards: STATS_MIN_CARDS }),
        ne(cubeCards.section, "maybeboard"),
        realCard,
        notBasicRune,
      ),
    )
    .groupBy(cubes.id, cubes.ownerId);
}

/**
 * Popularity is read once an hour, per hour: the shared entry is keyed by the
 * hour it belongs to (`popularityPeriodAt`), not refreshed in place.
 *
 * This describes what people have *built*, which moves as they edit, so it
 * cannot be pinned to the sync the way the filter options are. But it is a
 * whole-table read, and nothing on screen is wrong for being an hour behind:
 * a percentage over hundreds of cubes does not visibly move when one card is
 * added.
 *
 * Why keyed rather than refreshed: `/` and the card pages read this inside
 * `<Suspense>`, where a stale entry's background refresh is frozen with the
 * function and fails (src/db/cache.ts). So the read ran four to six times an
 * hour in production, each one failing and the next request trying again. A
 * cron (`/api/cron/card-popularity`, vercel.json) writes the next hour's entry
 * `POPULARITY_WARM_LEAD_MS` before the hour, from a route handler, where
 * nothing is frozen. When the hour turns, pages find it already there.
 *
 * The shared entry outlives its hour (`POPULARITY_SHARED_REVALIDATE_S`), so it
 * is never stale while in use and never starts a background refresh. Each
 * instance then holds the summary for `POPULARITY_LOCAL_TTL_MS` within the hour,
 * so the worst case is about seventy minutes behind: written fifteen minutes
 * early, served to the end of its hour, held five minutes past it.
 *
 * Without the cron (local dev, a preview, a missed run) the first request of
 * the hour reads it instead, in the foreground: correct, just slower once.
 */
const POPULARITY_PERIOD_MS = 60 * 60_000;
const POPULARITY_LOCAL_TTL_MS = 5 * 60_000;
export const POPULARITY_WARM_LEAD_MS = 15 * 60_000;
export const POPULARITY_SHARED_REVALIDATE_S = 2 * 60 * 60;

/** The hour `ms` falls in, as the number of whole hours since the epoch. */
export function popularityPeriodAt(ms: number): number {
  return Math.floor(ms / POPULARITY_PERIOD_MS);
}

/**
 * The raw sets for one hour, shared across instances (`sharedCache`,
 * src/db/cache.ts). The period argument is part of the cache key.
 *
 * This read was a fifth of the project's Supabase egress while it was only
 * memoised in-process: up to a megabyte, paid by every cold instance. The raw
 * sets are cached rather than the summary because the summary holds Maps,
 * which JSON does not keep, and pairings need each cube's whole set.
 *
 * It holds private cubes' card lists. That is server-side storage, never sent
 * to a client, the same as the in-process snapshot always was.
 *
 * Errors are reported here because Next swallows a failed background refresh.
 *
 * The log line runs only on a real database read, so Vercel's runtime logs
 * count them, with the path and time that triggered each (monitoring.md).
 */
const readSharedCardSets = sharedCache(
  async (period: number) => {
    try {
      console.info("card popularity: reading every cube's card set from the database");
      return { period, readAt: Date.now(), sets: await readCubeCardSets() };
    } catch (error) {
      Sentry.captureException(error);
      throw error;
    }
  },
  ["card-popularity", "v2"],
  {
    revalidate: POPULARITY_SHARED_REVALIDATE_S,
    tags: ["card-popularity"],
    warnAboveBytes: 1_500_000,
  },
);

/**
 * How often every card is cubed, memoised, with concurrent callers sharing one
 * read.
 *
 * **The in-flight sharing is not an optimisation, it is the whole point**, and
 * `memoize` provides it. The path that matters is the editor's browse tab,
 * where a reader adds cards one after another and each render asks again: the
 * same burst of concurrent reads against a pool of six that took the site down
 * in August, and this one scans every cube in the database rather than a page
 * of sixty. `check:pool` asserts six concurrent cold callers get one object.
 *
 * It **throws** only when there is no earlier snapshot to fall back on. A failed
 * refresh keeps serving the last good one: numbers an hour or two old are still
 * true statements, whereas throwing would take every card page to an error and
 * the popularity line off every other page. It never returns an empty snapshot,
 * matching `getFilterOptions`: a silent zero here would render "In 0% of cubes"
 * under every card, which is a wrong statement rather than a missing one.
 * Callers that would rather degrade than fail (`sitemap.ts`) catch it themselves.
 *
 * A summary is kept for five minutes while its hour is current and not at all
 * once the hour has turned, so the next call asks for the new hour's entry.
 */
const popularityMemo = memoize(
  POPULARITY_LOCAL_TTL_MS,
  async () => {
    const { period, readAt, sets } = await readSharedCardSets(popularityPeriodAt(Date.now()));
    return { period, readAt, snapshot: summarise(sets) };
  },
  {
    ttlFor: (value) =>
      value.period === popularityPeriodAt(Date.now()) ? POPULARITY_LOCAL_TTL_MS : 0,
    onStaleError: (error) => {
      Sentry.captureException(error);
      console.error("card popularity refresh failed; serving the previous snapshot", error);
    },
  },
);

/**
 * Write the shared entry for the hour starting within `POPULARITY_WARM_LEAD_MS`
 * of now, so pages never have to. Called by the cron route; returns the period
 * written. Memoised for a minute so a retried or doubled cron call costs one
 * read at most.
 */
const warmMemo = memoize(60_000, async () => {
  const period = popularityPeriodAt(Date.now() + POPULARITY_WARM_LEAD_MS);
  await readSharedCardSets(period);
  return period;
});

export function warmCardPopularity(): Promise<number> {
  return warmMemo.get();
}

export async function getCardPopularity(): Promise<PopularitySnapshot> {
  return (await popularityMemo.get()).snapshot;
}

/**
 * Forget the snapshot. **For checks only.**
 *
 * `check:moderation` hides a cube and asserts it stops counting, which an hour
 * of memo would otherwise hide for the whole run. Nothing in `src/` calls this:
 * the app has no event that should invalidate a statistic early, and giving it
 * one would mean deciding what does.
 */
export function resetCardPopularityMemo(): void {
  popularityMemo.reset();
}

/**
 * When humans take each card, aggregated per card: the input to the version-2
 * bots' quality and the Draftmancer export's rating
 * (src/lib/draft/pick-quality.ts).
 *
 * Here rather than in drafts.ts because it is a sitewide statistic like card
 * popularity, and the moderation rules are the same ones, applied through
 * `conditions()`:
 *  - **hidden cubes and cubes of suspended owners do not count**, and private
 *    cubes do, as for popularity: they are most of what gets drafted;
 *  - **a suspended drafter's picks do not count**, the one rule popularity has
 *    no need of, through the `drafter` alias, since `users` is the cube owner.
 *  - **Human seats only**, joined on `seat = human_seat`: bot picks are the
 *    bots' opinion.
 * Legends and battlefields are left out: their quality is never read.
 *
 * **Aggregated in SQL, one row per card**, because this is egress: per card
 * and pick position it was ten or more rows a card. The aggregate is
 * `statsFromPicks` in pick-quality.ts, which `check:pool` holds this to on
 * real rows: forced picks (the last of a pack, any one-card pack) dropped,
 * `pickScore` summed, distinct drafters counted over the voluntary picks.
 * Pack size comes from the deal itself, not the config, which an older row may
 * not carry. No user ids leave the database, so the shared entry holds
 * nothing personal.
 */
const drafter = alias(users, "drafter");

export async function readPickStats(): Promise<PickStats> {
  const key = collapseKeyOf(cards.name, cards.type);
  const packSize = sql`jsonb_array_length("drafts"."packs"->0->0)`;
  const rows = await db
    .select({
      statKey: sql<string>`${key}`,
      picks: sql<number>`count(*)::int`,
      scoreSum: sql<number>`sum(1 - "draft_picks"."pick_number"::float8 / (${packSize} - 1))`.mapWith(Number),
      drafters: sql<number>`count(distinct "drafts"."drafter_id")::int`,
    })
    .from(draftPicks)
    .innerJoin(drafts, and(eq(drafts.id, draftPicks.draftId), eq(draftPicks.seat, drafts.humanSeat)))
    .innerJoin(cards, eq(cards.id, draftPicks.cardId))
    .innerJoin(cubes, eq(cubes.id, drafts.cubeId))
    .innerJoin(users, eq(users.id, cubes.ownerId))
    .innerJoin(drafter, eq(drafter.id, drafts.drafterId))
    .where(
      and(
        conditions({ includeNonPublic: true }),
        isNull(drafter.suspendedAt),
        ne(cards.type, "Legend"),
        ne(cards.type, "Battlefield"),
        // Voluntary picks only: `pickScore` returns null for the rest.
        sql`${packSize} > 1`,
        sql`"draft_picks"."pick_number" < ${packSize} - 1`,
      ),
    )
    .groupBy(key);

  return {
    cards: rows.map((r) => ({ key: r.statKey, picks: r.picks, scoreSum: r.scoreSum, drafters: r.drafters })),
  };
}

/**
 * Six hours shared, five minutes per instance. A pick order over hundreds of
 * drafts does not move by the hour, and it is read only when a draft starts.
 */
const PICK_STATS_TTL_MS = 6 * 60 * 60_000;
const PICK_STATS_LOCAL_TTL_MS = 5 * 60_000;
const PICK_STATS_STALE_RETRY_MS = 30_000;

/** Shared across instances; errors reported here because Next swallows a
 *  failed background refresh, and one log line per real database read. */
const readSharedPickStats = sharedCache(
  async () => {
    try {
      console.info("pick quality: reading per-card human pick stats from the database");
      return { readAt: Date.now(), stats: await readPickStats() };
    } catch (error) {
      Sentry.captureException(error);
      throw error;
    }
  },
  ["pick-stats", "v1"],
  { revalidate: PICK_STATS_TTL_MS / 1000, tags: ["pick-stats"], warnAboveBytes: 1_500_000 },
);

/** In front of the shared layer, sharing an in-flight read, with the same
 *  short hold of a stale value as `popularityMemo` and for the same reason. */
const pickStatsMemo = memoize(
  PICK_STATS_LOCAL_TTL_MS,
  () => readSharedPickStats(),
  {
    ttlFor: (value) =>
      Date.now() - value.readAt < PICK_STATS_TTL_MS
        ? PICK_STATS_LOCAL_TTL_MS
        : PICK_STATS_STALE_RETRY_MS,
    onStaleError: (error) => {
      Sentry.captureException(error);
      console.error("pick quality refresh failed; serving the previous stats", error);
    },
  },
);

/**
 * The pick stats, or **null when there is none to be had**. A draft start
 * must never fail on a statistic: null means the draft rates by rarity alone,
 * and the failure has already gone to Sentry.
 */
export async function getPickStats(): Promise<PickStats | null> {
  try {
    return (await pickStatsMemo.get()).stats;
  } catch (error) {
    Sentry.captureException(error);
    console.error("pick quality unavailable; this draft rates cards by rarity", error);
    return null;
  }
}

/** Forget the stats. **For checks only**, as `resetCardPopularityMemo`. */
export function resetPickStatsMemo(): void {
  pickStatsMemo.reset();
}

export async function countCubes(options: CubeSearchOptions = {}): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(cubes)
    .innerJoin(users, eq(users.id, cubes.ownerId))
    .where(conditions(options));
  return row?.n ?? 0;
}

/**
 * The follower count and whether the viewer is one of them, in one round trip.
 *
 * Supabase is remote, so a query costs about 60ms whatever it asks for and the
 * page's cost is the number of trips it makes in a row. These two always want
 * the same row set, so asking twice was 60ms of pure latency for nothing.
 *
 * `viewerId` null — signed out, or the owner, who gets no follow control —
 * still returns the count, because the byline shows it.
 */
export async function getFollowState(
  cubeId: string,
  viewerId: string | null,
): Promise<{ followers: number; following: boolean }> {
  const [row] = await db
    .select({
      followers: sql<number>`count(*)::int`,
      following: viewerId
        ? sql<boolean>`bool_or(${cubeFollows.userId} = ${viewerId})`
        : sql<boolean>`false`,
    })
    .from(cubeFollows)
    .where(eq(cubeFollows.cubeId, cubeId));
  // `bool_or` over no rows is null, not false.
  return { followers: row?.followers ?? 0, following: row?.following ?? false };
}

/** Idempotent: following twice leaves one row. */
export async function followCube(cubeId: string, userId: string): Promise<void> {
  await db.insert(cubeFollows).values({ cubeId, userId }).onConflictDoNothing();
}

export async function unfollowCube(cubeId: string, userId: string): Promise<void> {
  await db
    .delete(cubeFollows)
    .where(and(eq(cubeFollows.cubeId, cubeId), eq(cubeFollows.userId, userId)));
}
