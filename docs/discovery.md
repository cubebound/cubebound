# Discovery and following

One query backs every cube list on the site — `searchCubes` in
`src/db/queries/discovery.ts`, rendered by `src/components/cube-results.tsx`.
Explore, Your cubes, Followed cubes and the new-cube screen's clone list are the
same call with a different restriction, so a row cannot come to mean two different things depending on
where you meet it. The listing `queries/cubes.ts` used to own is gone; it
counted the maybeboard, which nothing else does.

- **Explore goes 60 deep in an ordering, 20 to a page, and never reports a
  total.** How many cubes exist is not a visitor's business — and a page count
  reports it: with pages of twenty, "of 2" says there are 21–40. So the pager is
  Previous / Next plus the current page number, with no "of N" and no count
  anywhere. Whether there is a next page is the only thing it discloses.
  The whole capped set comes back in one query and is sliced in memory: sixty
  rows is trivial to fetch and it keeps the cap in one place, where an offset
  query per page would need its own bound and could walk past sixty. Searching
  is how you reach deeper than the cap.
- **Explore lists public cubes only, and that rule lives in the query.**
  Unlisted means "reachable by link but not advertised", so a search result
  would defeat the setting — including a search for its exact name by its own
  owner. Private is never visible to anyone but its owner. Putting the rule in
  the page instead would leave the next caller free to forget it.
- **Keyword terms AND across name, description and primer.** Typing a second
  word to narrow a list and getting *more* results is the wrong surprise. Each
  term is a substring match with `%` and `_` escaped, which is enough at this
  scale and avoids committing to a full-text configuration before we know what
  people actually search for.
- The card filter is an `EXISTS`, so a cube running three copies or two
  printings appears once, and it **skips the maybeboard**: "which cubes run
  this card" must not answer with cubes that are only thinking about it. Card
  counts skip it for the same reason.
- **`minCards` and `omitCover` exist for lists that are not Explore.**
  `minCards` counts the same way every card count does, maybeboard excluded.
  `omitCover` returns a null cover without running the cover subquery, which is
  most of what this query costs (see [page-speed.md](page-speed.md)), so a list
  that shows no art does not pay for it. The new-cube screen's clone list uses
  both; see [cube-access.md](cube-access.md).
- Sorting by follows falls back to recency as the tie-break — among cubes
  nobody follows yet, the freshest is the more useful answer.
- **The search lives in the URL**, as a plain GET form rather than client
  state, so a result set can be linked, paged and reloaded. `/cubes` defaults
  to **your own** cubes; `?tab=followed` is the other tab, ordered by last
  update, because knowing when a cube changes is the reason to follow it.
- **Following is gated on viewing, like drafting** — `requireFollowableCube` in
  `src/app/explore/actions.ts`, scanned by `check:cube-ownership` alongside the
  draft actions. Sign-in is required because a follow belongs to an account;
  signed-out visitors see the control and get routed to `/login` rather than
  having the feature hidden from exactly the people who need an account for it.
  A followed cube that later turns private drops out of the followed list.
- **Neither follow state is a filled button.** Following is a state, not a call
  to action, and on a cube page a filled one out-shouts Clone, which is the
  visitor's actual primary action. The owner gets no follow control at all —
  just a follower count in the byline.
- The toggle is optimistic: it flips on click and reverts if the server
  disagrees. It is a low-stakes control people click while scanning a list, and
  waiting on the network makes the list feel broken.

## Landing page

`/` exists to show a first-time visitor, within one screen, real cubes they can
draft now. Its reads are in `src/app/home-data.ts` and its sections in
`src/app/home-sections.tsx`; how they stream is in [routes.md](routes.md). The
approved mockup is <https://claude.ai/artifact/7BqUGzmQznbDfhWtjbv92Q>.

- **Featured cubes are the most-followed, chosen by the query alone.**
  `searchCubes({ sort: "follows", minCards: 300, limit: 6 })`, so Explore's
  rules (public only, moderation) apply for free and nobody hand-picks: a
  curated shelf on a one-person site is the owner's taste presented as the
  community's. If the owner ever asks, a small blocklist constant is the
  accepted escape hatch, not a picker. **When none qualifies the section is
  hidden**, because an empty grid under that heading says nothing.
