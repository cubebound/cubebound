# Share previews, crawling and SEO

- **Every shared link renders a preview image**, drawn by Next's `ImageResponse`
  at `opengraph-image.tsx` — site-wide, per cube and per profile, with the
  shared pieces in `src/lib/og.tsx`. The whole product is "share this URL", so
  the share itself was the one surface with no design on it.
- **`ImageResponse` is Satori, not a browser.** Flexbox only; a `div` with more
  than one child *must* declare `display: flex` or it throws at request time.
  No CSS variables (a token renders as an empty string), no
  `text-overflow: ellipsis` — hence `clamp()` — and **no WebP**. Handing Satori
  a WebP kills the render worker rather than failing softly, which is why
  `cardShareImage` asks the CDN for `fm=jpg` while everything else asks for
  `fm=webp`. That one took a 500 with an empty response body to find.
- **A private cube's preview is the generic card.** The route is public and
  unauthenticated — a scraper has no session — so rendering its name would leak
  it to anyone who guessed the URL, which is exactly what the page's 404
  prevents. Unlisted cubes *do* get their real preview: they are meant to be
  shared by link, and a link that previews as nothing defeats the point.
- **The site-wide card draws the home hero's fan**: `loadHeroCards`, the same
  daily picks ([discovery.md](discovery.md)), refetched through `cardShareImage`
  because the hero's `src` is WebP. **It is three cards or none**, since a fan
  of two reads as a mistake, and any failure (database, snapshot, CDN) degrades
  to a text-only card with a large mark rather than a 500, which a scraper would
  cache. **Everything that matters sits down the centre**, because Google's
  result thumbnail is roughly a square centre crop of the `og:image`; the
  tagline at full width is for the platforms that show all of it.
- Previews carry `s-maxage=86400, stale-while-revalidate=604800`. Rendering one
  costs a DB read plus a fetch of the cover art (three, for the site-wide fan),
  and chat clients re-scrape.
- **`metadataBase` is resolved per request** from `resolveSiteUrl`, the same
  helper the magic links use. Scrapers only fetch absolute `og:image` URLs, so a
  wrong base means no preview at all — and production, previews and localhost
  each need their own.
- The root layout sets a title template (`%s · cubebound.gg`), so page titles
  must **not** repeat the suffix.
- `robots.ts` disallows the per-account routes, which would otherwise be
  indexed as a dozen copies of the login page. Individual cubes are not listed
  there: unlisted ones carry their own `noindex` from `generateMetadata`, which
  is where a per-cube decision belongs. `sitemap.ts` lists public cubes and
  their owners via `listPublicCubesForSitemap`, and degrades to the static pages
  rather than 500ing. That query keeps its own narrow select but filters through
  the shared `conditions()`, so what the sitemap advertises is decided by the
  same rule every other listing uses, moderation included (see
  [moderation.md](moderation.md)), rather than by a second copy of it. The owner
  entries are derived from those same cube rows, so a cube that drops out takes
  its owner's profile with it.
- **`robots.ts` also disallows URL variants and the tool routes under a cube,
  to save compute rather than to hide anything.** Every route is dynamic, so
  each variant a crawler fetches is a full render plus a middleware invocation
  against the Vercel CPU budget ([monitoring.md](monitoring.md)), and the
  canonical below already makes the bare path the one indexed. The variants
  are a cube's `?tab=` and `?view=`, `/cards` and `/explore` with any query,
  and a profile's `?q=` and `?page=`; the tool routes are draft (which covers
  `draftmancer.txt`), edit, settings and `pack.png`, each per-viewer, a 404
  for a crawler, or a download. **Bare pages, card pages and every
  `/opengraph-image` must stay allowed, because Twitterbot obeys robots.txt.**
  A first draft used `/u/*?`, which matched `/u/<name>/opengraph-image?<hash>`
  and would have broken profile link previews on X; that is why the profile
  rules name their parameters. Next's preview hash is bare hex with no `=`, so
  no parameter-naming rule can match a preview. `check:share-previews` matches
  rules the way Google and X do (`*` is any run, a rule is a prefix) and fails
  if one catches an advertised `og:image` or a bare cube or profile page, or
  if a cube's `?tab=` variant stops being disallowed.
