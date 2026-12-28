# Page speed

Two things dominate, and neither is the amount of data.

- **The connection pool is the scarcest resource, not query time.** The site
  hung in production while cards were being added quickly from the editor's
  browse tab. The database was healthy throughout — `/explore` answered in
  240ms — but requests queued for a connection with no deadline, so *different*
  routes timed out on different attempts and it read as the whole site being
  down rather than as one slow page. **Intermittent hangs across unrelated
  routes, while the database is demonstrably fine, means the pool.**
  Two causes, both since fixed and both worth not reintroducing:
  - `getFilterOptions` fired **six queries in one `Promise.all` on every card
    browser load**, including every re-render of the tab you sit in while
    adding cards. A single request could take the entire pool — `max` was 6,
    sized to exactly that fan-out. Two fixes, both needed: it is memoised
    in-process for five minutes (right because those values describe the *card
    pool* and change only when `sync-cards` runs), and it is now **one
    statement** instead of six, so a memo miss on a cold instance costs one
    connection. Measured identical output and the same latency — 223ms against
    231ms — for a sixth of the pool pressure. "It's memoised so only cold
    instances pay it" is backwards: a burst spins up *many* cold instances, and
    cold is the case that hung the site. **Any new fan-out on a hot path needs
    the same scrutiny**: the number that matters is queries × concurrent
    requests, not the cost of one query, and sizing the pool to the fan-out
    means the next `Promise.all` someone adds silently reintroduces this.
  - **A TTL memo alone does not make a burst read once.** It only deduplicates
    calls that arrive after the first read has *finished*; calls that arrive
    while it is in flight each miss and each fire their own, which on a cold
    instance is the burst above. Only the popularity snapshot used to share its
    in-flight read; the filter options, the default card pages, the card
    identities and the starter sets each hand-rolled an `{ at, value }` memo
    without it. **Every in-process memo goes through `memoize` in
    `src/lib/memo.ts`**, which gives callers arriving mid-read the same
    promise, and `check:pool` refuses a hand-rolled one in `cards.ts` or
    `discovery.ts`.
  - The pool was unbounded and never released. postgres-js defaults to `max`
    10 with no idle timeout, and **every Vercel instance builds its own pool**,
    so a burst spun up instances that each took ten connections and were then
    frozen still holding them. `src/db/index.ts` now sets `max: 6` (the widest
    `Promise.all` fan-out, so parallel queries are not serialised),
    `idle_timeout: 20` so a frozen instance hands its connections back, and
    `connect_timeout: 10` so exhaustion fails fast with a digest instead of
    hanging — a page that errors is far easier to diagnose than one that stalls.
    It also sets `fetch_types: false`: by default postgres-js reads the whole
    `pg_type` catalog on **every new connection** to learn the array types, and
    with `idle_timeout` churning connections on purpose that was 129k catalog
    reads and about a tenth of the project's Supabase egress. What that costs a
    raw `sql` fragment returning an array is in [database.md](database.md).
  - Reproduced at the time with a throwaway load script — 40 concurrent
    requests to `/cards` plus a probe at `/explore`. Before: the slowest took
    45s. After: 5s. **That script is deliberately not in the repo**: see the
    `check:pool` bullet below for why firing it at the shared dev project is
    worse than not having it.
    **The symptom appeared twice in local testing first and was written off as
    "I hammered the dev server"** — it was the same bug both times, and a hang
    under self-inflicted load is a finding, not an artefact.
  - **`check:pool` guards this, and it is deliberately not a load test.** The
    first attempt fired 40 concurrent requests at `/cards`. It worked, until it
    drove the shared dev Supabase project into statement timeouts — a standalone
    `select 1`, one connection with no app involved, failed in 191ms with
    `canceling statement due to statement timeout`, and `check:browse-grid`
    failed immediately afterwards. A gate step that breaks the next gate step is
    worse than none, and it was measuring the free tier's capacity as much as
    the code. What actually needs guarding is that nobody removes the pool
    bounds or the memos, and both are checkable in a few reads. **If you do
    want to load-test by hand, check `select 1` before believing a failure**:
    slow means the environment, fast means the code.

