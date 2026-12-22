import {
  and,
  arrayContains,
  count,
  countDistinct,
  eq,
  gte,
  ilike,
  inArray,
  isNull,
  or,
  sql,
  type SQL,
  type SQLWrapper,
} from "drizzle-orm";

import * as Sentry from "@sentry/nextjs";

import { db } from "..";
import { sharedCache } from "../cache";
import { cards } from "../schema";
import {
  CARD_TYPE_ORDER,
  CARD_TYPES,
  type CardSort,
  COLORLESS,
  DEFAULT_CARD_SORT,
  DOMAINS,
  ENERGY_HIGH,
  ENERGY_MAX_BUCKET,
  ENERGY_NONE,
  RARITIES,
  REGIONS,
  sortByCanonical,
} from "@/lib/riftbound";
import {
  RETIRED_SETS,
  TOKEN_ID_PATTERN,
  collapseIdentityKey,
  isOfferedCard,
} from "@/lib/card-ids";
import { memoize, type Memo } from "@/lib/memo";

export const PAGE_SIZE = 60;

/**
 * The active filters.
 *
 * Set, domain, rarity and energy are **multi-select and OR within themselves**,
 * and AND across each other: picking Fury and Calm asks for cards in either,
 * picking Fury and Common asks for Fury commons. OR is what people mean when
 * they tick two domains — an AND would return only dual-domain Fury/Calm cards,
 * which is a much rarer question and one the trait filter shape already covers.
 *
 * The URL keys stay singular and repeat (`?domain=Fury&domain=Calm`) rather than
 * becoming `domains`, so links shared before multi-select existed still work.
 */
export interface CardFilters {
  q?: string;
  sets?: string[];
  domains?: string[];
  type?: string;
  rarities?: string[];
  /** Bucket keys from `ENERGY_BUCKETS`: "0".."8", "9+", "none". */
  energy?: string[];
  /** A single value from `cards.tags` — a region, creature type or champion. */
  trait?: string;
  sort?: CardSort;
  page?: number;
  /** Show every printing instead of one row per base printing. */
  allPrintings?: boolean;
}

/** Columns the browser needs; the raw `data` payload stays out of the page. */
export const browseColumns = {
  id: cards.id,
  baseId: cards.baseId,
  name: cards.name,
  setCode: cards.setCode,
  collectorNo: cards.collectorNo,
  rarity: cards.rarity,
  type: cards.type,
  // Needed wherever a card is described as a reader thinks of it: "Champion
  // Unit" is `type` Unit plus `supertype` Champion, and analytics that grouped
  // by `type` alone would fold 323 champions in with ordinary units.
  supertype: cards.supertype,
  // A **legend stores only its title** — `Eye of Twilight`, champion `Shen` —
  // so without this a legend cannot be named the way anyone reads it, and two
  // printings of one legend are two identical rows. `withChampionPrefix` puts
  // it back. Unlike `keywords`, this column is populated and now read.
  champion: cards.champion,
  domains: cards.domains,
  energyCost: cards.energyCost,
  powerCost: cards.powerCost,
  might: cards.might,
  rulesText: cards.rulesText,
  // `cards.keywords` is deliberately NOT selected: it is empty on every row and
  // no source has ever populated it, so it was a column fetched on every card
  // query and read by nothing. The keywords people actually see come from the
  // bracketed markers in `rulesText` — see docs/analytics.md. The column
  // and the sync's writes stay, so a future source that fills it loses nothing;
  // add it back here when something reads it.
  tags: cards.tags,
  artist: cards.artist,
  imageFull: cards.imageFull,
  imageThumb: cards.imageThumb,
  // Where the detail box's "Buy on TCGplayer" link goes. Riding along here is
  // what keeps that link free of any extra read: every surface that opens the
  // box already holds a BrowseCard. See docs/card-browser.md.
  tcgplayerProductId: cards.tcgplayerProductId,
};

export type BrowseCard = {
  [K in keyof typeof browseColumns]: (typeof cards.$inferSelect)[K];
} & {
  /** How many printings of this card matched the current filters. */
  printingCount: number;
};

/**
 * One printing, as the editor's Printing dropdown needs it.
 *
 * Two columns, not `BrowseCard`'s eighteen. The dropdown renders `id` and
 * compares it to `baseId` to mark the base printing; it reads nothing else, and
 * fetching the rest meant carrying rules text, both image URLs, the artist and
 * the rest of the row across the wire to render a list of ids — 209KB of the
 * 471KB of card data on a 360-card cube, on every editor load, in both views.
 *
 * Deliberately its own type rather than `Pick<BrowseCard, …>`: this is the
 * shape one screen needs, and saying so here is what stops the next person
 * spreading `browseColumns` back in because it was nearby.
 */
export interface CardPrinting {
  id: string;
  baseId: string;
}

/** A set as the filter offers it: the code stays the value, the label is for
 *  reading. "SFD" tells you nothing until you know it means Spiritforged. */
export interface SetOption {
  code: string;
  label: string;
}

export interface FilterOptions {
  sets: SetOption[];
  domains: string[];
  types: string[];
  rarities: string[];
  /** Grouped for the dropdown: 127 flat entries, 95 of them champion names,
   *  is a list nobody can find anything in. */
  traits: { regions: string[]; traits: string[]; champions: string[] };
}