- **Recently updated is `sort: "updated"`, `minCards: 100`, `limit: 5`, drawn by
  `CubeResults`** so a cube reads the same here as on Explore. A phone gets
  text-only rows through `coverFromSm`, which hides the cover below `sm` with
  CSS. **Not `omitCover`**: wider screens still draw the art, and a null cover
  renders the "No cards yet" placeholder rather than nothing. Follow state is
  requested only when someone is signed in, so signed out it costs no query.
- **No memo on either cube list, deliberately.** A cube made private or hidden
  has to drop out on the next request, not when a TTL expires.
- **No totals anywhere on the page**, for the same reason Explore reports none:
  no "cubes built" counter, and `searchCards().total` is never rendered.
  Per-cube follower and card counts are fine; they describe one cube, not the
  site.
- **Most-cubed cards are the opening page of `/cards`**, `searchCards({ sort:
  "played" })`, which is memoised, plus `popularityForCards`, so the label and
  the href are the card browser's own. **Only cards with a label are kept**: if
  the snapshot failed while that page was memoised it is in printed order, and
  the filter stops printed order being presented as popularity. A card below
  the owner floor is drawn unlinked rather than pointed at a 404. With
  popularity unavailable the whole section hides: `loadMostCubed` reports to
  Sentry and returns null, because a row of cards with no numbers under that
  heading is a claim the page cannot back.
- **The hero fan changes once a day; that is the owner's requirement.** It is
  three of the top 20 most-cubed cards in distinct domains, picked by
  `pickHeroCards` in `src/lib/hero-cards.ts`. **Each card is scored by
  `createRng("home-hero", <UTC day>, card.id)` and the lowest scores win**,
  rather than the list being shuffled: the top 20 shifts when the hourly
  snapshot refreshes, and with a shuffle one card entering or leaving would
  reshuffle every pick mid-day. `loadHeroCards` additionally pins the picks per
  instance for the UTC day. The residual: two cold instances can disagree only
  if their top-20 reads differ *and* the difference touches a picked card.
  **Without popularity it falls back to the covers of the three most-followed
  cubes**, already loaded for the grid so it costs no query, and a fallback is
  never pinned; fewer than three means no fan. **The caption under the fan
  ("Three of the most-cubed cards…") renders only over the daily picks**,
  never over the fallback covers, where it would be false; `loadHeroCards`
  returns `featured` to say which it is. The fan and its caption are decoration
  (`aria-hidden`, since the same cards are named in the row below) and hidden
  below `lg`.
- **One Draft button per cube card**, to `/cube/{owner}/{slug}/draft?new=1`,
  the settings screen whose tabs are the Draftmancer export, bots and
  Crack-A-Pack ([exports.md](exports.md)). The spec had separate "Bot draft" and
  "Draftmancer" actions; the owner merged them because both landed on that one
  URL. **Bots need an account and the export does not**, so the copy says
  exactly that and never offers a no-account bot draft.
- **Signed out, Browse cubes leads**: a first-time visitor needs to see cubes
  before a form. The secondary, Build a cube, links to `/login?next=/cubes/new`
  directly, because `/cubes/new` bounces a signed-out visitor to a bare
  `/login` and the destination is lost. Signed in, Create a cube (or Choose a
  username) leads and Browse cubes follows, and a "Your cubes" strip (three most
  recently edited, `omitCover`, linking on to `/cubes?tab=followed`) renders
  only for an account that has cubes. It streams in under
  `YourCubesStripPlaceholder`, its own shape, rather than a `null` fallback
  that let it push every section below it down on arrival: three panels in a
  row from `sm` up, where the count changes no height, and one on a phone,
  where they stack and most accounts have one cube. An account with none sees
  the placeholder collapse, the rarer case. What the page costs is in
  [page-speed.md](page-speed.md).

## How often a card is cubed

`readCubeCardSets` and `getCardPopularity`, in the same file, are the read
behind every percentage the site publishes about a card. The arithmetic on top
of them is the pure module `src/lib/card-popularity.ts`, which
`check:popularity` owns; what follows is only the read.

