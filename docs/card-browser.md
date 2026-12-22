# The card browser

## Filters, sorting and caching

- Filter dropdowns are built from the **distinct values actually in the DB**, then sorted by the canonical lists in `src/lib/riftbound.ts` with unrecognized values kept at the end (`sortByCanonical`). A new set's new rarity therefore appears without a code change, sorted after everything `RARITIES` names. That is also why sorting asserts on a **rank**, not a value: "sort by rarity ends at Showcase" holds only until a rarity outside the list arrives, as `Promo` did while the promo sets were offered.
- **Tokens are not cards, so no view of the pool shows one.** Recruit, Sprite,
  Gold and the rest are rows in `cards` because the source serves them, but
  nobody builds a cube out of them. `searchCards` (through `buildWhere`),
  `quickSearchCards`, every branch of `readFilterOptions` and
  `getImportCatalog` leave them out, so no filter offers a value only a token
  carries; a new filter branch needs the same `where`. The predicate is
  `isTokenCard` in `src/lib/card-ids.ts`, mirrored in SQL by
  `tokenCard`/`realCard` in `src/db/queries/cards.ts`, which binds the same
  `TOKEN_ID_PATTERN` so there is one source for both. **A token is supertype
  `Token` *or* a `SET-Tnn` id, and both halves are needed**: a row keeps
  whatever the source that last wrote it said, and the retired riftscribe
  source wrote its token rows (`UNL-T0n`, see [card-data.md](card-data.md))
  with a null supertype. Production held six that dev never did, so a
  supertype-only rule passed every check on dev and still leaked tokens in
  production. **The SQL compares
  with `is not distinct from`, never `=`**: an ordinary card's supertype is
  null, so `=` turns the whole negation null and every ordinary card silently
  drops out of the browser. A card merely *named* after a token ("Recruit the
  Vanguard") is a card and stays. **The by-id reads are deliberately
  unfiltered** (`getCardById`, `getCardsByIds`, `getPrintings*`), so a token
  already sitting in a cube can still be shown, removed and logged. What the
  add paths do about tokens is in [cube-editor.md](cube-editor.md).
- **Retired promo printings are not offered either, by the same reads and one
  more rule.** `offeredCard` is `realCard` and not `retiredPrinting`
  (why the promos are retired but kept is in [printings.md](printings.md)), and
  it is what `buildWhere`, `quickSearchCards`, every `readFilterOptions` branch
  (so no OPP, PR or JDG set option and no `Promo` rarity), `getImportCatalog`,
  the starter lists, `getCardIdentities` and the card page's representative
  printings (`pickRepresentatives`, `readRepresentativeCardsByKeys`) filter on, so a promo has no card page and no sitemap entry. The printing
  picker's lists, `getPrintingsForBases` and `getPrintings`, leave retired
  printings out (tokens need no such rule there, since they group only with
  tokens), and the printing count `getCubeCards` returns does
  the same so its badge never promises a printing nobody can pick. It comes
  from `getCardPool`'s window count, or for a card synced in since the pool
  filled from `getBrowseCardsByIds`, whose subquery applies `retiredSetCode` to
  `alt.set_code` because `retiredPrinting` is qualified
  `"cards"` and would bind to the outer row ([database.md](database.md)).
  `getCardPool` itself is unfiltered, tokens and retired printings included,
  because it backs a by-id read.
  **`realCard` alone stays where a retired printing must still count as its
  card**: cloning copies what a cube holds, and popularity counts a cube's copy
  by the card it is. `getCardById` and `getCardsByIds` stay unfiltered for
  both rules, so a promo already in a cube can still be shown and removed; so
  do draft state, `pack.png`, a past draft's exports and the change log,
  because a draft that dealt a promo has to replay.
- **Set, domain, rarity and energy are multi-select; they OR within a filter and
  AND across filters.** Ticking Fury and Calm means either — an AND would return
  only dual-domain cards, a much rarer question. The URL keys stay **singular and
  repeat** (`?domain=Fury&domain=Calm`) rather than becoming `domains`, so links
  shared before multi-select still work, and because that is exactly what a plain
  HTML checkbox group submits: the no-JS path and the router produce the same URL.
  Type and trait stay single-select — they are long lists where narrowing is the
  point.
- **The energy filter buckets 0–8, `9+` and `none`.** The pool thins sharply at
  the top (9, 10 and 12 together are 23 cards against 220 at cost 2), so a chip
  per value up there would be three that rarely match and a gap at 11; `9+` is a
  `>=` so a future 13-cost card needs no code change. **`none` is not 0** —
  legends, runes and battlefields have no energy cost at all, 243 of 1,288
  printings, and without a bucket of their own they would be the fifth of the
  pool no cost filter could reach. `check:card-filters` asserts the buckets
  partition the pool exactly, which is what catches both mistakes.

- **An implausible read is served but never cached, and is reported.**
  `looksLikeFilterOptions` rejects an all-digits entry where a name belongs. The
  five-minute memo is what turned that momentary fault into five minutes of
  wrong data on one instance, so a suspect read now skips the cache (it is the
  memo's `cacheIf`) and calls `Sentry.captureMessage`. Serving it beats a 500 on the card browser; caching
  it does not.
- **`getFilterOptions` is memoised in-process for five minutes**
  (`CARD_POOL_TTL_MS`). It used to fire six concurrent queries on every
  card-browser load and exhausted the connection pool in production — see
  [page-speed.md](page-speed.md). It is **one statement** now, a `union all` over a `kind`
  discriminator, so a memo miss costs one connection rather than six; the memo
  still earns its place, because a burst spins up cold instances that each pay
  it. Fold new filter lists into that statement rather than adding a query
  beside it. The values
  describe the card pool, so they only change when `sync-cards` runs and a new
  set appears within five minutes of a sync with nobody doing anything. It is
  an in-process `memoize` only, deliberately **not** behind `sharedCache`
  ([page-speed.md](page-speed.md)): its `cacheIf` guard below runs in the memo,
  after a shared layer would already have stored a bad read for every instance
  for hours. The result is small, so a cold instance reading it once costs
  little egress.
- **The unfiltered first page of `/cards` is memoised the same way and for the
  same reason** — it is the identical 60 rows for every visitor, on the page
  people land on, and it counts across the whole pool before returning any of
  them. **Only the opening views are cached**: no filter or page number, in
  printed order or most played (the two orders a page opens in), so at most
  four entries and no way for a crafted querystring to grow the map. Anything else reads through.
  They stay in-process only too, not behind `sharedCache`: the most-played page
  is ordered by the popularity snapshot, which is already cached by the hour
  ([discovery.md](discovery.md)), and a shared layer on top would stack the staleness. The cached object is
  shared between requests, so nothing may mutate it — callers render it and
  nothing more; if that changes, copy on read.
- **A set's printed name comes from the stored raw payload**
  (`data->'card'->'set'->'value'->>'label'`, Riot's gallery's path; its own
  `set.label` is the caption "Card Set", and reading that labelled every set
  "Card Set"), not a lookup table, so a
  newly synced set names itself like every other filter value. Riftcodex's
  `set.label` is no longer read: only the retired promo rows carry that shape,
  and `offeredCard` leaves them out (checked against production, 23 October
  2026). A source that nests the label anywhere else shows its sets as bare
  codes, so a new adapter means a new path here. Ordered
  by **name**, not code: codes read as no order at all, and a set's name is
  what anyone looks for.
- **Sorting is `?sort=` over set, played ("Most played", see below), name,
  energy, type and rarity.** `CARD_SORTS` order is the dropdown's order, and
  "Most played" sits second because at the bottom of the list nobody found it.
  **The dropdown carries a visible "Sort" label inside its box.** Bare, "Most
  played" sat among the filters and read as one, as if it narrowed the results
  to popular cards, which was the only reading on offer once the controls
  stacked on a phone.
  **`/cards` opens on most played** (`DEFAULT_CARD_SORT`): someone browsing
  cards is usually choosing what to cube, and "what does everyone run" is the
  most useful first screen. **The editor's browse view stays on set order**,
  because `searchCards` itself still defaults to it and only `/cards` opts in,
  passing the default to the filter bar so its dropdown shows the order the
  results are in. A sort someone *chose* is always written to the URL, never
  dropped as "the default", since the two pages disagree about which that is;
  otherwise picking Set order on `/cards` would revert on page two. Rarity
  and type rank against the canonical lists rather than sorting alphabetically,
  and **`CARD_TYPE_ORDER` is not `CARD_TYPES`** — the latter is display
  vocabulary including "Champion Unit" and "Signature Spell", which are a `type`
  plus a `supertype` and match no row's `type` column, so ranking against it
  would drop every card into the fallback bucket. Every ordering ends with the
  printed order as its tie-break, since 220 cards share cost 2.

- **`cards.tags` is the type line's trait half**, and it mixes three unrelated
  things: where a card is from (Ionia), what it is (Pirate, Dragon) and which
  champion it belongs to (Ahri). 127 distinct values, 95 of them champion names.
  The trait dropdown groups them — a flat list is one nobody finds "Pirate" in —
  and the grouping is *derived*: `REGIONS` is the only enumerable set, a tag
  that also appears in `cards.champion` is a champion tag, and the rest are
  ordinary traits. A new set's new creature type therefore needs no code change.
  Free-text search matches tags too (`array_to_string(tags, ' ') ilike`), since
  people type them the way they read them — "PILTOVER", not "Piltover" — while
  the dropdown filter uses exact array containment so "Zaun" can't also match a
  future "Zaunite". `keywords` is empty on every row and is not searched.

- **Below `sm` the filters fold behind one button.** The eleven controls took
  three rows on a phone, so the first screen was filters with no cards on it.
  Now the search box stays, and a single "Filters" button opens and closes every
  dropdown together, showing a count of the active groups so a closed panel
  never hides that results are narrowed; the result count moves beside it. It
  is client state rather than a URL parameter (how you are looking, not what
  you are looking for), and it stays open across filtering because the bar
  stays mounted. From `sm` up nothing changes, and the rule below still holds.
- **The filter bar's controls are fixed-width, and the page always reserves a
  scrollbar.** Both exist because adjusting a filter made the whole page
  twitch, and the causes were three separate things — measured, not guessed:
  a menu button grew with its selection (`Sets` 65px, `Riftbound Organized Play
  Promotional Cards` 321px), pushing every control right and tipping the bar
  onto another row; the Clear button appeared the moment a first filter was
  ticked, reflowing the row; and filtering to a short result removed the
  scrollbar, widening the viewport by 15px so every centred container slid
  sideways (`clientWidth` 1425 → 1440). So: `MENU_BUTTON_W` on every menu with
  the label truncating, Clear always occupying its slot (`invisible`, not
  unmounted), a fixed-width result count, and `overflow-y: scroll` on `html`.
  `scrollbar-gutter: stable` **alone did nothing** — it computes to `stable`
  but reserves no space while both `html` and `body` are `overflow: visible`,
  because then the viewport is the scroller and there is no gutter to reserve.
- **The bar is two deliberate rows, not one that wraps.** Its eleven controls
  want ~1489px against 1377 available, so a single row wrapped — and *where* it
  wrapped moved as labels changed width. Splitting it (text search above,
  filters below) makes the height a constant. Because every control is now a
  fixed width regardless of selection, the second row's wrap points at narrower
  viewports no longer depend on the filters either, which is the property that
  matters: a filter change must never change the layout.
- **The controls show what the reader just chose, not what the server last
  rendered.** `CardFilterBar` reads its filters through `useOptimistic` over
  the `active` prop and sets them inside the navigation's transition, so a
  ticked box is ticked on the click rather than when the results arrive, which
  read as a click that had not registered. It also fixed a lost click: two
  quick changes used to build the second URL from the stale server value,
  dropping the first. The result count says "Searching…" while the page is in
  flight.
- Filter navigation must not throw away the reader's scroll position. `scroll: false` alone is not enough — the router still pulls the viewport to the top of the refreshed segment — so `CardFilterBar` captures `window.scrollY` before navigating and reapplies it when the transition settles.

## How often a card is cubed, on screen

The snapshot and its arithmetic belong elsewhere: the read is
[discovery.md](discovery.md)'s, and the rounding and floor rules are
`src/lib/card-popularity.ts`'s, asserted by `check:popularity`. What follows is
only how those numbers reach a page.

- **A client component receives a label, never a number.** `CardDetail` takes an
  optional `CardPopularityView` — one formatted string ("In 34% of cubes") and a
  href — and renders it as a bordered block **below** the caller's `footer`,
  with only the buy link (see "Buying a card from the detail box") under it:
  in the editor the Section picker and the remove buttons are
  why the box was opened, and outside it the Add control below is, and the
  statistics are context. Nothing on
  the browser side divides, rounds or decides a threshold, so the
  never-a-false-0% and never-a-false-100% rules cannot be reimplemented
  differently on each surface that shows the modal. A card nobody has
  cubed is **absent from the map** rather than present at 0%, so the block does
  not render at all and the prop stays optional: a surface that has not built a
  map is unchanged.
- **"Cards commonly cubed with {card}" is a plain text link, gated on the href
  being non-null**, which is
  how the distinct-owner floor reaches the UI: below it `popularityForCards`
  hands over a label and no link, so a pairing list that would really be a
  description of one or two people's cubes has no link to reach it. The
  destination is `cardPagePath`, and that page exists: a table, ranked by
  pairing strength, of the cards showing up alongside this one more often than they do in cubes
  overall, under a line saying how often the card itself is cubed and the
  card's Buy link (see "Buying a card from the detail box"), and above a
  one-line footnote giving the denominator: every cube with at least
  `STATS_MIN_CARDS` cards. That private cubes are counted and nobody is named is
  `/privacy`'s to say, not repeated on every card page. The floor is the same one the link checks, applied again in the route;
  what 404s there and why is [routes.md](routes.md)'s.
- **Each row of that table opens the same detail box the browser does.** The
  image and the name both open `CardDetail`, with its own popularity line, so a
  reader can judge a card without leaving the page; the arrow in the last column
  goes to that card's own page and is drawn only when it clears the owner floor.
  That is why `getRepresentativeCards` returns full `BrowseCard`s rather
  than a narrow row: the box shows rules text and full art, and fetching them on
  click would put a spinner where the reader is already waiting.
- **The "With {card}" and "Overall" dials are filled from the rounded label,
  never from a ratio.** `pairing-table.tsx` parses the fill back out of "46%",
  because an exact share of a small denominator (6/13) is a cube count by
  another name, and the browser must receive nothing more precise than what is
  printed. "under 1%" draws as a sliver and prints "<1%", making the same
  promise the label does: present means not zero.
- **The Pairing column ("3.1×") is what the table is sorted by, and it is the
  two printed percentages divided, not the exact lift.** `pairingStrength`
  divides the *rounded* labels to one decimal, reading "under 1%" as 1, and
  `commonlyCubedWith` sorts on that first, then exact lift, shared cubes and
  key. Two reasons. Sorting by exact lift while showing a rounded ratio put
  "3.1×" under "2.8×", which reads as a broken order; and an exact ratio of
  small counts would disclose them, which is what the percentages exist to
  prevent. Which cards make the list is unchanged: lift above 1, with
  `MIN_SHARED_CUBES` support.
- **That page's URL is resolved forwards, never parsed.** Slugifying is lossy —
  Kai'Sa becomes `kaisa`, and a legend's slug carries the champion its `name`
  column does not — so `findCardByPath` builds the path for every card and
  compares, rather than trying to turn a slug back into a name. The consequence
  is the one worth having: the canonical spelling is the *only* one that
  resolves, so `/cards/Unit/Kaisa` 404s instead of becoming a second URL for one
  page. It costs a whole-pool read, `getCardIdentities`, memoised on
  `CARD_POOL_TTL_MS` like the filter options, shared across instances behind
  that for an hour ([page-speed.md](page-speed.md)), and wrapped in `cache()` as
  `loadCardIdentities` because the layout, the metadata and the page each ask
  for it. `check:printings` asserts those paths are unique across the pool and
  identical across a card's printings: a collision would make one of the pair
  unreachable and let pool order decide which.
- **The map is built for the cards a page actually renders, and never for the
  pool.** Keyed by printing id, because the modal opens a *printing* while
  popularity is a property of the card. `/cards` folds it into the existing
  `Promise.all` over the page's results; the cube page builds it over the
  maybeboard rows or the cube rows depending on the tab, and only when the tab
  shows cards at all; the editor builds it over the browse results in browse mode
  and over `rendered` otherwise, and only in the three modes with a modal to put
  a line in; a card page builds it over its pairing rows. Two reasons it is not built wider: at most sixty cards are on screen
  against a snapshot covering every qualifying cube, and — the part that is not
  an optimisation — **`PopularitySnapshot` must never cross to the browser**,
  because it carries per-cube card lists for cubes their owners marked private.
  `popularityForCards` is the reduction that makes the value safe to serialise,
  so a new surface calls it rather than passing the snapshot down.
- **`sort=played` ships the counts as one bound `jsonb` parameter.** It is the
  only ordering whose key is not a column: `orderFor` reads
  `$1::jsonb ->> collapseKeyOf(name, type)`, coalesced to 0 for everything the
  snapshot does not mention. One parameter whatever the pool size, and — the part
  that matters — the values stay **bound**. The obvious alternative, a
  `CASE WHEN name = '…'` ladder built by concatenation, would put names that come
  from a synced source straight into SQL text. Ties break on **name** and then the
  printed order, because past the staples most of the pool shares a count and
  alphabetical beats whatever the plan happens to return.
- **The snapshot is imported lazily, inside `runSearchCards`.** A static
  `import` of `queries/discovery.ts` here closes the cycle
  `cards → discovery → cubes → cards`, which ESM resolves by handing one module a
  half-initialised import and failing at some unrelated line. It is awaited in
  `runSearchCards` rather than in `orderFor`, which has to stay synchronous.
- `check:card-filters` asserts the ordering against the snapshot itself, because
  both halves of that lookup fail *quietly*: a key that never matches coalesces
  to zero for every row, which is a page in plain alphabetical order and reads as
  a choice rather than a fault.
- **The page behind an open detail box does not scroll**, on any width: a
  wheel or swipe used to move the grid underneath, so closing the box found you
  somewhere else. `CardDetail` sets `overflow: hidden` on `html` while open and
  restores it on close, and the box's own scroller is `overscroll-contain`.
  Nothing shifts sideways because `html` keeps `scrollbar-gutter: stable` (the
  rule above), which still reserves the scrollbar's width under `hidden`.
  **Do not add padding to compensate**: `clientWidth` reads as though the
  gutter vanished, but measured by element position the page does not move,
  and padding shifted it the other way.

## Adding to a cube from the detail box

Outside the editor, the detail box on `/cards` and on a card page carries
`AddToCube` (`src/components/add-to-cube.tsx`) as its `footer`: "Add to {cube}
· Change" and an Add button, for a signed-in owner. Signed out, it renders
nothing and sends no request.

- **Whether to show the control is decided at render; which cube it targets is
  resolved when the box opens.** Both pages read `loadViewer()` in their
  existing `Promise.all` and pass `signedIn` down through `CardGrid` /
  `PairingTable`. That costs nothing, because the nav already asked in the same
  request (see [page-speed.md](page-speed.md)). The target stays lazy:
  `addTargetAction` answers with the target cube and how many copies of the
  card it holds, counted across printings by `base_id`, in one request on open,
  because most visitors never touch the control. The split exists because the
  first version decided everything on open and rendered nothing while it
  waited, so the control's two rows arrived about a second later and the box,
  which is vertically centred, visibly jumped. **Every signed-in state
  (loading, failed, no cube, ready) renders the same two rows** (`Rows`: a
  `min-h-9` row and a `min-h-4` hint line), loading as "Add to" with a
  skeleton and a disabled Add, so the box keeps its height and position from
  open to resolution. A new state must keep that shape.
- **The default is the cube the reader last had open, and the server decides
  whether that still counts.** The editor page renders `RememberCube`, which
  writes the cube id to `localStorage` (`cubebound:last-cube`); choosing or
  adding writes it too. That value is a per-device convenience and nothing
  more: `addTargetAction` re-checks it with `canEditCube` like any id from a
  client, and falls back to the owner's most recently edited cube,
  `listCubeChoices(ownerId, 1)`. Storage access is wrapped in `try`, because it
  throws in some private windows.
- **The full list loads only when the reader presses Change.** Most people are
  adding to one cube, and it is already on screen, so `listCubeChoicesAction`
  waits to be asked; `cubeCopiesAction` re-reads the count after a switch.
  `listCubeChoices` is deliberately not `searchCubes`: a picker shows no card
  count and no cover, and those are what that query costs.
- **Add counts the copy and says "Added" on the click**, then confirms with
  the server; a refusal or a dropped request takes the copy back off and shows
  why. Waiting on the action's auth, ownership, insert and change log before
  answering was pure delay for one row whose outcome the reader can see. The
  button stays live, since each press is its own copy.
- **The add itself is the editor's `addCardAction`**, so this is one more add
  path under the guards [cube-editor.md](cube-editor.md) describes rather than a
  new one: ownership, suspension, the token refusal, the default section and the
  change log all apply unchanged. Every call in the component catches a rejected
  promise, per the root rule.

## Buying a card from the detail box

`CardDetail` ends with a "Buy on TCGplayer" link, built by `tcgplayerBuyUrl` in `src/lib/buy-links.ts`, and a card's own page
carries the same link in its header. Both render `BuyOnTcgplayer` from
`card-visuals.tsx`. Where it may appear, and that this was the owner's call, is
in the tips bullet of [chrome-and-theme.md](chrome-and-theme.md); how it works
is here. The heading keeps its name because code comments cite it.

- **The link is the last block in the box, rendered by `CardDetail` itself and
  never passed in through a caller's `footer`.** Order is the caller's
  controls, then the popularity block, then the link: buying is the least
  central reason anyone opened the box. Living in the component is what puts it
  on every surface that opens one (the `/cards` box, a card page's pairing
  rows, a public cube's text and visual views, the editor's cube tabs and
  `?mode=browse`) and keeps it off everything that does not (hover previews,
  draft screens, the end screen, home, Explore, profiles). A link moved into
  one caller's footer would vanish from the others without an error.
- **A card's own page renders `BuyOnTcgplayer` in its `<header>`, under the
  intro line, by the owner's decision on 17 December 2026.** It is the same
  component the box renders, not a second anchor, so the code, URL and `rel`
  rules below cannot diverge between the two. Its product id is the
  representative printing's, the one the `/cards` box links, so both land on
  the same product. That printing comes from the page's existing
  `getRepresentativeCards` call, with the page's own key prepended and split
  back off before anything else sees the list, so the link costs no read. The
  one difference: a page with no pairing rows used to skip that call, and now
  reads the pool, which is memoised and shared (see
  [page-speed.md](page-speed.md)). Unlike the box, **this link is
  server-rendered**, so it is in the HTML a crawler sees; what that means for
  search is [share-previews-and-seo.md](share-previews-and-seo.md)'s.
- **The box shows no affiliate disclosure beside the link, by the owner's
  decision on 17 December 2026.** It shipped with a line under the link
  ("Affiliate link: cubebound.gg may earn a commission..."), which the owner
  removed because no other site displays one so prominently. The owner was
  told the cost first: TCGplayer's partner guidelines (seen only as a search
  snippet, the page itself answering 403) say the partnership "must be
  disclosed in an unavoidable way", and FTC guidance expects a disclosure near
  the link, so the realistic risk is removal from the programme and withheld
  commissions. A small inline "Affiliate link" tag and "(affiliate)" in the
  link text were both offered and declined. `/privacy` still describes the
  link and TCGplayer. The card page's link carries none either. Do not restore a disclosure, or remove the `/privacy`
  description, without the owner asking.
- **No affiliate code means no link, not an untagged link.**
  The code is `NEXT_PUBLIC_TCGPLAYER_AFFILIATE_ID`, which is public by nature
  since it sits in every href, and inlined at build, so changing it needs a
  redeploy. Unset is the intended state for dev, CI and previews. An untagged
  link would be unpaid promotion. **A Vercel
  Production build without it fails in `next.config.ts`**, because a missing
  code makes the feature disappear silently and the build is the one place that
  can notice.
- **The link is an Impact tracking link that deep-links to a TCGplayer
  product page, or a search when there is no product.** TCGplayer's programme runs through Impact, whose "Create a link"
  gives a short link `https://partner.tcgplayer.com/<code>`; the variable holds
  that code, the part after the slash. The helper builds
  `https://partner.tcgplayer.com/<code>?u=<encoded TCGplayer URL>&subId1=<surface>`,
  and Impact records the click and redirects to the `u` destination with
  `irclickid`, `irpid` and `utm_*` appended, as verified by following the
  redirect on 17 December 2026, and again on 22 December with `subId1`
  attached, for a product page and a search. `subId1` is what lets Impact's
  own purchase records say which kind of place a sale came from, since the
  link sends no referrer. It is not echoed in the landed URL, Impact keeping
  it server-side, so **that Impact stores it is not yet confirmed**: its
  click report grouped by Sub ID 1, or the Impact API import, is where it
  will show. **Do not link to a landed URL carrying an
  `irclickid` instead**: that id is minted per click, so a pasted one credits
  every visitor to a single stale click. A code that is not letters and digits
  is treated as unset, so the variable can never rewrite the path or add a
  parameter. Everything format-specific is the constants in `buy-links.ts`,
  which `check:buy-link` reads rather than restating, so a format change is one
  edit the check follows.
- **It opens the product page of the printing the box shows, like Cube
  Cobra's, by the owner's decision on 17 December 2026.** The id is
  `cards.tcgplayer_product_id`, which rides in `browseColumns` so the link
  costs no read. So it is the exact printing in a cube, and the representative
  printing on `/cards`, in a card page's pairing rows and in its header; an alt-art printing
  links to its own product. The sync writes the column, choosing the printing's
  own product or else its `base_id` printing's, never a retired promo's (see
  "TCGplayer product ids" in [card-data.md](card-data.md)). The Riot gallery
  feed carries no product id, which is why it comes from a second source at
  all.
- **With no product id it searches Riftbound for the card's display name,
  `cardPageName`.** Null is a real value, not a gap to backfill: a printing
  TCGplayer has not listed yet, or whose name the sync refused to match, gets a
  search rather than a guessed product. The search is scoped to the Riftbound
  product line so another game's card of the same name cannot come first. An
  id that is not a positive whole number is treated as null.
- **`rel="sponsored noopener noreferrer"`, matching the Ko-fi links.**
  `sponsored` marks it as paid for search engines. Impact credits the click in
  its own redirect, not from the referrer, so nothing needs the referring
  origin and the link sends none. It opens in a new tab because in the editor
  the staged edits live in this one.
- **The helper takes the card's name and product id, the code, and a surface
  from the closed list `BUY_SURFACES` in `buy-links.ts`, nothing else**, so no
  cube, user or page can reach the URL however a caller is placed (the product
  id belongs to the printing, not the page), and it costs no read: everything
  comes from the `BrowseCard` the box already holds. **The surface is checked
  against that list at runtime, not only by its type**, because it goes to a
  third party and the types vanish at runtime: a slug cast past them, or
  `cube`, which is the cube form's alone, yields no link rather than a link
  carrying it.
- **Each press is counted as `buy_click`, so `BuyOnTcgplayer` takes a required
  `surface`**: `card_page` from the card page's header, `card_detail` from
  `CardDetail`. The same value travels in the link as `subId1`, so Vercel's
  count and Impact's purchases split the same way; the event otherwise never
  touches the URL. Its properties and why it is sent from the browser are in
  the registry in [monitoring.md](monitoring.md).
- **`check:buy-link` renders the real `CardDetail` and `BuyOnTcgplayer`** with
  the variable set and unset, because the box sits behind client state and no
  HTML check against the dev server can see it, and the card page needs a
  database while dev has no affiliate code, so its served HTML has no link to
  find. For the page it instead reads `page.tsx`, comments stripped, and fails
  unless `<BuyOnTcgplayer` sits inside its `<header>` with
  `surface="card_page"`; the product id passed is left to review. The click
  handler is not in rendered markup either, so the `buy_click` wiring is also
  read from source. On both the helper's URL and every rendered href it
  asserts the tracking host, the code as the only path segment, `u` and
  `subId1` as the only parameters, `subId1` naming the right surface, and a
  destination that is the product page for a valid id, or the Riftbound
  search with only `q`, equal to `cardPageName`, for a null or invalid one. A
  malformed code, or a surface off the list, must yield no link. It also tests the sync's product
  matcher against literal tcgcsv shapes, with no network. It also fails if any file in `src/` other than
  `buy-links.ts` mentions `tcgplayer.com`, which keeps the format in one place.

## Buying a whole cube

A cube's header carries a **Buy** button that sends the cube's card list to
TCGplayer's Mass Entry, which turns a list into a cart. It is `BuyCube` in
`cube/[username]/[slug]/buy-cube.tsx`, on the public page between Share and
Draft and on the editor's header, and it opens a menu: a sheet from the bottom
on a phone, a dropdown on desktop, which is the design the owner chose from
mockups on 18 December 2026. Why a cube page may carry it is in the tips bullet
of [chrome-and-theme.md](chrome-and-theme.md); how the phone row lays it out is
in [cube-access.md](cube-access.md); what it sends and what it keeps back is in
[security.md](security.md).

- **It is a real form POST to `store.tcgplayer.com/massentry`, not a link,
  because a cube does not fit in a URL.** A link through the affiliate host
  carrying the list as `c=` worked for a small list, and even preselected
  Riftbound, but measured on 17 December 2026 a 300-card cube (8.8k characters)
  made Impact's redirect answer 400, and an 11k-character URL straight to
  TCGplayer answered 414. The form posts two fields, the list (`c`) and
  `affiliateurl`, the short tracking link
  `https://partner.tcgplayer.com/<code>?subId1=cube`, and the landed URL
  carried our `irpid`, so the click is credited; checked again on 22 December
  2026 with `subId1=cube` attached, an untagged post alongside as the
  control. The surface is a constant in `tcgplayerMassEntryForm`, never a
  parameter, so no caller can pass anything through it. The field names and
  the URL are constants in `buy-links.ts`, read by `check:buy-link`.
  It opens in a new tab, for the same reason as the card link: in the editor
  the staged edits live in this one.
- **The list is built at click time and never stored or prepared ahead.**
  TCGplayer keeps the posted list, 301s to `massentry?loaddata=<uuid>` with
  Impact's click parameters attached, and that id expires within minutes, so
  a saved or cached Mass Entry URL would be a dead link by the time anyone
  opened it.
- **The page opens with Magic selected in the product line box, whatever is
  sent.** That is the cost of the form route; the link route preselected
  Riftbound only because it could not carry a real cube. Switching the box to
  Riftbound keeps the list, so the menu says so: "If TCGplayer opens on Magic,
  choose Riftbound in the product line box." Do not drop that line while the
  behaviour holds.
- **The list is `N Name` entries joined by `||`, one per card name**, built by
  `massEntryText` from `buyListEntries` in `src/lib/cube-cards.ts`. Each card is
  named by `cardPageName`, so every printing of a card folds into one entry and
  a legend reads "Champion, Title", which is how TCGplayer names its products.
  A `|` or line break inside a name is dropped so it cannot split an entry. The
  maybeboard is left out, being a shortlist rather than the cube, and so are
  tokens, the same rule Clone follows.
- **Two choices: "Main deck cards" and "Everything, with legends and
  battlefields".** The first counts the main section only; the second every
  section but the maybeboard, runes included. Main is the default when the
  cube has any.
- **It costs no read.** `buyListEntries` runs on the server over rows both
  pages already load, and the entries arrive as a prop.
- **Submitting the form is counted as `buy_click`** with `surface` `cube` and
  the list chosen as its `target`, from `BuyCubeForm`'s `onSubmit`; the
  registry is in [monitoring.md](monitoring.md).
- **No affiliate code means no button**, the same rule as the card link: the
  pages skip building the list, `BuyCube` renders nothing, and
  `tcgplayerMassEntryForm` returns null, as it does for a malformed code or an
  empty list.
- **It is gated on `canUseCube`, not `canViewCube`**, like an export: sending a
  cube's list elsewhere is using it, so a hidden cube or a suspended owner's
  cube shows no Buy button even to its owner. Why the two differ is
  [moderation.md](moderation.md)'s.
- **`check:buy-link` renders `BuyCubeForm`**, the menu's body, exported for
  exactly that, and reads both cube `page.tsx` files for `<BuyCube` and
  `canUseCube(`, for the same reason it reads the card page: the pages need a
  database and dev has no affiliate code. What it asserts is in
  [checks.md](checks.md).