/** Escapes LIKE wildcards so a name search for "50%" isn't a wildcard. */
function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`);
}

/**
 * Rules text with symbol tokens expanded so searching "might", "fury power" or
 * "2 energy" hits cards whose text only contains `:rb_might:` etc.
 *
 * This is a structural transform rather than a lookup table, so a token from a
 * future set becomes searchable by its own name with no code change. Keep it
 * roughly in step with `rulesTextToPlain` in src/lib/rules-text.ts, which does
 * the same job for display.
 */
const rulesSearchText = sql`
  regexp_replace(
    regexp_replace(
      regexp_replace(
        replace(coalesce(${cards.rulesText}, ''), ':rb_rune_rainbow:', ' wild power '),
        ':rb_energy_([0-9]+):', ' \\1 energy ', 'g'),
      ':rb_rune_([a-z]+):', ' \\1 power ', 'g'),
    ':rb_([a-z0-9_]+):', ' \\1 ', 'g')`;

/**
 * One energy bucket as a condition. "9+" is open-ended and "none" is NULL —
 * neither is an equality, which is why this is a switch rather than an
 * `inArray` over the numbers.
 */
function energyCondition(bucket: string): SQL | undefined {
  if (bucket === ENERGY_NONE) return isNull(cards.energyCost);
  if (bucket === ENERGY_HIGH) return gte(cards.energyCost, ENERGY_MAX_BUCKET + 1);
  const value = Number(bucket);
  return Number.isInteger(value) ? eq(cards.energyCost, value) : undefined;
}

function buildWhere(filters: CardFilters): SQL | undefined {
  // Neither tokens (not cards) nor retired promo printings (not offered) show
  // in any view of the pool; see `offeredCard`.
  const clauses: SQL[] = [offeredCard];
  const term = filters.q?.trim();
  if (term) {
    const pattern = `%${escapeLike(term)}%`;
    const nameOrRules = or(
      ilike(cards.name, pattern),
      sql`${rulesSearchText} ilike ${pattern}`,
      // Traits are the type line's second half, and people search them the way
      // they read them — "PILTOVER", "Pirate". Matching the array as joined
      // text keeps that one `ilike`, and case-insensitively, since the stored
      // values are title-cased and nobody types them that way.
      sql`array_to_string(${cards.tags}, ' ') ilike ${pattern}`,
    );
    if (nameOrRules) clauses.push(nameOrRules);
  }
  if (filters.sets?.length) clauses.push(inArray(cards.setCode, filters.sets));
  if (filters.type) clauses.push(eq(cards.type, filters.type));
  if (filters.rarities?.length) clauses.push(inArray(cards.rarity, filters.rarities));

  // Any of the ticked domains, not all of them — see the note on CardFilters.
  // Array containment per domain rather than overlap, so the semantics match
  // the single-domain filter this replaced exactly.
  if (filters.domains?.length) {
    const any = or(...filters.domains.map((d) => arrayContains(cards.domains, [d])));
    if (any) clauses.push(any);
  }

  if (filters.energy?.length) {
    const buckets = filters.energy
      .map(energyCondition)
      .filter((c): c is SQL => c !== undefined);
    const any = or(...buckets);
    if (any) clauses.push(any);
  }

  // Exact containment, not a substring: the dropdown offers real values, and
  // "Zaun" must not also match a future "Zaunite".
  if (filters.trait) clauses.push(arrayContains(cards.tags, [filters.trait]));
  return clauses.length > 0 ? and(...clauses) : undefined;
}

/**
 * Ranks a column against a canonical list, so "sort by rarity" means the game's
 * order rather than alphabetical — Common before Uncommon before Rare, not
 * Common, Epic, Rare. Anything unrecognized sorts last instead of failing,
 * which is the same rule `sortByCanonical` follows for the dropdowns.
 */
function canonicalRank(column: SQL | SQLWrapper, order: readonly string[]): SQL {
  const whens = order.map((value, index) => sql`when ${value} then ${index}`);
  return sql`(case ${column} ${sql.join(whens, sql` `)} else ${order.length} end)`;
}

type CardSearchResult = {
  cards: BrowseCard[];
  total: number;
  page: number;
  pageCount: number;
};

/**
 * What "the same card" means when printings are collapsed, as SQL.
 *
 * `cards.base_id` is the stored answer, and it is right for every card whose
 * printings share a name. It is wrong for the ones whose source puts the
 * *treatment* in the name — "Nine-Tailed Fox (Metal)", "Ahri, Alluring
 * (Launch Exclusive)". Identity in `assignBaseIds` is
 * (name, type), so those names never match the plain card and each promo
 * became its own canonical printing, showing up as a second entry in a
 * collapsed browser that had promised one row per card.
 *
 * Stripping the suffix here rather than rewriting `base_id` keeps the fix to
 * the two queries that collapse printings — no migration, and nothing stored
 * changes. The printing badge still counts by `base_id`; see `printingCountByBase`.
 *
 * **Only a trailing parenthetical**, which is why this cannot be a plain
 * `like '%(%'`: `Recruit (271) // Buff` and `Sprite (274) // Buff` are four
 * genuinely distinct cards that carry a parenthetical in the middle, and
 * collapsing those would merge cards the game keeps apart.
 *
 * Mirrors `collapseIdentityKey` in src/lib/card-ids.ts, which is what
 * `check:printings` compares this against on every row — the same
 * two-definitions-must-agree arrangement `assignBaseIds` has with `0003`.
 *
 * Takes its columns rather than closing over `cards`, because the popularity
 * reader in discovery.ts needs the identical expression and a second copy of a
 * rule this fiddly is a copy that will drift. `collapseKey` below is the only
 * form this file uses.
 */
export function collapseKeyOf(nameCol: SQLWrapper, typeCol: SQLWrapper): SQL {
  return sql`(lower(regexp_replace(${nameCol}, '\\s*\\([^()]*\\)\\s*$', '')) || '|' || ${typeCol})`;
}

const collapseKey = collapseKeyOf(cards.name, cards.type);

/**
 * A token (Recruit, Sprite, Gold…), which is not a card: the browser, both
 * searches, the filter lists and the import catalog all leave it out, and the
 * cube actions refuse to add one. Supertype *or* id shape, because the retired
 * riftscribe rows (`UNL-T01` to `UNL-T07`) are tokens with a null supertype and
 * exist only on production. See `isTokenCard` in src/lib/card-ids.ts, which
 * this mirrors. `check:printings` cannot import this module (it runs without
 * an env file), so it compares a restated copy; `check:card-filters` and
 * `check:import` test this one, through what the queries actually return.
 *
 * **`is not distinct from`, never `=`.** An ordinary card's supertype is null,
 * so `supertype = 'Token'` is null for it, `not (null or false)` is null, and
 * every ordinary card would silently drop out of the browser.
 *
 * Outer columns are qualified by hand, so use it only where `cards` is in
 * scope unaliased; see database.md.
 */
export const tokenCard = sql`("cards"."supertype" is not distinct from 'Token' or "cards"."id" ~ ${TOKEN_ID_PATTERN})`;

/** Every row that is a card: the negation of `tokenCard`. */
export const realCard = sql`(not ${tokenCard})`;

/**
 * A printing from a retired promo set (OPP, PR, JDG): a real card the site no
 * longer hands out. Binds `RETIRED_SETS` from src/lib/card-ids.ts, whose
 * `isRetiredPrinting` it mirrors; why they are kept at all is there. Qualified
 * by hand like `tokenCard`, so the same scoping rule applies.
 */
export const retiredPrinting = retiredSetCode(sql`"cards"."set_code"`);

/** The same rule over any set-code column, for a query that aliases `cards`. */
export function retiredSetCode(setCode: SQLWrapper): SQL {
  return sql`(${setCode} in (${sql.join(
    RETIRED_SETS.map((set) => sql`${set}`),
    sql`, `,
  )}))`;
}