- **Supabase is remote: a query costs ~60ms whatever it asks for.** Returning
  427 cube_cards rows measured 72ms against 59ms for a one-row lookup, so a
  page's cost is *how many round trips it makes in a row*, not how much any of
  them returns. Anything independent goes in a `Promise.all` — including
  `params`, `searchParams`, `cookies()` and `headers()`, which are all
  awaitable in Next 16 and were each adding a hop. Asking who is signed in is
  another network call (GoTrue), and it does not depend on looking up the cube.
  `searchCubesPage` and `getFollowState` exist to collapse pairs of queries
  that always travel together. **That is latency only: egress is metered by
  the byte.** Supabase's quota counts what every query returns, so a read that
  is cheap in milliseconds can still be the expensive one; row count times row
  width is the measure there, not time (how to find it is in
  [monitoring.md](monitoring.md)). The draft screen shows the shape of the
  fix: a pick reads only the human seat's rows ([draft.md](draft.md)), the
  settings panel's pool totals are a `sum` grouped by section
  (`countDraftPools`) rather than every card in the cube added up in
  TypeScript, and the pick statistics arrive aggregated per card
  ([discovery.md](discovery.md)). **Count, sum and filter in SQL when the
  caller needs a total, not the rows.**
- **A large read that is identical for every visitor is cached in two layers:
  `memoize` in-process, then `sharedCache` (`src/db/cache.ts`), then the
  database.** An in-process memo pays its read once per *instance*, and Vercel
  instances come and go all day, so whole-table reads memoised in-process were
  paid thousands of times a month. They were most of what took the project over
  its Supabase egress quota ([monitoring.md](monitoring.md)): `getCubeCards`
  joining full card rows was about 45%, the popularity read about 20%, the
  driver's `pg_type` lookup (above) about 10%, and the per-instance card-pool
  memos about 10%. `sharedCache` wraps Next's `unstable_cache`, shared across
  instances, so the read is paid about once per `revalidate` for the whole
  site. The memo stays in front because the shared cache does not share an
  in-flight read (the burst above). What it constrains:
  - **Values are stored as JSON**, so Maps, Sets and Dates do not survive:
    cache the raw rows and build any index in-process afterwards. That is why
    the popularity layer stores the raw cube sets, not the summary.
  - **An entry over 2 MB is silently not stored in production** and the
    egress comes back with no error; `warnAboveBytes` sends a Sentry message
    at 1.5 MB. The card pool is the one near it.
  - **A stale entry is served while it refreshes in the background, and Next
    swallows a failed refresh**, so a shared reader reports its own failures.
    **That refresh is deduped per request, not per instance**
    (`workStore.pendingRevalidates`), so until it lands every request that
    reaches the shared layer starts its own database read. A memo in front
    that is handed a value older than its window should keep it briefly
    (`ttlFor`), not refuse it with `cacheIf`: refusing it is what multiplied
    the popularity read, and keeping it the full window stacks the two
    staleness windows.
  - **A page keeps alive only the refreshes that exist when its shell is
    ready.** Next copies `pendingRevalidates` once, then hands that copy to
    `waitUntil`, so a refresh started inside a `<Suspense>` section or under a
    `loading.tsx` is frozen with the function when the response ends, and
    fails on the next thaw as `CONNECT_TIMEOUT`. The entry stays stale and the
    next request starts another. A route handler or a server action keeps its
    refreshes alive. **So an entry read under Suspense must never go stale in
    use: key it by period and have a cron write the next one ahead.** Arguments
    to a `sharedCache` reader are part of its key, which is how a period
    reaches it. Card popularity is built that way ([discovery.md](discovery.md)),
    and so is the card pool, below.
  - **A server action re-renders with `refresh()` from `next/cache`, never
    `revalidatePath(p)`.** `revalidatePath(p)` adds `_N_T_<p>` to the
    action's revalidated tags, and `unstable_cache` passes the request's
    implicit path tags as soft tags, so every shared entry read while the
    action re-renders counts as expired and is read from the database in the
    foreground; an action that redirects forwards those tags to the target
    (`x-next-revalidated-tags`), so its render pays too. Every cube-editor
    save was re-reading the ~1.2 MB card pool and the popularity sets that
    way (Next 16.4.6, seen with `NEXT_PRIVATE_DEBUG_CACHE=1` as
    `expired tags [ 'card-pool', ... ]`). `refresh()` records no tags: the
    page the action ran on still re-renders in the response and the client
    drops its cached pages. **There is no exception, `revalidatePath("/",
    "layout")` included.** The auth, settings and moderation actions kept it
    for the nav ([auth.md](auth.md)), on the theory that it cost one
    request's reads and those actions are rare. Production logs from 25 to 28
    December 2026 disproved that: all 7 `/welcome` POSTs (username claims)
    were each followed within the hour by exactly one off-cron card-pool
    read, not on the POST but on an ordinary GET minutes later (a claim at
    19:50, a read at 19:54 on a cube editor page), and the 2 other off-cron
    reads were most likely sign-outs. So Vercel's cache handler persists the
    `_N_T_` expiry and it reaches other instances and later requests: the
    first instance whose five-minute memo lapsed afterwards re-read the
    ~1.2 MB pool, and popularity with it, in the foreground. That was about
    5 MB a day, growing with sign-ups. `refresh()` re-renders the nav just
    as well, redirect included, which `check:auth-flow` proves.
    **`refresh()` is only equivalent because every
    route is dynamic** (the client's `staleTimes.dynamic` defaults to 0) and
    no `<Link>` sets `prefetch={true}`: adding either, or a static route,
    would let another page's cached copy outlive an edit, and the cost of
    `revalidatePath` has to be weighed again. `refresh()` throws outside a
    server action. `check:pool` fails on any `revalidatePath` in
    `src/`.
  - **The key must change when the value's shape or meaning does, because
    `key` plus the arguments is the entry's whole identity.** The cache
    outlives a deploy. `unstable_cache` also keys on the callback's source
    text (`cb.toString()`, Next 16.4.6), and the same callback compiles to
    different text in different bundles, since an imported binding is named
    per bundle (minified in production, layer-qualified by Turbopack in dev).
    So an entry a cron's route handler wrote was never found by a page: after
    each `:50` popularity warm, production logs still showed a page reading
    at `:00`. `sharedCache` now gives the callback a fixed `toString`, so a
    change to the reader's code no longer busts the cache on its own; bump
    the key's version instead. `NEXT_PRIVATE_DEBUG_CACHE=1` shows the hash
    each caller requests.
  - **Outside a Next server it reads directly** (`NEXT_RUNTIME` unset), so the
    check scripts under tsx hit the database and a memo reset still means a
    fresh read.
  - It lives in `src/db/`, not beside `memoize` in `src/lib/memo.ts`, because
    `src/lib/` holds modules the client imports.
  **`getCubeCards` now queries `cube_cards` alone and hydrates from
  `getCardPool()`**, every card row shared per six-hour UTC period; a card id
  the cached pool lacks was synced in after it filled, and is read directly
  and placed last. Cube pages read it under `loading.tsx` and card pages under
  `<Suspense>`, so it is period-keyed and written ahead by
  `/api/cron/card-pool` (vercel.json, at `:50` before each period) through
  `warmCardPool`, as popularity is: when it simply expired, production logged
  two or three frozen, failed refreshes every six hours (`CONNECT_TIMEOUT`,
  `EAUTHTIMEOUT`, `write ETIMEDOUT`), which never reached Sentry, with the
  database idle and Supavisor waiting on the client mid-handshake. If a read
  fails, the in-process memo serves the previous pool (`onStaleError`)
  rather than failing every cube page, since hours-old card rows are still
  the right rows. **A card page's pairing rows come from the pool too**, through
  `getRepresentativeCards`: as a query per render, 25 full rows about 7,350
  times a day, they were the largest egress line left once cube pages moved.
  The page's own card rides in that same call, for its Buy link's product id,
  rather than adding a read. **So do a draft's dealt cards**, through
  `getDraftCards`, for the pick action, the draft page and `pack.png`; why,
  and what it falls back to, is in [draft.md](draft.md).
  The popularity snapshot and the pick stats ([discovery.md](discovery.md))
  and `getCardIdentities` ([card-browser.md](card-browser.md)) are shared too.
  **Not every memo should be**: what stays in-process only, and why, is in
  card-browser.md. A new candidate is a read that is large, the same for
  everyone, and tolerant of being hours old.
- **The same rule applies to writes, and a loop of them is the easy way to
  forget it.** `commitImportAction` called `addCubeCard` once per line, and each
  call was an insert *plus* a `touchCube` — so a 426-line buylist paid 852
  sequential round trips, and 426 of those updated the **same** `cubes` row,
  leaving that many dead tuples behind a cube that changed once. Production bore
  it out: `update cubes set updated_at` was 5,001 calls against 144 cube
  creations and 42 edits, by far the most-executed statement on the table, and
  `cubes` was 104kB of bloat for 15 rows. `addCubeCards` now does the whole
  import as one multi-row upsert and one bump. **A per-row helper called in a
  loop is a fan-out**, and the number that matters is round trips in sequence.
  Callers must pass rows already collapsed to one per (card, section) —
  `mergeImportRows` does that — because Postgres refuses to let a single
  `ON CONFLICT DO UPDATE` touch one row twice.
- **A render asks who is signed in through `loadViewer()`, never
  `getCurrentUser()`, and lint enforces it.** The root layout's nav asks on
  every page, and it called `getCurrentUser()` uncached, so a signed-in page
  that asked again in its own page or layout paid two GoTrue `getUser()` calls
  and two profile queries for one answer; with middleware's refresh, three auth
  round trips per load. Through the request-`cache()`d `loadViewer()` it is two
  auth calls and one profile query. A `no-restricted-imports` rule in
  `eslint.config.mjs` refuses `getCurrentUser` and `getAuthUser` from
  `@/lib/auth` across `src/`, except in `actions.ts` files (an action is not a
  render and has nothing to share), `src/lib/auth.ts` itself and
  `src/lib/cube-request.ts`, where `loadViewer` wraps `getCurrentUser`. Signed
  out was never the cost: `getUser()` with no session cookie makes no network
  call.
- **A page must not fetch what its current mode does not render.** The editor
  reads six different modes off `?mode=`, and it used to load the whole cube's
  card quantities *and* every printing of every card in it on all six — a
  500-card cube is a thousand-odd wide rows, paid for while showing the change
  log, which uses neither. Both reads are now conditional on the mode that
  consumes them, and the printings read is further bounded to bases where
  `printingCount > 1`: `cube-contents.tsx` renders a plain label rather than a
  select when a card has one printing, so those rows never changed anything on
  screen. `printingCount` already rides along on `getCubeCards`, so knowing
  which qualify costs nothing, and `getPrintingsForBases([])` returns without a
  query — which is what lets the mode decide by passing an empty list. Browse
  mode went from ten queries in its first wave to five, and primer/log/import
  from four to two. **The number that matters is queries × concurrent
  requests**, so a read that is merely unused is not free; it is a connection
  someone else's request is waiting on.
- **Bounding the *rows* is only half of it; bound the *columns* too.**
  `getPrintingsForBases` returns `CardPrinting` — `id` and `baseId`, nothing
  else — because that is all the Printing dropdown reads: it renders the id and
  compares it to `baseId` to mark the base printing. It used to spread
  `browseColumns`, so every load carried rules text, both image URLs, the artist,
  the domains and the rest, to render a list of ids. Measured on a 360-card
  cube: **209KB down to 11KB**, and the editor's HTML from 931KB to 715KB in
  list view and 1021KB to 805KB in visual, on every load of both. `browseColumns`
  is for the card browser, where a card is *shown*; reaching for it because it
  is nearby is how a screen that needs two fields ends up shipping all of them.
  `CardPrinting` is its own interface rather than `Pick<BrowseCard, …>` so that
  spreading the wide list back in has to be a decision rather than an autocomplete.
  A card page's pairing table is the deliberate exception:
  its at-most-twenty-five rows are full `browseColumns` rows from the card
  pool, because each row opens the detail box and a card there *is* being
  shown.
- **None of that data is ever server-rendered.** The detail modal lives behind
  `useState(null)` in `cube-sections.tsx`, so `detailFooter` — the only consumer
  of `printingsByBase` — never runs during SSR. Verified with 40 cards that all
  have alternates: the served HTML contains no `>Printing<`, no
  `aria-label="Printing for` and no `Remove this copy` in either view. So these
  rows were pure payload, and changing them cannot move a byte of served markup
  — which is also why no gate script that reads HTML can catch a regression here.
- **The cube listings are where the remaining time goes.** Measured in
  production, the three variants of `searchCubes` were 3,082ms of 3,790ms across
  every query touching `cubes` — 81% of the time from 1.7% of the calls, at
  10–29ms each against ~0.05ms for everything else. The cost is the shape of
  `cubeCoverImageSql`: it sorts a cube's whole card list to pick one image, once
  per cube shown, so it grows as cubes × cards-per-cube. `0013` indexes
  `(cube_id, section)`, which helps the filter but not the shape. **The actual
  fix is to resolve the cover at write time into a column on `cubes` and keep
  `card_count` / `follow_count` as counters** — deliberately not done yet,
  because at 15 cubes and 3,985 `cube_cards` rows it would be premature. Revisit
  when either number grows an order of magnitude.
- **Seq scans on `cubes` are not a bug and no index will remove them.** The
  table is 15 rows in one page, so the planner correctly ignores the primary key
  even for `where id = $1`; that is why 11,500 queries produced 18,000 scans.
  Supabase's advisor flags every unindexed foreign key regardless of table size,
  and at this scale those warnings are noise — `cubes_owner_slug_idx` and
  `cube_follows_cube_id_idx` already cover the lookups that matter.

Measured on the 206-card cube, warm, after both changes: cube page 297ms in
production (486ms under `npm run dev`), editor 351ms (589ms), `/cubes` 299ms.
The home page, measured 11 November 2026 on a production build against dev
Supabase, signed out and warm: 9ms with zero queries before the redesign; after
it, first byte in 11ms (the hero) and 70ms in total with the sections streamed.
**Roughly half of what you feel locally is Turbopack**, so measure against
`npm run build && npx next start` before concluding something is slow.