- **The denominator is every cube holding at least `STATS_MIN_CARDS` cards,
  private and unlisted included.** Private cubes are most of what people
  build, so a public-only denominator would describe the handful of people who
  publish rather than the format. The floor is the same number the cube's own
  page shows: quantity-aware, maybeboard excluded, and with no opinion about
  tokens. What a cube then *contributes* is narrower than what got it over that
  floor. The maybeboard is excluded again at
  the join — it is a shortlist of cards someone is *considering*, so it neither
  carries a cube over the floor nor puts a card into the numerator. Tokens are
  out through the shared `realCard`, and basic runes through `notBasicRune`,
  which is local to this file because it is this reader's idea of "a card
  someone picked" rather than the site's idea of what a card is: every rune deck
  is basics, so counting them would put six cards at the top of every pairing
  list saying nothing.
- **It goes through the private `conditions()`, and deliberately not through
  `searchCubes`.** The numbers are computed over cubes nobody else can see, so
  this is the one surface where a moderation miss leaves no witness — nobody
  reading a percentage can tell which cubes it counted (see
  [moderation.md](moderation.md)). `conditions()` is where that exclusion
  already lives for every listing, and reusing it means the statistics cannot
  drift from it. `searchCubes` would also drag the cover-image subquery in per
  row, which is most of what that query costs and all of it wasted here.
- **One statement, one row per cube**, with `array_agg(distinct …)` over
  `collapseKeyOf` from `queries/cards.ts`, so copies and printings of the same
  card count as one membership under the same collapse rule the browser uses
  ([printings.md](printings.md)). The correlated card count inside
  `conditions()` survives the outer query joining `cube_cards` itself, because
  the subquery's own `from cube_cards` shadows the outer range variable while
  `cubes` still correlates outward. Worth knowing before adding a second join.
  The `array_agg` is decoded with `.mapWith(cards.tags)`, and must stay that
  way, for the reason in [database.md](database.md).
- **An hour per entry, against the card pool's five minutes.** These numbers
  describe what people have *built*, so they cannot be pinned to the sync the
  way the filter options are — but nothing on screen is wrong for being an hour
  behind, because a percentage over hundreds of cubes does not visibly move when
  one card is added.
- **The hour belongs to the shared layer; each instance holds the summary for
  five minutes in front of it.** The raw sets are read through `sharedCache`
  ([page-speed.md](page-speed.md)), so the database pays for them about once an
  hour for the whole site rather than once per cold instance, which made this
  read a fifth of the project's Supabase egress. The raw sets are cached rather
  than the summary because the summary holds Maps and pairings need each cube's
  whole set. They include private cubes' card lists, which is server-side
  storage never sent to a client, the same as the in-process snapshot always
  was.
- **Each hour is its own shared entry, written ahead by a cron, never
  refreshed in place.** `readSharedCardSets(period)` takes the hour
  (`popularityPeriodAt`) as an argument, so it is part of the key
  (`["card-popularity", "v2"]`), and the entry's `revalidate` is two hours, so
  it is never stale while its hour is in use. `/` and the card pages read
  popularity under `<Suspense>`, where a stale entry's background refresh is
  frozen and fails ([page-speed.md](page-speed.md)), so each request after it
  tried again: production ran the read four to six times an hour, about 67 a
  day, mostly on `/` for Sentry's uptime monitor, which then loaded it every
  minute (its interval now is in [monitoring.md](monitoring.md)). Two earlier fixes, refusing a
  stale value (about 85 a day) and then holding it for thirty seconds, treated
  the symptom. Now `/api/cron/card-popularity` (vercel.json, at `:50`) calls
  `warmCardPopularity`, which writes the entry for the hour beginning within
  `POPULARITY_WARM_LEAD_MS` (fifteen minutes) from a route handler, where
  nothing is frozen, and is memoised for a minute so a doubled call costs one
  read. The in-process memo's `ttlFor` keeps a summary five minutes while its
  hour is current and not at all once it turns. **The worst case is about
  seventy minutes behind**: written fifteen minutes early, served to the end of
  its hour, held five minutes past it. **Vercel runs crons only on production
  deployments**, so locally, on a preview or after a missed run the first
  request of the hour reads it in the foreground: correct, just slower once.
  **Until 22 December 2026 that fallback also ran every hour in production**,
  because the cron's entry was keyed differently from the pages' (the
  callback-text bug in [page-speed.md](page-speed.md)); popularity looked
  fixed only because the foreground read is awaited in the page shell.
  `check:pool` holds the lead, the two-hour lifetime and the schedule together.