/**
 * Every row the site offers: a card, and not a retired printing. What every
 * view of the pool filters on (browser, both searches, the filter lists, the
 * import catalog, starter lists, card pages). `realCard` alone is still right
 * where a retired printing must count as its card: cloning a cube copies what
 * it holds, and popularity counts a pick by the card it is.
 */
export const offeredCard = sql`(${realCard} and not ${retiredPrinting})`;

/**
 * Which printing represents a collapsed group — the `DISTINCT ON` tie-break.
 *
 * The same sequence `comparePrintings` applies in src/lib/card-ids.ts, plus a
 * new first rule: a plainly-named printing beats a treatment-named one. It was
 * load-bearing while the promo sets were offered (a dozen SFD legends had an
 * OPP "(Metal)" promo, OPP sorts before SFD, and the collapsed row read
 * "Battle Mistress (Metal)"). Every query using this now filters on
 * `offeredCard`, so no live group has a treatment-named member; the rule stays
 * as the defence if a source starts spelling one again. The retired-last rule
 * of `comparePrintings` is not repeated here for the same reason.
 */
const canonicalFirst = [
  sql`(${cards.name} ~ '\\([^()]*\\)\\s*$')`, // plain name before a treatment name
  sql`(${cards.rarity} = 'Showcase')`, // a real printing before a reprint
  cards.setCode, // earliest set
  sql`length(${cards.collectorNo})`, // numeric order without a cast
  cards.collectorNo,
  cards.id, // plain id before its a / -star variants
];

/**
 * How many printings of each card the query matched, so a tile can say "2
 * printings". Aliased so it can be read back out of a `DISTINCT ON` subquery.
 *
 * **Partitioned by `base_id`, not by `collapseKey`.** The badge has to agree
 * with what the printing picker will offer, and the picker reads `base_id`
 * (`getPrintings`). Counting the collapsed group would promise a printing the
 * picker then could not list.
 */
const printingCountByBase = sql<number>`count(*) over (partition by ${cards.baseId})::int`.as(
  "printing_count",
);

/**
 * The unfiltered first page, memoised.
 *
 * `/cards` with nothing set is the same 60 rows for every visitor and is the
 * page people land on, so it was the most repeated query on the site — and it
 * counts across the whole pool before returning any of them. The cache is
 * deliberately **only** the unfiltered first page, in the two orders a page
 * can open in: printed order (the editor's browse view) and most played (what
 * `/cards` opens on, see `DEFAULT_CARD_SORT`). Four entries at most, and no
 * way for a crafted querystring to grow it. Anything with a filter, another
 * sort or a page number reads through as before.
 *
 * The most-played entry follows the popularity snapshot at most five minutes
 * late, which is well inside that snapshot's own hour. If its read failed, the
 * entry holds the printed-order fallback for those five minutes, the same
 * degradation any one request would have shown.
 *
 * Same TTL and same reasoning as the filter options: this describes the card
 * pool, which changes only when `sync-cards` runs.
 *
 * One `memoize` per opening view, made on first use (see src/lib/memo.ts for
 * the sharing and mutation rules).
 */
const defaultBrowseMemos = new Map<string, Memo<CardSearchResult>>();

/** True when the filters are a bare opening view: no filter or page, and either
 *  no sort or the one `/cards` opens on. */
function isDefaultBrowse(filters: CardFilters): boolean {
  return (
    !filters.q &&
    !filters.sets?.length &&
    !filters.domains?.length &&
    !filters.rarities?.length &&
    !filters.energy?.length &&
    !filters.type &&
    !filters.trait &&
    (!filters.sort || filters.sort === "set" || filters.sort === DEFAULT_CARD_SORT) &&
    (filters.page ?? 1) === 1
  );
}

export async function searchCards(filters: CardFilters): Promise<CardSearchResult> {
  if (isDefaultBrowse(filters)) {
    const key = `${filters.sort ?? "set"}:${filters.allPrintings ? "all" : "grouped"}`;
    let memo = defaultBrowseMemos.get(key);
    if (!memo) {
      // Only what the key distinguishes, so the memo never reads with a stray
      // field from whichever request happened to create it.
      const opening: CardFilters = { sort: filters.sort, allPrintings: filters.allPrintings };
      memo = memoize(CARD_POOL_TTL_MS, () => runSearchCards(opening));
      defaultBrowseMemos.set(key, memo);
    }
    return memo.get();
  }
  return runSearchCards(filters);
}

