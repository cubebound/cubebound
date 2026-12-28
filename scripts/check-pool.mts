/**
 * Guards the two fixes that ended the outage of 16 August 2026.
 *
 * Adding cards quickly from the editor's browse tab took the whole site down.
 * The database stayed healthy — `/explore` answered in 240ms — but every
 * connection was held by a `/cards` request, so unrelated routes queued for one
 * with no deadline. Two causes: `getFilterOptions` fired six concurrent queries
 * on every card-browser load — against a pool of six — and the pool was
 * unbounded with no idle timeout, so each frozen Vercel instance sat on up to
 * ten connections forever. That read is a single statement now; the memo still
 * has to exist, because a burst spins up cold instances that each pay it.
 *
 * **This replaces a load test, deliberately.** The first version fired 40
 * concurrent requests at `/cards`, and it worked — until it didn't: it drove
 * the shared dev Supabase project into statement timeouts, so a standalone
 * `select 1` took seconds, `check:browse-grid` failed immediately afterwards,
 * and the check reported an outage that was its own doing. A gate step that
 * breaks the next gate step is worse than no gate step. It also measured the
 * database's capacity as much as the code's behaviour, which is not what needs
 * guarding: the regression to prevent is someone removing the pool bounds or
 * the memo, and both of those are checkable directly and deterministically.
 *
 * Needs a database for the memo assertions, but issues fourteen reads, not 240.
 *
 *   npm run check:pool
 */
import { readdirSync, readFileSync } from "node:fs";

import {
  CARD_POOL_SHARED_REVALIDATE_S,
  CARD_POOL_WARM_LEAD_MS,
  cardPoolPeriodAt,
  getCardIdentities,
  getCardPool,
  getFilterOptions,
  readRepresentativeCardsByKeys,
  searchCards,
} from "../src/db/queries/cards";
import { sql } from "drizzle-orm";

import { db } from "../src/db";
import {
  draftCardsFromPool,
  lateDraftCardIds,
  readDraftCardsByIds,
} from "../src/db/queries/drafts";
import { collapseIdentityKey } from "../src/lib/card-ids";
import { statsFromPicks } from "../src/lib/draft/pick-quality";
import { memoize } from "../src/lib/memo";
import {
  getCardPopularity,
  getPickStats,
  POPULARITY_SHARED_REVALIDATE_S,
  POPULARITY_WARM_LEAD_MS,
  popularityPeriodAt,
  resetCardPopularityMemo,
  resetPickStatsMemo,
} from "../src/db/queries/discovery";

const failures: string[] = [];
const expect = (ok: boolean, message: string) => {
  if (!ok) failures.push(message);
};