- **The shared reader reports its own failures to Sentry**, because Next
  swallows a failed background refresh, and logs each real database read
  ([monitoring.md](monitoring.md)). The entry carries the tag
  `card-popularity`, but nothing calls `revalidateTag`, for the reason in the
  `resetCardPopularityMemo` bullet below; the auth, settings and moderation
  actions' `revalidatePath("/", "layout")` can still expire it
  ([page-speed.md](page-speed.md)).
- **The shared in-flight promise is the point of the memo, not a refinement of
  it**, and it matters most here: this read scans every qualifying cube rather
  than a page of sixty. `memoize` provides it, for the reason in
  [page-speed.md](page-speed.md). The promise is cleared when the read
  settles, so one bad read does not wedge every later caller onto a rejected
  one. `check:pool` asserts both the memo and the coalescing, the second by
  object identity rather than by timing.
- **A failed refresh serves the last good snapshot**, reported to Sentry, and
  the memo keeps its old time so the next request tries again: numbers an hour
  or two old are still true, and throwing would take every card page down with
  it. **With nothing to fall back on it throws rather than returning an empty
  snapshot**, matching `getFilterOptions`: a silent zero would publish "0% of
  cubes" under a card people do cube, which is a wrong statement rather than a
  missing one, so a caller that would rather degrade than fail catches it
  itself. **Everywhere
  the stat is an extra, a caller does:** the card browser and both cube pages
  load it through `loadCardPopularityIfAvailable`, which reports to Sentry and
  returns null so the modal shows no line, and the "Most played" sort falls back
  to printed order. A caught error never reaches `onRequestError`, which is why
  both report explicitly. Only the card page and the sitemap see the throw: the
  card page's layout because there the numbers *are* the page, and a caught
  failure could only become an empty page or a 404 telling a crawler it is
  gone; the sitemap because it drops just its card entries.
  `resetCardPopularityMemo` is for checks only — nothing in `src/` calls it,
  because the app has no event that should invalidate a statistic early and
  giving it one would mean deciding what does.
- `loadCardPopularity` in `src/lib/cube-request.ts` wraps the whole thing in
  `cache()`. The layers answer different questions: the module memo and the
  shared cache behind it decide how *stale* the numbers may be across requests, and `cache()` decides how many
  times a single render asks while the first await may not have resolved into
  the memo yet.

## When a card is picked

`readPickStats` and `getPickStats`, in the same file, are the read
behind the version-2 bots' quality and the Draftmancer file's `rating`. What
it is for and the arithmetic on top are in [draft.md](draft.md), the export's
use of it in [exports.md](exports.md); what it excludes is in
[moderation.md](moderation.md). It lives here rather than in `drafts.ts`
because it is a sitewide statistic with the same moderation rules, applied
through the same `conditions()`.

- **One aggregate row per card, never a user id.** One statement groups by
  collapse key (`collapseKeyOf`, as above) and returns the voluntary picks, the
  sum of their `pickScore`s and the distinct drafters who made them, all
  computed in the database: forced picks (the last of a pack, any one-card
  pack) are excluded in SQL, so drafters are counted over voluntary picks only.
  It used to return a row per card, pack size and pick number, ten or more a
  card, and the shared entry is egress every time it refreshes. Aggregating in
  the database also keeps the entry free of anything personal. `statsFromPicks`
  in `pick-quality.ts` is the same aggregate in TypeScript, and `check:pool`
  holds the two to each other on every real human pick. **Pack size comes from the deal,
  `jsonb_array_length(packs->0->0)`, not the config**, which an older row may
  not carry. Legends and battlefields are left out, because their quality is
  never read.
- **Cached like the popularity read, for the same reasons, on a longer
  window.** `sharedCache` for six hours (key `["pick-stats", "v1"]`,
  with `warnAboveBytes`), with a five-minute `memoize` in front that
  shares an in-flight read and, through `ttlFor`, holds a value already past
  its window for thirty seconds rather than refusing it. A pick order over
  hundreds of drafts does not move by the hour, and it is read only when a
  draft starts or a Draftmancer file downloads. **The download is a public
  route that works signed out**, so anyone can trigger the read; the six-hour
  shared entry is what keeps that cheap. The shared reader reports a failed read to Sentry and logs
  each real database read ([monitoring.md](monitoring.md)).
- **Unlike popularity, it returns null rather than throwing** when the read
  fails with nothing cached; what each caller does then is in
  [draft.md](draft.md) and [exports.md](exports.md). `resetPickStatsMemo` is for checks only, as
  `resetCardPopularityMemo` is.