async function runSearchCards(filters: CardFilters): Promise<CardSearchResult> {
  const where = buildWhere(filters);
  const grouped = !filters.allPrintings;

  // **Aliased `total`, not `value`.** The filter-option queries select
  // `{ value: … }` from the same table, and this one ran alongside them in a
  // single `Promise.all`. When production once rendered a rarity filter whose
  // only option was "966" — the card count — the two results had the identical
  // shape, so nothing could tell them apart and nothing threw. Distinct names
  // do not prevent that; they make it fail loudly instead of silently, which is
  // the difference between a Sentry trace and squinting at one screenshot.
  const [{ total }] = await db
    .select({ total: grouped ? countDistinct(collapseKey) : count() })
    .from(cards)
    .where(where);

  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(Math.max(1, filters.page ?? 1), pageCount);
  const offset = (page - 1) * PAGE_SIZE;

  const sort = filters.sort ?? "set";

  /**
   * How many cubes run each card, as **one bound jsonb parameter**.
   *
   * Sorting by a number that lives outside the database is the awkward part of
   * this sort: the counts come from a memo, not from a column. Shipping them as
   * a single `$1::jsonb` and looking each row up with `->>` keeps it to one
   * parameter whatever the pool size, and — the part that matters — keeps the
   * values *bound*. Building a `CASE WHEN name = '…'` ladder by interpolation
   * would put card names, which come from a synced source, straight into SQL
   * text. Only cubed cards are in the map, so it is a few hundred keys rather
   * than the whole pool, and everything else coalesces to zero.
   *
   * **Imported lazily**, because `discovery.ts` imports this module and
   * `cubes.ts` imports it too: a static import here would close the loop
   * `cards → discovery → cubes → cards`, which ESM resolves by handing one of
   * them a half-initialised module and failing at some unrelated line. Awaited
   * here rather than inside `orderFor`, which has to stay synchronous.
   *
   * **A failed read falls back to the printed order** rather than failing the
   * search: it is the same cards in a different order, and the browser and the
   * editor's browse tab are too central to lose to a statistic. Reported
   * explicitly, because a caught error never reaches `onRequestError`.
   */
  let playedCounts: SQL | null = null;
  if (sort === "played") {
    try {
      const { getCardPopularity } = await import("./discovery");
      const snapshot = await getCardPopularity();
      const counts: Record<string, number> = {};
      for (const [key, stats] of snapshot.byKey) counts[key] = stats.cubes;
      playedCounts = sql`${JSON.stringify(counts)}::jsonb`;
    } catch (error) {
      Sentry.captureException(error);
      console.error("card popularity unavailable, sorting in printed order", error);
    }
  }

  /**
   * The ORDER BY for a sort, over either `cards` or the grouped subquery.
   *
   * Every ordering ends with the printed order as its tie-break, so equal
   * values (and there are many — 220 cards cost 2) come out in a stable,
   * meaningful sequence rather than whatever the plan happens to produce.
   * length() before the value sorts numeric strings numerically without a
   * cast, which would throw on token ids like UNL-T01.
   */
  const orderFor = (col: {
    setCode: unknown;
    collectorNo: unknown;
    id: unknown;
    name: unknown;
    energyCost: unknown;
    type: unknown;
    rarity: unknown;
  }) => {
    const printed = [
      col.setCode as never,
      sql`length(${col.collectorNo})`,
      col.collectorNo as never,
      col.id as never,
    ];
    switch (sort) {
      case "name":
        return [col.name as never, ...printed];
      // Costless cards last rather than first: they have no cost at all, so
      // leading with them would read as a pile of zero-drops.
      case "energy":
        return [sql`${col.energyCost} asc nulls last`, col.name as never, ...printed];
      case "type":
        return [canonicalRank(col.type as SQLWrapper, CARD_TYPE_ORDER), ...printed];
      case "rarity":
        return [canonicalRank(col.rarity as SQLWrapper, RARITIES), ...printed];
      // Ties are many and deliberate: below the first page or two most cards
      // are in the same handful of cubes, so `name` keeps them alphabetical
      // rather than in whatever order the plan returns.
      case "played":
        return playedCounts
          ? [
              sql`coalesce((${playedCounts} ->> ${collapseKeyOf(
                col.name as SQLWrapper,
                col.type as SQLWrapper,
              )})::int, 0) desc`,
              col.name as never,
              ...printed,
            ]
          : printed;
      default:
        return printed;
    }
  };

  if (!grouped) {
    const rows = await db
      .select({ ...browseColumns, printingCount: printingCountByBase })
      .from(cards)
      .where(where)
      .orderBy(...orderFor(cards))
      .limit(PAGE_SIZE)
      .offset(offset);
    return { cards: rows, total, page, pageCount };
  }

  // One row per card. DISTINCT ON requires its own leading ORDER BY, so the
  // display ordering happens in the outer query; `canonicalFirst` decides which
  // printing stands for the group. It never needs the group's base printing to
  // have survived the filter — "Fury commons" collapses whatever it matched.
  const representative = db
    .selectDistinctOn([collapseKey], { ...browseColumns, printingCount: printingCountByBase })
    .from(cards)
    .where(where)
    .orderBy(collapseKey, ...canonicalFirst)
    .as("representative");

  const rows = await db
    .select()
    .from(representative)
    .orderBy(...orderFor(representative))
    .limit(PAGE_SIZE)
    .offset(offset);

  return { cards: rows as BrowseCard[], total, page, pageCount };
}

/**
 * Small, fast name search for the cube editor's type-ahead. Collapsed to one
 * row per card, with prefix matches ahead of substring matches so typing
 * "poro" surfaces "Poro Herder" before "Plundering Poro".
 */
export async function quickSearchCards(
  query: string,
  { allPrintings = false, limit = 12 }: { allPrintings?: boolean; limit?: number } = {},
): Promise<BrowseCard[]> {
  const term = query.trim();
  if (term.length < 2) return [];
  const pattern = `%${escapeLike(term)}%`;
  const prefix = `${escapeLike(term)}%`;

  // The name a person types is not always the name we store. A legend keeps
  // only its title, so "Shen, Eye of Twilight" matched nothing at all while the
  // card sat there under "Eye of Twilight". This rebuilds the spelling rather
  // than loosening the match — the same rule `withChampionPrefix` renders with
  // and `aliasesFor` matches on for imports, so the two add paths now agree.
  //
  // The guard mirrors `withChampionPrefix`: champion *units* already carry the
  // champion (`Shen, Kinkou`), and prefixing blindly would build
  // "Shen, Shen, Kinkou".
  const fullName = sql<string>`(case
      when ${cards.champion} is not null
       and ${cards.name} not ilike ${cards.champion} || ',%'
      then ${cards.champion} || ', ' || ${cards.name}
      else ${cards.name}
    end)`;
  // This is how the editor adds a card, so it offers what `offeredCard`
  // allows: no tokens, no retired promo printings.
  const matches = and(or(ilike(cards.name, pattern), ilike(fullName, pattern)), offeredCard);


  // "Specify versions" in the edit panel: on, every printing is its own
  // suggestion and the reader picks the art directly; off, one entry per card,
  // which is the `collapseKey` grouping the browse grid uses by the same rule.
  if (allPrintings) {
    return db
      .select({ ...browseColumns, printingCount: printingCountByBase })
      .from(cards)
      .where(matches)
      .orderBy(sql`(${fullName} ilike ${prefix}) desc`, cards.name, cards.id)
      .limit(limit);
  }

  const grouped = db
    .selectDistinctOn([collapseKey], { ...browseColumns, printingCount: printingCountByBase })
    .from(cards)
    .where(matches)
    .orderBy(collapseKey, ...canonicalFirst)
    .as("grouped");

  return db
    .select()
    .from(grouped)
    .orderBy(sql`(${grouped.name} ilike ${prefix}) desc`, grouped.name, grouped.id)
    .limit(limit);
}

/**
 * Every offered printing of each of the given cards, base printing first.
 * Retired promo printings are left out: this is the list the picker offers to
 * switch *to*, and a printing the site no longer hands out is not a choice.
 *
 * Two columns only — see `CardPrinting`. Ordering by columns it does not select
 * is fine; the database sorts on what it reads, not on what it returns.
 */
export async function getPrintingsForBases(baseIds: string[]): Promise<CardPrinting[]> {
  if (baseIds.length === 0) return [];
  return db
    .select({ id: cards.id, baseId: cards.baseId })
    .from(cards)
    .where(and(inArray(cards.baseId, baseIds), sql`not ${retiredPrinting}`))
    .orderBy(cards.baseId, sql`(${cards.id} = ${cards.baseId}) desc`, cards.id);
}