try {
  // ---- the pool is bounded and releases what it takes -------------------
  // Read as source rather than imported: importing `db` opens a connection,
  // and the options are not exposed on the client afterwards.
  const source = readFileSync("src/db/index.ts", "utf8");

  expect(
    /\bmax:\s*\d+/.test(source),
    "src/db/index.ts must set an explicit `max` — postgres-js defaults to 10 " +
      "per instance, and every Vercel instance builds its own pool",
  );
  expect(
    /\bidle_timeout:\s*\d+/.test(source),
    "src/db/index.ts must set `idle_timeout` — without it a frozen serverless " +
      "instance holds its connections forever, which is what exhausted the pool",
  );
  expect(
    /\bconnect_timeout:\s*\d+/.test(source),
    "src/db/index.ts must set `connect_timeout` — otherwise exhaustion is an " +
      "indefinite hang instead of a fast error with a digest in Sentry",
  );

  const max = Number(/\bmax:\s*(\d+)/.exec(source)?.[1] ?? 0);
  expect(
    max > 0 && max <= 10,
    `pool max is ${max}: it must be small enough that many instances cannot ` +
      `exhaust the transaction pooler between them`,
  );
  // Pages deliberately run independent queries in `Promise.all`; a pool of one
  // would serialise them and undo the page-speed work.
  expect(max >= 4, `pool max is ${max}, too small for the widest Promise.all fan-out`);

  // ---- the hot paths are memoised --------------------------------------
  // Timing, not counting: a second call that still hits the network takes tens
  // of milliseconds, a memo hit takes under one. The gap is three orders of
  // magnitude, so this needs no instrumentation and cannot be flaky.
  const firstOptions = Date.now();
  await getFilterOptions();
  const optionsCold = Date.now() - firstOptions;

  const secondOptions = Date.now();
  await getFilterOptions();
  const optionsWarm = Date.now() - secondOptions;

  expect(
    optionsWarm < 5,
    `getFilterOptions took ${optionsWarm}ms on a second call (first ${optionsCold}ms) ` +
      `— it must be memoised; it reads the whole card pool and ran on every card-browser load`,
  );

  const firstPage = Date.now();
  await searchCards({});
  const pageCold = Date.now() - firstPage;

  const secondPage = Date.now();
  await searchCards({});
  const pageWarm = Date.now() - secondPage;

  expect(
    pageWarm < 5,
    `the unfiltered card page took ${pageWarm}ms on a second call (first ${pageCold}ms) ` +
      `— the default view must be memoised`,
  );

  // ...but only the default view, or a crafted querystring could grow the map
  // without bound. **The same filters twice**, deliberately: two *different*
  // ones both miss whatever the caching rule is, so they cannot tell a scoped
  // memo from one that caches everything — a mutation doing exactly that
  // passed until this repeated a single query.
  const sameFilter = { q: `pool-check-${Date.now()}` };
  const filtered = Date.now();
  await searchCards(sameFilter);
  const filteredFirst = Date.now() - filtered;
  const filteredAgain = Date.now();
  await searchCards(sameFilter);
  const filteredSecond = Date.now() - filteredAgain;
  expect(
    filteredSecond >= 5,
    `the same filtered search returned in ${filteredSecond}ms on its second call ` +
      `(first ${filteredFirst}ms) — filtered searches must NOT be cached, or the ` +
      `memo grows without bound on attacker-controlled keys`,
  );

  // ---- the popularity snapshot is memoised, and shared while in flight --
  // This one reads *every* qualifying cube and every card in it, so it is the
  // most expensive read on the site and the one it would hurt most to repeat.
  const firstPopularity = Date.now();
  await getCardPopularity();
  const popularityCold = Date.now() - firstPopularity;

  const secondPopularity = Date.now();
  await getCardPopularity();
  const popularityWarm = Date.now() - secondPopularity;

  expect(
    popularityWarm < 5,
    `getCardPopularity took ${popularityWarm}ms on a second call (first ` +
      `${popularityCold}ms) — it must be memoised; it scans every cube on the site`,
  );

  // **Coalescing, which the TTL alone does not give.** A TTL only deduplicates
  // calls arriving after the first has finished; concurrent ones each miss and
  // each fire their own whole-table read. That burst — the editor's browse tab,
  // one render per card added, against a pool of six — is what took the site
  // down in August. Asserted by identity rather than by timing: six separate
  // reads would build six distinct snapshots, one shared read returns one
  // object six times, and nothing about that is flaky.
  resetCardPopularityMemo();
  const concurrent = await Promise.all(
    Array.from({ length: 6 }, () => getCardPopularity()),
  );
  expect(
    concurrent.every((snapshot) => snapshot === concurrent[0]),
    "six concurrent getCardPopularity() calls from cold returned more than one " +
      "snapshot object — the in-flight promise must be shared, or a cold instance " +
      "fires the whole-table read once per request in flight",
  );

  // ---- the pick stats: memoised, shared in flight, and right -------------
  // Read at a draft start and on a Draftmancer download, over every human pick
  // on the site, so it gets the popularity read's treatment. A null means the
  // read failed and a draft would quietly rate by rarity: a failure here.
  resetPickStatsMemo();
  const statsCalls = await Promise.all(Array.from({ length: 6 }, () => getPickStats()));
  expect(statsCalls[0] !== null, "getPickStats() returned null: its read failed (see the error above)");
  expect(
    statsCalls.every((h) => h === statsCalls[0]),
    "six concurrent getPickStats() calls from cold returned more than one object: " +
      "the in-flight read must be shared",
  );
  const warmStart = Date.now();
  await getPickStats();
  expect(Date.now() - warmStart < 5, "getPickStats must be memoised");
  const stats = statsCalls[0];
  if (stats) {
    expect(
      stats.cards.every(
        (c) =>
          typeof c.picks === "number" &&
          typeof c.scoreSum === "number" &&
          Number.isFinite(c.scoreSum) &&
          typeof c.drafters === "number",
      ),
      "pick stats must decode as numbers, or the arithmetic concatenates strings",
    );
    expect(
      stats.cards.every((row) => /.\|[A-Z][a-z]+$/.test(row.key)),
      "pick stats keys must read `name|Type`, the collapse key pick-quality.ts looks up",
    );

    // The SQL aggregate against its TypeScript twin, on every real human pick.
    // The filters are restated here on purpose, as check:printings restates
    // the token rule: an independent copy is what catches the reader drifting.
    const raw = await db.execute<{
      name: string;
      type: string;
      pack_size: number;
      pick_number: number;
      drafter_id: string;
    }>(sql`
      select c.name, c.type, jsonb_array_length(d.packs->0->0)::int as pack_size,
             p.pick_number, d.drafter_id::text as drafter_id
        from draft_picks p
        join drafts d on d.id = p.draft_id and p.seat = d.human_seat
        join cards c on c.id = p.card_id
        join cubes cu on cu.id = d.cube_id
        join users o on o.id = cu.owner_id
        join users dr on dr.id = d.drafter_id
       where cu.hidden_at is null and o.suspended_at is null and dr.suspended_at is null
         and c.type not in ('Legend', 'Battlefield')`);
    const reference = statsFromPicks(
      [...raw].map((r) => ({
        key: collapseIdentityKey(r),
        packSize: Number(r.pack_size),
        pickNumber: Number(r.pick_number),
        drafterId: r.drafter_id,
      })),
    );
    const byKey = new Map(stats.cards.map((c) => [c.key, c]));
    const disagree = reference.cards.filter((ref) => {
      const got = byKey.get(ref.key);
      return (
        !got ||
        got.picks !== ref.picks ||
        got.drafters !== ref.drafters ||
        Math.abs(got.scoreSum - ref.scoreSum) > 1e-9
      );
    });
    expect(
      disagree.length === 0 && reference.cards.length === stats.cards.length,
      `readPickStats disagrees with statsFromPicks on ${disagree.length} card(s) ` +
        `(${stats.cards.length} rows against ${reference.cards.length}): first ${JSON.stringify(disagree[0])}`,
    );
  }

  // ---- a stale shared snapshot is held briefly, not refused --------------
  // Refusing it sent every request back to the shared layer, and each started
  // its own database read until the refresh landed: ~85 reads a day in
  // production against the 24 the hour promises. Pure: a counting reader and a
  // stubbed clock, no database.
  {
    const realNow = Date.now;
    let now = 1_000_000;
    Date.now = () => now;
    try {
      let reads = 0;
      const memo = memoize(5 * 60_000, async () => ++reads, { ttlFor: () => 30_000 });
      await memo.get();
      now += 20_000;
      await memo.get();
      expect(reads === 1, `a value with ttlFor 30s was re-read after 20s (${reads} reads)`);
      now += 15_000;
      await memo.get();
      expect(reads === 2, `a value with ttlFor 30s was not re-read after 35s (${reads} reads)`);
    } finally {
      Date.now = realNow;
    }
  }
  const popularitySource = readFileSync("src/db/queries/discovery.ts", "utf8");
  expect(
    !/cacheIf:\s*\(value\)\s*=>\s*Date\.now\(\)\s*-\s*value\.readAt/.test(popularitySource) &&
      /ttlFor:[\s\S]{0,200}value\.period\s*===\s*popularityPeriodAt\(Date\.now\(\)\)/.test(
        popularitySource,
      ),
    "popularityMemo must keep a snapshot only while its hour is current, via ttlFor on " +
      "value.period: a page under Suspense cannot refresh a stale shared entry (src/db/cache.ts)",
  );

  // ---- popularity is written ahead of its hour by a cron -----------------
  // A stale shared entry read under Suspense never refreshes: its background
  // read is frozen and fails, so the read ran 4-6 times an hour. Entries are
  // keyed by hour and the cron writes the next one before the hour turns.
  {
    const hour = 60 * 60_000;
    const base = 500_000 * hour;
    const warmTarget = (minute: number) =>
      popularityPeriodAt(base + minute * 60_000 + POPULARITY_WARM_LEAD_MS);
    expect(
      warmTarget(50) === popularityPeriodAt(base) + 1 &&
        warmTarget(30) === popularityPeriodAt(base),
      "the warm at :50 must target the next hour and a call at :30 the current one",
    );
    expect(
      POPULARITY_SHARED_REVALIDATE_S * 1000 > hour + POPULARITY_WARM_LEAD_MS,
      "a popularity shared entry must outlive its hour plus the warm lead, or it goes " +
        "stale in use and pages start background refreshes that never land",
    );
    const route = readFileSync("src/app/api/cron/card-popularity/route.ts", "utf8");
    expect(
      /export const dynamic\s*=\s*"force-dynamic"/.test(route) &&
        /warmCardPopularity\(/.test(route),
      "the cron route must be force-dynamic and call warmCardPopularity()",
    );
    const vercel = JSON.parse(readFileSync("vercel.json", "utf8")) as {
      crons?: { path: string; schedule: string }[];
    };
    const cron = vercel.crons?.find((c) => c.path === "/api/cron/card-popularity");
    const minute = cron ? Number(cron.schedule.split(" ")[0]) : NaN;
    expect(
      cron !== undefined &&
        /^\d+ \* \* \* \*$/.test(cron.schedule) &&
        minute * 60_000 + POPULARITY_WARM_LEAD_MS >= hour,
      `vercel.json must run /api/cron/card-popularity hourly at a minute that, plus the ` +
        `warm lead, crosses the hour (got ${JSON.stringify(cron)})`,
    );
  }

  // ---- the card pool is written ahead of its period by a cron ------------
  // Same failure as popularity: cube pages read the pool under loading.tsx
  // and card pages under Suspense, so an entry that expired in place logged
  // two or three frozen, failed refreshes every six hours.
  {
    const period = 6 * 60 * 60_000;
    const base = 50_000 * period;
    const vercel = JSON.parse(readFileSync("vercel.json", "utf8")) as {
      crons?: { path: string; schedule: string }[];
    };
    const cron = vercel.crons?.find((c) => c.path === "/api/cron/card-pool");
    const match = cron?.schedule.match(/^(\d+) ([\d,]+) \* \* \*$/);
    const minute = match ? Number(match[1]) : NaN;
    const hours = match ? match[2].split(",").map(Number) : [];
    // Each run must target the period after the one it runs in, and every
    // period must have a run in the hour before it starts.
    const targets = hours.map((hour) =>
      cardPoolPeriodAt(base + hour * 60 * 60_000 + minute * 60_000 + CARD_POOL_WARM_LEAD_MS),
    );
    expect(
      cron !== undefined &&
        hours.length === 4 &&
        hours.every((hour, i) => targets[i] === cardPoolPeriodAt(base + hour * 60 * 60_000) + 1) &&
        [0, 6, 12, 18].every((start) => hours.includes((start + 23) % 24)),
      "vercel.json must run /api/cron/card-pool once in the last hour of each six-hour " +
        `period, at a minute that plus the warm lead crosses into the next (got ${JSON.stringify(cron)})`,
    );
    expect(
      CARD_POOL_SHARED_REVALIDATE_S * 1000 > period + CARD_POOL_WARM_LEAD_MS,
      "a card-pool shared entry must outlive its period plus the warm lead, or it goes " +
        "stale in use and pages start background refreshes that never land",
    );
    const route = readFileSync("src/app/api/cron/card-pool/route.ts", "utf8");
    expect(
      /export const dynamic\s*=\s*"force-dynamic"/.test(route) && /warmCardPool\(/.test(route),
      "the card-pool cron route must be force-dynamic and call warmCardPool()",
    );
    expect(
      /ttlFor:[\s\S]{0,200}value\.period\s*===\s*cardPoolPeriodAt\(Date\.now\(\)\)/.test(
        readFileSync("src/db/queries/cards.ts", "utf8"),
      ),
      "cardPoolMemo must keep a pool only while its period is current, via ttlFor on value.period",
    );
  }

  // ---- arrays still decode without the driver's type lookup -------------
  // `fetch_types: false` (src/db/index.ts) means a raw `sql` array arrives as a
  // literal string. `summarise` would then iterate characters, and every key in
  // the snapshot would be one letter: nothing throws, every percentage is
  // wrong. A decoded key always reads `name|Type`. Uses the snapshot and the
  // page already read above, so this costs no query.
  expect(
    /\bfetch_types:\s*false\b/.test(source),
    "src/db/index.ts must set `fetch_types: false`: postgres-js otherwise reads the " +
      "pg_type catalog on every new connection, which was a tenth of Supabase egress",
  );
  const keys = [...concurrent[0].byKey.keys()];
  expect(
    keys.length > 0 && keys.every((key) => /.\|[A-Z][a-z]+$/.test(key)),
    `popularity keys are not \`name|Type\` (first: ${JSON.stringify(keys.slice(0, 3))}): ` +
      "readCubeCardSets' array_agg is not being decoded; it needs .mapWith(<an array column>)",
  );
  const page = await searchCards({});
  expect(
    page.cards.length > 0 && page.cards.every((card) => Array.isArray(card.domains)),
    "card.domains came back as something other than an array: Drizzle's array columns " +
      "must still decode with fetch_types off",
  );

  // ---- the big reads are shared across instances ------------------------
  // In-process memos alone cost every cold Vercel instance its own whole-table
  // read, which took the project over its Supabase egress quota in November
  // 2026. These two were most of it.
  const discoverySource = readFileSync("src/db/queries/discovery.ts", "utf8");
  expect(
    /sharedCache\([\s\S]{0,400}readCubeCardSets\(\)/.test(discoverySource),
    "readCubeCardSets must be read through sharedCache (src/db/cache.ts)",
  );
  expect(
    /sharedCache\([\s\S]{0,250}readPickStats\(\)/.test(discoverySource) &&
      /ttlFor:[\s\S]{0,200}PICK_STATS_STALE_RETRY_MS/.test(discoverySource),
    "readPickStats must be read through sharedCache, with its memo holding a stale " +
      "value for PICK_STATS_STALE_RETRY_MS via ttlFor",
  );

  // ---- a bad read is never cached --------------------------------------
  // Production once served a rarity filter whose only option was "966" — the
  // card count, which the count query aliased `value`, exactly the shape the
  // rarity query returns. Nothing threw, and the five-minute memo then held the
  // wrong answer. The alias is now `total`, so the two can no longer be
  // confused; this asserts the second half, that an implausible read is not
  // cached even if one somehow arrives.
  const cardsSource = readFileSync("src/db/queries/cards.ts", "utf8");
  expect(
    /select\(\{\s*total:/.test(cardsSource),
    "the count must be aliased `total`, not `value` — sharing a shape with the " +
      "filter-option queries is what made a crossed result undetectable",
  );
  expect(
    !/select\(\{ value: grouped/.test(cardsSource),
    "the old ambiguous `value` alias is back on the count query",
  );
  // The card-pool memos share their in-flight read through `memoize`, which
  // the popularity assertion above exercises. A hand-rolled `{ at, value }`
  // memo would quietly lose that, so none may come back.
  for (const [file, source] of [
    ["src/db/queries/cards.ts", cardsSource],
    ["src/db/queries/discovery.ts", readFileSync("src/db/queries/discovery.ts", "utf8")],
  ] as const) {
    expect(
      !/:\s*\{\s*at:\s*number;\s*value:/.test(source),
      `${file} holds a hand-rolled { at, value } memo: use memoize() from ` +
        `src/lib/memo.ts, which shares a read that is still in flight`,
    );
  }
  expect(
    /sharedCache\([\s\S]{0,200}readCardPool\(period\)/.test(cardsSource),
    "the card pool must be read through sharedCache (src/db/cache.ts): getCubeCards " +
      "hydrates from it, and per-instance reads of it were half of Supabase egress",
  );
  // `unstable_cache` keys on the callback's source text, which differs per
  // bundle, so without a fixed toString a cron's write is never a page's hit.
  expect(
    /\.toString\s*=\s*\(\)\s*=>\s*"sharedCache"/.test(
      readFileSync("src/db/cache.ts", "utf8").replace(/\/\/.*$/gm, ""),
    ),
    "sharedCache must give its unstable_cache callback a fixed toString, or entries a " +
      "cron route writes are keyed differently from the ones pages read",
  );
  // An action's `revalidatePath(p)` expires every shared entry read while the
  // action re-renders (and, through a redirect, while its target renders),
  // because each entry carries the route's `_N_T_` path tags. Every cube-editor
  // save was re-reading the ~1.2 MB card pool and the popularity sets from the
  // database that way. Actions re-render with `refresh()`, the auth, settings
  // and moderation actions included: their `revalidatePath("/", "layout")` was
  // the cause of the off-cron card-pool reads after every username claim and
  // sign-out. The whole of `src/` is scanned, not just files named
  // `actions.ts`, so a call in a module this list never knew about still fails.
  const stripComments = (source: string) =>
    source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  const sourceFiles = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) return sourceFiles(path);
      return /\.(ts|tsx)$/.test(entry.name) ? [path] : [];
    });
  for (const file of sourceFiles("src")) {
    const calls = stripComments(readFileSync(file, "utf8")).match(/revalidatePath\([^)]*\)/g) ?? [];
    for (const call of calls) {
      expect(
        false,
        `${file} calls ${call}: an action re-renders with refresh() from next/cache, ` +
          `because a revalidatePath tag expires every shared-cache entry, the card pool ` +
          `included, and the next reader fetches it from the database. That holds for ` +
          `revalidatePath("/", "layout") too. See docs/page-speed.md`,
      );
    }
  }
  const authActions = stripComments(readFileSync("src/app/auth/actions.ts", "utf8"));
  const authUiBody = /function revalidateAuthUi\([^)]*\)[^{]*\{([\s\S]*?)\n\}/.exec(authActions)?.[1];
  expect(
    authUiBody !== undefined && /\brefresh\(\)/.test(authUiBody),
    "revalidateAuthUi in src/app/auth/actions.ts must call refresh(): sign-out and " +
      "username claims need the nav re-rendered (check:auth-flow) (see docs/auth.md)",
  );
  const cubeActions = stripComments(readFileSync("src/app/cube/actions.ts", "utf8"));
  const revalidateCubeBody = /function revalidateCube\([^)]*\)[^{]*\{([\s\S]*?)\n\}/.exec(cubeActions)?.[1];
  expect(
    revalidateCubeBody !== undefined && /\brefresh\(\)/.test(revalidateCubeBody),
    "revalidateCube in src/app/cube/actions.ts must call refresh(): it runs after every " +
      "editor save (see docs/page-speed.md)",
  );

  // The card page's pairing rows: a query per render was the largest egress
  // line left once cube pages moved onto the pool (~7,350 calls a day).
  const cardPageSource = readFileSync("src/app/cards/[type]/[slug]/page.tsx", "utf8");
  expect(
    /\bgetRepresentativeCards\(/.test(cardPageSource) &&
      !/readRepresentativeCardsByKeys/.test(cardPageSource),
    "the card page must read its pairing rows with getRepresentativeCards (the shared " +
      "card pool), not a query per render",
  );

  // ...and the pool's pick must be the row the SQL would pick. The JS pass in
  // `pickRepresentatives` and the SQL `distinct on … canonicalFirst` are two
  // definitions of one rule; this is the assertion that they agree, on every
  // offered card, including the printing count each tile shows.
  const identityKeys = (await getCardIdentities()).map((identity) => identity.key);
  const pool = await getCardPool();
  const fromSql = new Map(
    (await readRepresentativeCardsByKeys(identityKeys)).map((card) => [
      collapseIdentityKey(card),
      card,
    ]),
  );
  const disagree = identityKeys.filter((key) => {
    const a = pool.representativeByKey.get(key);
    const b = fromSql.get(key);
    return !a || !b || a.id !== b.id || a.printingCount !== b.printingCount;
  });
  expect(
    identityKeys.length > 0 && disagree.length === 0,
    `the pool's representative printing differs from the SQL's for ${disagree.length} ` +
      `card(s), first ${JSON.stringify(disagree.slice(0, 3))}: pickRepresentatives in ` +
      "cards.ts has drifted from canonicalFirst / offeredCard",
  );
  expect(
    pool.representativeByKey.size === identityKeys.length,
    `the pool holds ${pool.representativeByKey.size} representatives but there are ` +
      `${identityKeys.length} card identities: one side is collapsing or filtering differently`,
  );

  // ---- a draft's dealt cards come from the pool ---------------------------
  // Each pick read every dealt card's row twice, in the action and in the page
  // it refreshes: ~350 KB a pick, and most of 27 December 2026's 358 MB of
  // Supabase egress. `getDraftCards` now hydrates from the pool.
  const draftsSource = stripComments(readFileSync("src/db/queries/drafts.ts", "utf8"));
  const getDraftCardsBody =
    /export async function getDraftCards\([\s\S]*?\n\}/.exec(draftsSource)?.[0] ?? "";
  expect(
    /\bgetCardPool\(\)/.test(getDraftCardsBody) && !/\bdb\b\s*\.select/.test(getDraftCardsBody),
    "getDraftCards in src/db/queries/drafts.ts must hydrate from getCardPool(), with only " +
      "late ids read directly (see docs/draft.md)",
  );

  // ...and the pool's answer must be the database's, baseRarity included, for
  // every card. Key order is not part of the answer, so values compare sorted.
  const stable = (value: unknown): string =>
    JSON.stringify(value, (_key, v) =>
      v && typeof v === "object" && !Array.isArray(v)
        ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
        : v,
    );
  const allIds = [...pool.byId.keys()];
  const direct = await readDraftCardsByIds(allIds);
  const agree = (got: Map<string, unknown>, ids: readonly string[]) =>
    ids.filter((id) => stable(got.get(id)) !== stable(direct.get(id)));
  const fromPool = draftCardsFromPool(allIds, pool, new Map());
  const draftDisagree = agree(fromPool, allIds);
  expect(
    allIds.length > 0 && direct.size === allIds.length && draftDisagree.length === 0,
    `draftCardsFromPool differs from the database for ${draftDisagree.length} card(s), ` +
      `first ${JSON.stringify(draftDisagree.slice(0, 3))}: a draft would render or ` +
      "(version 1) replay different card data",
  );
  expect(
    !draftCardsFromPool(["no-such-card"], pool, new Map()).has("no-such-card"),
    "an id in neither the pool nor the database must stay absent, so restoreDraftState " +
      "can say the draft is unresumable",
  );
  // The fallback: a card synced in after the pool filled, and a card whose
  // base printing was, must both be read directly, with the right baseRarity.
  const withBase = allIds.find((id) => pool.byId.get(id)!.baseId !== id);
  if (withBase) {
    const baseId = pool.byId.get(withBase)!.baseId;
    for (const removed of [withBase, baseId]) {
      const cut = { ...pool, byId: new Map([...pool.byId].filter(([id]) => id !== removed)) };
      const late = lateDraftCardIds([withBase], cut);
      const merged = draftCardsFromPool([withBase], cut, await readDraftCardsByIds(late));
      expect(
        late.includes(withBase) && agree(merged, [withBase]).length === 0,
        `with ${removed === withBase ? "the card" : "its base printing"} missing from the ` +
          `pool, ${withBase} must be read directly and match the database`,
      );
    }
  } else {
    expect(false, "no card in the pool has a base printing other than itself to test the fallback");
  }

  expect(
    cardsSource.includes("looksLikeFilterOptions"),
    "getFilterOptions must validate before memoising, or one bad read sticks " +
      "for the whole TTL",
  );
  expect(
    /looksLikeFilterOptions[\s\S]{0,600}captureMessage/.test(cardsSource),
    "an implausible read must be reported, or the next occurrence is invisible " +
      "again — that invisibility is the actual bug being fixed",
  );

  console.log(
    `pool: max ${max}, idle and connect timeouts set; ` +
      `filter options ${optionsCold}ms then ${optionsWarm}ms, ` +
      `default page ${pageCold}ms then ${pageWarm}ms, ` +
      `popularity ${popularityCold}ms then ${popularityWarm}ms and shared in flight`,
  );
} catch (error) {
  // Drizzle wraps a database error as "Failed query: …" and keeps the real one
  // in `cause`, which is the only part that says what went wrong.
  const cause = (error as Error).cause;
  failures.push(
    `check crashed: ${(error as Error).message.slice(0, 200)}` +
      (cause ? `\n   cause: ${String((cause as Error).message ?? cause)}` : ""),
  );
}

if (failures.length > 0) {
  console.error(`pool check FAILED:\n - ${failures.join("\n - ")}`);
} else {
  console.log("pool check passed");
}
// Importing the query layer opens the app's Drizzle pool, which nothing closes.
process.exit(failures.length > 0 ? 1 : 0);