- **Every indexable route declares a canonical, and it is always the bare
  path.** Each one has query-string variants serving the same content — `?view=`
  and `?tab=` on a cube, the whole filter surface on `/cards`, `?q=`/`?sort=`/
  `?page=` on `/explore`, and the `?code=…` auth near-miss on `/`. Without a
  canonical each variant is a separate URL competing with the others, and on a
  site this size the signal is thin enough already. Nothing is lost by
  consolidating: every page worth crawling is in the sitemap, and the robots
  rules above keep crawlers from fetching most variants at all. Canonicals resolve
  against the per-request `metadataBase`, so a preview deployment self-references
  rather than claiming to be production. **A private cube returns before this**,
  from the same early exit that keeps its name out of a link preview, so the
  canonical cannot confirm a guessed slug either.
- **A cube's `<title>` names the game, not just the cube** — `"<name> —
  Riftbound cube by <owner>"`. A cube's own name carries none of the words
  anyone searches, which is the same reason the homepage stopped being the bare
  brand. Its `<meta name="description">` is the owner's own description passed
  through `metaDescription`: free text written for the page, so whitespace is
  collapsed and it is clipped at the last whole word inside 155 characters
  rather than cut mid-word by the search engine.
- **The sitemap has a thin-content floor: `SITEMAP_MIN_CARDS` (20).** A
  near-empty cube's page is a name, a byline and nothing to read, and on a site
  this size a handful of them is a large share of everything indexable — two
  abandoned test cubes were a sixth of the sitemap. Submitting a URL is a claim
  that it is worth reading, so the sitemap makes that claim only where it is
  true. The cubes stay public and reachable either way; this is about what is
  *advertised*, not what exists.
- **The sitemap also lists every card page that exists**, from `cardPagesFor` —
  the same owner floor the page's own layout 404s on, so the sitemap cannot
  advertise a URL the page refuses, which would be a crawl error counted against
  the whole domain. They are gathered in their **own** `try/catch`, not the
  cubes': a whole-pool read is the likeliest thing on that route to fail, and one
  shared catch would drop the cubes along with them. **They carry no
  `lastModified`.** Nothing records when a percentage last moved, and a date
  taken from `Date.now()` would tell a crawler every card page changed on every
  crawl, which is a worse claim than no claim at all.