export async function getCardById(id: string): Promise<BrowseCard | null> {
  const [card] = await db
    .select({ ...browseColumns, printingCount: sql<number>`1::int` })
    .from(cards)
    .where(eq(cards.id, id))
    .limit(1);
  return card ?? null;
}

/**
 * How long anything derived from the card pool is reused before being read
 * again — the filter options and the unfiltered first page of the browser.
 *
 * They describe the *card pool*, which changes only when `sync-cards` runs —
 * measured in months, not requests. Six queries were being fired on every
 * `/cards` load and on every re-render of the editor's browse tab, which is
 * the tab you sit in while adding cards one after another. That burst is what
 * exhausted the connection pool in production. A new set appears within five
 * minutes of the sync without anyone doing anything.
 */
const CARD_POOL_TTL_MS = 5 * 60_000;

/**
 * Whether a read looks like filter options rather than something else.
 *
 * Every value here is a name — a set code, a domain, a type, a rarity — so an
 * all-digits entry is a count that has landed where a name belongs. That is
 * exactly what production served once, and the five-minute memo then held the
 * bad answer for five minutes on that instance, turning a momentary fault into
 * a sustained one.
 */
function looksLikeFilterOptions(options: FilterOptions): boolean {
  const names = [
    ...options.sets.map((set) => set.code),
    ...options.domains,
    ...options.types,
    ...options.rarities,
  ];
  if (names.length === 0) return false;
  return !names.some((name) => /^\d+$/.test(String(name)));
}

/**
 * Distinct filter values straight from the card pool, so a newly synced set
 * shows up without a code change. Ordered by the game's canonical sequences
 * rather than alphabetically.
 *
 * An implausible read is served anyway — a slightly wrong filter list beats a
 * 500 on the card browser — but never cached, so the next request corrects
 * itself, and reported so the next occurrence is a trace rather than a rumour.
 */
const filterOptionsMemo = memoize(CARD_POOL_TTL_MS, readFilterOptions, {
  cacheIf: (value) => {
    if (looksLikeFilterOptions(value)) return true;
    Sentry.captureMessage("getFilterOptions returned implausible values", {
      level: "error",
      extra: {
        sets: value.sets.map((set) => set.code),
        domains: value.domains,
        types: value.types,
        rarities: value.rarities,
      },
    });
    return false;
  },
});

export function getFilterOptions(): Promise<FilterOptions> {
  return filterOptionsMemo.get();
}

/**
 * Every filter list, in one statement rather than six.
 *
 * These used to be six concurrent queries in a `Promise.all`, and that fan-out
 * is what sized the connection pool: `max: 6` existed to cover exactly this, so
 * one cold card-browser load could take the whole pool and everything else on
 * that instance queued behind it. "It is memoised, so only a cold instance pays
 * it" is backwards — a burst spins up many cold instances at once, and cold is
 * the case that hung the site.
 *
 * The `kind` discriminator makes each row self-describing, which also retires
 * the crossed-result hazard here rather than merely making it loud: there are no
 * longer two concurrent reads that could come back attached to the wrong names.
 *
 * The champion classification folds into the trait rows as a label. That is what
 * removes the sixth query rather than merely batching it.
 */
async function readFilterOptions(): Promise<FilterOptions> {
  // Notes on the statement below, kept out of the SQL so the template stays
  // readable:
  //  - the set's printed name comes from the stored raw payload rather than a
  //    lookup table, so a newly synced set names itself. `min()` because the
  //    grouping needs an aggregate; every set has exactly one label, and the
  //    code stands in for a row whose payload has none. Riot's gallery nests it
  //    at `set.value.label`; its `set.label` is the field's caption, "Card
  //    Set", and reading that labelled every set "Card Set". Only the retired
  //    promo rows still carry Riftcodex's shape, and `offeredCard` leaves them
  //    out (checked against production, 23 October 2026).
  //  - every branch leaves tokens out, so no filter offers a value only a
  //    token carries. Filtered per branch rather than in a CTE to keep the
  //    statement's shape; it is still one statement.
  //  - a tag that names a champion is a champion tag, derived rather than listed
  //    so a new set's champions group themselves.
  //  - `champ` is aliased explicitly. The outer query has `cards` in scope too,
  //    and Drizzle renders `${column}` unqualified, so an unaliased `champion`
  //    is exactly the silent mis-binding that once 500'd every share preview.
  //  - the first branch fixes each column's type, hence the casts after it.
  const rows = await db.execute<{
    kind: string;
    value: string | null;
    label: string | null;
  }>(sql`
    select 'set'::text as kind,
           ${cards.setCode} as value,
           min(${cards.data}->'card'->'set'->'value'->>'label') as label
      from ${cards}
     where ${offeredCard}
     group by ${cards.setCode}
    union all
    select distinct 'domain'::text, d, null::text
      from ${cards}, unnest(${cards.domains}) as d
     where ${offeredCard}
    union all
    select distinct 'type'::text, ${cards.type}, null::text from ${cards} where ${offeredCard}
    union all
    select distinct 'rarity'::text, ${cards.rarity}, null::text from ${cards} where ${offeredCard}
    union all
    select distinct 'trait'::text, t,
           (case when exists (
              select 1 from ${cards} champ where champ.champion = t
            ) then 'champion' end)::text
      from ${cards}, unnest(${cards.tags}) as t
     where ${offeredCard}
  `);

  const sets: SetOption[] = [];
  const domains: string[] = [];
  const types: string[] = [];
  const rarities: string[] = [];
  const allTags: string[] = [];
  const champions = new Set<string>();

  for (const row of rows) {
    if (!row.value) continue;
    switch (row.kind) {
      case "set":
        sets.push({ code: row.value, label: row.label || row.value });
        break;
      case "domain":
        domains.push(row.value);
        break;
      case "type":
        types.push(row.value);
        break;
      case "rarity":
        rarities.push(row.value);
        break;
      case "trait":
        allTags.push(row.value);
        if (row.label === "champion") champions.add(row.value);
        break;
    }
  }

  const regions = new Set<string>(REGIONS);

  return {
    // By printed name, not by code: codes read as no order at all, and a
    // set's name is what anyone looks for. (The promo sets that used to
    // interleave through them are no longer offered.)
    sets: sets.sort((a, b) => a.label.localeCompare(b.label)),
    domains: sortByCanonical(domains, [...DOMAINS, COLORLESS]),
    types: sortByCanonical(types, CARD_TYPES),
    rarities: sortByCanonical(rarities, RARITIES),
    traits: {
      regions: allTags.filter((t) => regions.has(t)).sort(),
      traits: allTags.filter((t) => !regions.has(t) && !champions.has(t)).sort(),
      champions: allTags.filter((t) => champions.has(t)).sort(),
    },
  };
}

/**
 * Every canonical printing, for the bulk importer to match names against.
 *
 * Only base printings (`id = base_id`), because an import resolves a name to a
 * card and the base printing is what "the card" means here — alt arts are
 * chosen per copy afterwards. No tokens, so a pasted "Gold" comes back
 * unmatched rather than adding one; a token only ever groups with tokens
 * (`check:printings`), so no real card's base printing is lost this way. ~966 rows, small enough to match in memory,
 * which keeps the matching rules pure and testable in src/lib/import-list.ts.
 */
export async function getImportCatalog(): Promise<
  { id: string; name: string; type: string; champion: string | null }[]
> {
  return db
    .select({
      id: cards.id,
      name: cards.name,
      type: cards.type,
      // Needed to reconstruct "Champion - Title", how vendor lists spell these.
      champion: cards.champion,
    })
    .from(cards)
    .where(and(eq(cards.id, cards.baseId), offeredCard))
    .orderBy(cards.name);
}

/** Looks up several cards by id, for validating a confirmed import. */
export async function getCardsByIds(
  ids: string[],
): Promise<
  {
    id: string;
    name: string;
    type: string;
    supertype: string | null;
    setCode: string;
    baseId: string;
  }[]
> {
  if (ids.length === 0) return [];
  return db
    // `baseId` rides along so a caller can enforce the same-card rule without a
    // second read: a staged swap between two printings is only a printing
    // switch if both sides share a base, which is the same rule
    // `swapPrintingAction` applies one edit at a time.
    // `supertype` rides along for the same reason: the add paths refuse a
    // token (`isTokenCard`) without reading the rows again, and `setCode` so
    // they refuse a retired promo printing (`isRetiredPrinting`) the same way.
    // Deliberately not filtered here, so either one already in a cube can
    // still be removed.
    .select({
      id: cards.id,
      name: cards.name,
      type: cards.type,
      supertype: cards.supertype,
      setCode: cards.setCode,
      baseId: cards.baseId,
    })
    .from(cards)
    .where(inArray(cards.id, ids));
}

/**
 * Rows that are not cards to start a cube with: tokens, retired promo
 * printings, the basic runes, and the special-slot reprints.
 *
 * - **Tokens and retired promos** by the shared rule, `offeredCard`; tokens
 *   need both halves of `tokenCard`.
 * - **Basic runes** (`supertype = 'Basic'`) are resources, not picks.
 * - **The id shape** catches what is left: `VEN-R01` to `R06` (basic runes
 *   again) and `VEN-SP1` to `SP6` (champion reprints in a special slot, whose
 *   real printings are in other sets). An ordinary id is `SET-NNN`, optionally
 *   with an alt-art letter or a `-star` style suffix. Checked against
 *   production on 26 September 2026: those 19 rows, the tokens included, are
 *   every id that does not fit.
 *
 * Outer columns are qualified by hand; see database.md.
 */
const startingCard = sql`(
  ${offeredCard}
  and "cards"."supertype" is distinct from 'Basic'
  and "cards"."id" ~ '^[A-Z]+-[0-9]+[a-z]?(-[a-z]+)?$'
)`;

/**
 * A Showcase printing of a card whose real printing is in a different set:
 * `SFD-227` "Ahri, Inquisitive" reprints `OGN-119`. "One of each card from
 * SFD" should mean SFD's own cards, so these are left out. A
 * Showcase reprint *within* its own set needs no rule; the collapse already
 * prefers the real one. A reprint at an ordinary rarity (`VEN-168` Jinx) is
 * in that set's packs and stays.
 */
const crossSetShowcase = sql`("cards"."rarity" = 'Showcase' and exists (
  select 1 from ${cards} as base_card
   where base_card.id = "cards"."base_id" and base_card.set_code <> "cards"."set_code"
))`;

/** Everything the set starting point keeps from one set. */
function starterFilter(setCode?: string) {
  return and(
    setCode ? eq(cards.setCode, setCode) : undefined,
    startingCard,
    sql`not ${crossSetShowcase}`,
  );
}

/**
 * One of each card from a set, for the new-cube screen's set starting point.
 *
 * Collapsed by the browser's own rule (`collapseKey`, `canonicalFirst`), so a
 * promo treatment spelled into the name ("(Metal)", "(GG EZ)") and an alt art
 * are one card, represented by its plainest printing. That makes this the third
 * query that collapses printings, deliberately; see printings.md. Only `id` and
 * `type` come back, because the caller files each card by type and nothing
 * else.
 */
export async function getSetStarterCards(
  setCode: string,
): Promise<{ id: string; type: string }[]> {
  if (typeof setCode !== "string" || setCode.length === 0) return [];
  return db
    .selectDistinctOn([collapseKey], { id: cards.id, type: cards.type })
    .from(cards)
    .where(starterFilter(setCode))
    .orderBy(collapseKey, ...canonicalFirst);
}

/** A card as its page URL and title need it. */
export interface CardIdentity {
  /** The collapsed identity key, which is what the popularity snapshot uses. */
  key: string;
  /** The representative printing, for `popularityForCards` and for art. */
  id: string;
  name: string;
  type: string;
  champion: string | null;
}

/**
 * One row per card, with just enough to build its page URL and title.
 *
 * Slugs are lossy — apostrophes and accents fold away — so `/cards/unit/kaisa`
 * cannot be turned back into a name. The only honest resolution is forward:
 * build the path for every card once and look the request up in the result.
 * That needs the whole pool, which is why this is memoised on the card-pool TTL
 * like the filter options; it is five columns over about 1,300 rows.
 *
 * Collapsed by the same rule as the browser, so a treatment printing does not
 * get a second identity, and the representative is the plainest printing — the
 * name on the page is "Nine-Tailed Fox", never "Nine-Tailed Fox (Metal)". This
 * and `readRepresentativeCardsByKeys` below are the fifth and sixth queries
 * collapsing printings; see printings.md.
 */