- **A card page's title is `"Cards commonly cubed with <name> — Riftbound cube
  stats"`**, since "cards commonly cubed with" is the question someone would
  type and the card's name alone carries none of the rest. Its description goes
  through the same `metaDescription`, which now lives in `src/lib/meta.ts`
  because the cube page and these pages both call it, and its canonical is bare
  like everything else. **It has no `opengraph-image`**, so a share falls back to
  the site-wide card: there is no cover art and nothing cube-specific to draw,
  and a per-card render would cost a DB read and a card-art fetch for every card
  page a chat client re-scraped, where every card page shares the one cached
  site-wide render. **Its header carries a server-rendered "Buy on TCGplayer"
  link**, the first affiliate link a crawler meets in SSR HTML (the detail
  box's never renders on the server), and `rel="sponsored"` is what keeps it
  from passing ranking signal; it must not lose that token.
- **Page titles carry the words people search, not just the brand.** The
  homepage default was `cubebound.gg`, which ranked for nothing because nobody
  searches a brand they have not heard of; it is now
  "Riftbound Cube Builder & Draft Simulator · cubebound.gg". The title template
  still appends the suffix to every other page, so page titles must not repeat
  it. `/guides/riftbound-cube-drafting` exists as the one page that explains the
  format rather than serving the tool — a crawler meeting only a login wall and
  a list of other people's cubes has nothing to understand the site by.
  `/guides/draftmancer` is its sibling for the multiplayer path, linked from the
  home page beside it. Both make no database call and so have no `loading.tsx`:
  there is nothing for a skeleton to stand in for. **A new guide goes in the
  sitemap's static list**, which is hand-written.
- **`/privacy` describes what the code actually does, so it changes with the
  code.** Its cookie list is the sign-in cookies plus `THEME_COOKIE`,
  `CUBE_VIEW_COOKIE`, `CARDS_PER_ROW_COOKIE` and `BACKUP_NOTICE_COOKIE`, and the
  page states the count in prose ("we set five
  kinds of cookie"), so **adding one is a two-line edit there, in the same
  commit**; "analytics"
  is the Vercel Analytics component in the root layout plus the custom events
  [monitoring.md](monitoring.md) lists, whose every property the page names;
  and its deletion
  section points at the self-serve button on `/settings` and names the one
  record that survives a deletion. Dishonesty is that page's only real failure
  mode: promising a button that does not exist, building one it never mentions,
  and implying every trace is gone are all the same fault.
  **Any change to how deletion behaves moves that section and the "Your data"
  paragraph on `/settings` in the same commit**; what actually survives is
  [moderation.md](moderation.md)'s to describe. **The same holds for anything
  the site computes across other people's cubes**: "What we store" states that
  private cubes are counted into site-wide statistics and what is published from
  them, so a change to what that reads or discloses moves the paragraph and
  `LAST_UPDATED` with it — the read is [discovery.md](discovery.md)'s.
  **The same holds for the TCGplayer buy links**: the headline names them,
  a card's link and a cube's Buy button, as the site's only advertising, and
  "Who else is involved" lists TCGplayer, what it learns on a click (from
  either, that the visit came from us, through the affiliate code, and which
  kind of place on the site it came from, a card's own page, a card's details
  or a cube's Buy button, but not which page, card or cube; from the cube's
  button also the names and counts of its cards, and not the cube's name,
  address or owner) and that it and its
  network may set their own cookies. A change to `src/lib/buy-links.ts` that alters
  what a click sends, or adds a placement or a party, moves both and
  `LAST_UPDATED` in the same commit. **The traffic runs the other way too**: the
  same item says the affiliate network reports purchases made through our links
  (when, how much, what was bought and our commission, but not who bought) and
  that we keep none of the location details it includes, so a change to what
  the Impact import stores ([monitoring.md](monitoring.md)) moves it as well.
- **A cube's cover art is a card in that cube** (`cubes.cover_card_id`), picked
  on the settings page. Restricted to cards the cube holds, because a cover is
  meant to say what the cube *is* rather than be an arbitrary image slot.
  Unset falls back, so a cube shows art whether or not anyone chose one. **The
  fallback is a card from the legends, main and battlefields sections picked by
  `md5(cube id || card_id)`**: seeded per cube, so it holds still between
  requests (previews are CDN-cached, and the thumbnail must match them), yet
  differs from cube to cube. It used to take the first legend by set and
  collector number, which made nearly every uncovered cube the same Kai'Sa. The
  cost is that adding or removing cards can change an uncovered cube's art; a
  chosen cover never moves. That resolution is **one SQL fragment**, `cubeCoverImageSql`, shared by
  the share previews and by every cube list: as a correlated subquery a list of
  twenty selects its covers in the same round trip, and one definition means a
  cube's thumbnail and its link preview can't come out as different cards.
- Cube lists show the cover cropped to a **4:3 window**, not the card's own
  shape — a list mixing portrait units with landscape battlefields has a ragged
  left edge, and on a 5:7 card a 4:3 window is about 54% of the height, which
  is almost exactly the illustration. A square was tried first and caught the
  name bar and rules box, which reads as a cropped card rather than a cover.

## Where the route lives

- **`opengraph-image.tsx` stays at the `[slug]` segment, outside the group**, and
  the page therefore names it in `openGraph.images` by hand rather than relying
  on Next pairing a co-located file. Inside the group Next appends a
  group-derived suffix to the generated route (`/opengraph-image-7gn1ej`), which
  changes a URL scrapers have already cached *and* stops `middleware.ts`
  recognising a preview route by its `/opengraph-image` ending — that is the
  query-stripping redirect keeping the most expensive unauthenticated route on
  one CDN entry. `check:share-previews` asserts the advertised `og:image` and the
  directly-fetched one are the same bytes, which is what caught this.