const identitiesMemo = memoize(
  CARD_POOL_TTL_MS,
  // Shared across instances for Supabase egress (see `getCardPool`). An hour,
  // not the pool's six: a card synced in has no page until this refreshes, and
  // a crawler that meets the 404 meanwhile is told the card does not exist.
  sharedCache(
    async (): Promise<CardIdentity[]> =>
      db
        .selectDistinctOn([collapseKey], {
          key: sql<string>`${collapseKey}`.as("collapse_key"),
          id: cards.id,
          name: cards.name,
          type: cards.type,
          champion: cards.champion,
        })
        .from(cards)
        .where(offeredCard)
        .orderBy(collapseKey, ...canonicalFirst),
    ["card-identities", "v1"],
    { revalidate: 60 * 60, tags: ["card-pool"] },
  ),
);

export function getCardIdentities(): Promise<CardIdentity[]> {
  return identitiesMemo.get();
}

/**
 * Every card row, indexed, for hydrating a cube's card list and a card page's
 * pairing rows. See `getCardPool`. Shared between requests: never mutate.
 */
export interface CardPool {
  byId: ReadonlyMap<string, BrowseCard>;
  /** Position in the pool's order, which is the order a cube's cards come in. */
  order: ReadonlyMap<string, number>;
  /**
   * The representative printing of each offered card, by collapse key: the
   * row `readRepresentativeCardsByKeys` would pick. See `pickRepresentatives`.
   */
  representativeByKey: ReadonlyMap<string, BrowseCard>;
}

/**
 * Every card row, whatever its status, with `printingCount` worked out.
 *
 * **This is what a cube page reads its card details from**, instead of joining
 * `cards` per request. That join was the largest line in the project's
 * Supabase egress, about half of it: every view of a 400-card cube shipped
 * 400 full rows of rules text and image URLs from the database, when the
 * card pool changes only when `sync-cards` runs. Now a cube page queries
 * `cube_cards` alone and looks the rest up here.
 *
 * - **Unfiltered on purpose.** It backs a by-id read, and a token or retired
 *   promo already sitting in a cube must still be drawn (card-browser.md).
 * - `printingCount` counts offered printings only, matching what the picker
 *   lists (`getPrintings`): a badge counting a retired promo would promise a
 *   printing nobody can pick. It binds `retiredSetCode` like everything else.
 * - Ordered by set and collector number, which is the order `getCubeCards`
 *   has always returned. Callers sort by `order`, never by comparing strings
 *   in JS, whose collation is not Postgres's.
 * - **Shared across instances per six-hour period** (`sharedCache`), then
 *   memoised in-process on the card-pool TTL. A production sync reaches cube
 *   pages within about six and a half hours, and a card synced in since is
 *   read directly by `getCubeCards`, so it never goes missing. About 1.2 MB as
 *   JSON against the cache's 2 MB limit; `warnAboveBytes` reports before a few
 *   more sets tip it over, at which point it would stop being cached, silently.
 *
 * **Keyed by period and written ahead by a cron, never refreshed in place**,
 * the way card popularity is (discovery.ts). Cube pages read the pool under
 * `loading.tsx` and card pages under `<Suspense>`, where a stale entry's
 * background refresh is frozen with the function and fails (src/db/cache.ts).
 * When this entry simply expired every six hours, production logged two or
 * three failed refreshes each time, as `CONNECT_TIMEOUT`, `EAUTHTIMEOUT`,
 * `write ETIMEDOUT` and `statement timeout`, with the database idle and
 * Supavisor waiting on the frozen client mid-handshake. Now
 * `/api/cron/card-pool` (vercel.json) writes the next period's entry
 * `CARD_POOL_WARM_LEAD_MS` before it begins, from a route handler, and the
 * entry outlives its period (`CARD_POOL_SHARED_REVALIDATE_S`), so it is never
 * stale while in use. Without the cron (locally, a preview, a missed run) the
 * first request of the period reads it in the foreground: correct, just
 * slower once.
 */
const CARD_POOL_PERIOD_MS = 6 * 60 * 60_000;
export const CARD_POOL_WARM_LEAD_MS = 15 * 60_000;
export const CARD_POOL_SHARED_REVALIDATE_S = 12 * 60 * 60;

/** The six-hour period `ms` falls in, counted from the epoch (UTC 00/06/12/18). */
export function cardPoolPeriodAt(ms: number): number {
  return Math.floor(ms / CARD_POOL_PERIOD_MS);
}

async function readCardPool(period: number): Promise<BrowseCard[]> {
  // One line per real read, so the logs show how often the pool comes from the
  // database rather than the shared cache; docs/monitoring.md has the rate.
  console.info(`card pool: reading every card row from the database (period ${period})`);
  try {
    const rows = await db
      .select({
        ...browseColumns,
        printingCount: sql<number>`(count(*) filter (where not ${retiredSetCode(cards.setCode)})
          over (partition by ${cards.baseId}))::int`,
      })
      .from(cards)
      .orderBy(cards.setCode, sql`length(${cards.collectorNo})`, cards.collectorNo, cards.id);
    return rows as BrowseCard[];
  } catch (error) {
    // Next swallows a failed shared-cache refresh, so report it here.
    Sentry.captureException(error);
    throw error;
  }
}

const readSharedCardPool = sharedCache(
  // The period is only a key: every period reads the same rows.
  (period: number) => readCardPool(period),
  // The cache can outlive a deploy; a change to the columns must not be
  // served rows of the old shape.
  ["card-pool", Object.keys(browseColumns).join(","), "v2"],
  {
    revalidate: CARD_POOL_SHARED_REVALIDATE_S,
    tags: ["card-pool"],
    warnAboveBytes: 1_500_000,
  },
);

/** Mirrors the first term of `canonicalFirst`: a name ending in a treatment. */
const TREATMENT_SUFFIX = /\([^()]*\)\s*$/;

/**
 * `distinct on (collapseKey) … where offeredCard order by canonicalFirst`,
 * over the pool in JS. The pool arrives sorted by `canonicalFirst`'s last four
 * terms in Postgres's own collation, so a row replaces the kept one only when
 * it ranks strictly better on the first two; ties go to the earlier row, as
 * `distinct on` gives them. No strings are compared here, which is what keeps
 * it from drifting from the SQL (`check:pool` asserts the two agree).
 */
function pickRepresentatives(rows: readonly BrowseCard[]): Map<string, BrowseCard> {
  const best = new Map<string, { row: BrowseCard; rank: number }>();
  for (const row of rows) {
    if (!isOfferedCard(row)) continue;
    const rank = (TREATMENT_SUFFIX.test(row.name) ? 2 : 0) + (row.rarity === "Showcase" ? 1 : 0);
    const key = collapseIdentityKey(row);
    const kept = best.get(key);
    if (!kept || rank < kept.rank) best.set(key, { row, rank });
  }
  return new Map([...best].map(([key, { row }]) => [key, row]));
}

/**
 * The indexed pool, kept in-process for `CARD_POOL_TTL_MS` while its period is
 * current and not at all once it turns, so the next call asks for the new
 * period's shared entry. A failed read serves the last good pool rather than
 * failing every cube page: card rows hours old are still the right rows.
 */
const cardPoolMemo = memoize(
  CARD_POOL_TTL_MS,
  async (): Promise<{ period: number; pool: CardPool }> => {
    const period = cardPoolPeriodAt(Date.now());
    const rows = await readSharedCardPool(period);
    return {
      period,
      pool: {
        byId: new Map(rows.map((row) => [row.id, row])),
        order: new Map(rows.map((row, index) => [row.id, index])),
        representativeByKey: pickRepresentatives(rows),
      },
    };
  },
  {
    ttlFor: (value) =>
      value.period === cardPoolPeriodAt(Date.now()) ? CARD_POOL_TTL_MS : 0,
    onStaleError: (error) => {
      Sentry.captureException(error);
      console.error("card pool refresh failed; serving the previous pool", error);
    },
  },
);

export async function getCardPool(): Promise<CardPool> {
  return (await cardPoolMemo.get()).pool;
}

/**
 * Write the shared entry for the period starting within
 * `CARD_POOL_WARM_LEAD_MS` of now, so pages never have to. Called by the cron
 * route; returns the period written. Memoised for a minute so a retried or
 * doubled cron call costs one read at most.
 */
const cardPoolWarmMemo = memoize(60_000, async () => {
  const period = cardPoolPeriodAt(Date.now() + CARD_POOL_WARM_LEAD_MS);
  await readSharedCardPool(period);
  return period;
});

export function warmCardPool(): Promise<number> {
  return cardPoolWarmMemo.get();
}

/**
 * The representative printing of each of the given cards, in the order given,
 * from the shared pool. **This is what a card page's pairing rows read.** It
 * was a query per render, about 7,350 a day of 25 full rows each, and the
 * largest line in Supabase egress once cube pages moved onto the pool. A key
 * the pool does not hold (a card synced in since it filled) is read directly.
 */
export async function getRepresentativeCards(keys: string[]): Promise<BrowseCard[]> {
  if (keys.length === 0) return [];
  const pool = await getCardPool();
  const missing = keys.filter((key) => !pool.representativeByKey.has(key));
  const fetched = new Map(
    (await readRepresentativeCardsByKeys(missing)).map((card) => [
      collapseIdentityKey(card),
      card,
    ]),
  );
  return keys.flatMap((key) => {
    const card = pool.representativeByKey.get(key) ?? fetched.get(key);
    return card ? [card] : [];
  });
}

/**
 * Cards by id with the same columns as the pool, read directly. For the cards
 * a cube holds that the cached pool predates: a sync added them after it
 * filled. Few rows, so the correlated count is affordable here.
 */
export async function getBrowseCardsByIds(ids: string[]): Promise<BrowseCard[]> {
  if (ids.length === 0) return [];
  const rows = await db
    .select({
      ...browseColumns,
      // `retiredSetCode` over `alt.set_code`, because `retiredPrinting` is
      // qualified as "cards" and would bind to the outer row (database.md).
      printingCount: sql<number>`(
        select count(*)::int from ${cards} alt
         where alt.base_id = ${cards.baseId}
           and not ${retiredSetCode(sql`alt.set_code`)}
      )`,
    })
    .from(cards)
    .where(inArray(cards.id, ids))
    .orderBy(cards.setCode, sql`length(${cards.collectorNo})`, cards.collectorNo, cards.id);
  return rows as BrowseCard[];
}

/**
 * The representative printing of each of the given cards, as full browse cards.
 *
 * Full rather than narrow because a card page's rows open the card's detail
 * box, which shows rules text, full art and every stat; a second request on
 * click would put a spinner in the one place the reader is already waiting.
 * At most twenty-five rows, so the width is affordable. A query rather than a
 * second pass over `getCardIdentities`, whose five columns cannot draw a card.
 * `printingCount` is computed before the collapse, as the browser does.
 *
 * **Read directly only as `getRepresentativeCards`' fallback**, for keys the
 * shared pool predates, and by `check:pool` to prove the pool's pick matches.
 */
export async function readRepresentativeCardsByKeys(keys: string[]): Promise<BrowseCard[]> {
  if (keys.length === 0) return [];
  return db
    .selectDistinctOn([collapseKey], { ...browseColumns, printingCount: printingCountByBase })
    .from(cards)
    .where(and(inArray(collapseKey, keys), offeredCard))
    .orderBy(collapseKey, ...canonicalFirst);
}

/**
 * A set is offered as a starting point only when its starter list is at least
 * this long. Derived from the data rather than a list of codes, so a new set
 * appears on its own. Measured on production, 26 September 2026: the four main
 * sets give 176 to 288 cards, while the promo, judge and starter sets give 101
 * (OPP), 24, 12 and 3, and "one of each" from those is not a cube. 150 sits in
 * the gap with room on both sides; 100 would have let OPP in by one card.
 */
export const STARTER_SET_MIN_CARDS = 150;

export interface StarterSet {
  code: string;
  label: string;
  cards: number;
}

/**
 * Sets worth starting a cube from, with how many cards each would give.
 *
 * One grouped statement, memoised on the card-pool TTL for the same reason as
 * the filter options: it describes the pool, which changes only when
 * `sync-cards` runs. Labels come from the filter options, which are memoised
 * already, so a warm instance answers this without a query.
 */
const starterSetsMemo = memoize(CARD_POOL_TTL_MS, readStarterSets);

export function getStarterSets(): Promise<StarterSet[]> {
  return starterSetsMemo.get();
}

async function readStarterSets(): Promise<StarterSet[]> {
  const [counts, options] = await Promise.all([
    db
      .select({ code: cards.setCode, cards: countDistinct(collapseKey) })
      .from(cards)
      .where(starterFilter())
      .groupBy(cards.setCode),
    getFilterOptions(),
  ]);

  const sizes = new Map(counts.map((row) => [row.code, Number(row.cards)]));
  // Filter options are already ordered by printed name.
  return options.sets.flatMap((set) => {
    const size = sizes.get(set.code) ?? 0;
    return size >= STARTER_SET_MIN_CARDS ? [{ code: set.code, label: set.label, cards: size }] : [];
  });
}
