# Monitoring and quota

## Error monitoring and analytics

- **Error monitoring is Sentry. It is on in Vercel deployments and off
  everywhere else**, because it keys off `NEXT_PUBLIC_SENTRY_DSN`
  (`src/lib/sentry-options.ts`) and only Vercel sets it — so dev, CI and forks
  never report and need no account. Vercel sets it for Preview as well as
  Production, so a preview's events arrive in the same project under the
  `preview` environment ([environments.md](environments.md#what-a-preview-deployment-can-reach)). A DSN is public by design and grants
  nothing: it identifies a project to send *to*, which makes it a legitimate
  exception to the `NEXT_PUBLIC_` rule in the root [CLAUDE.md](../CLAUDE.md). An auth
  token is not, and must never carry that prefix.
  Session replay is off deliberately: replays record the DOM, which here
  includes other people's unlisted cube names. Its recorder code is also
  left out of the browser bundle, with the SDK's debug logging
  (`bundleSizeOptimizations` in `next.config.ts`), so visitors do not
  download what never runs; turning replay on means removing those flags. Traces sample at 10% (except on
  edge, where they are off, see below) to protect
  the free-tier quota — that rate is the dial to turn down first if quota gets
  tight, since a plain page load already sends session envelopes.
  `error.tsx` shows the digest Sentry indexes the event under, so a tester
  reading it out is enough to find the trace.
- **To verify Sentry from outside, watch the network, not `window.Sentry`.**
  The SDK is bundled as a module and never attached to `window`, so probing for
  a global reports "not installed" on a working deployment — which it did once
  here. The signal is requests to the project's `ingest.*.sentry.io` envelope
  endpoint: some on load, two more when an error is thrown.
- **Traffic measurement is Vercel Analytics**, mounted in the root layout and
  rendered only when `NODE_ENV === "production"` so local navigation doesn't
  fill the dashboard. It is cookieless, needs no consent banner under its
  current design, and is enabled per-project in the Vercel dashboard — the
  component alone collects nothing until it is. It reports the **pathname**,
  which for a cube is its URL, and an unlisted cube's URL is the secret the
  Referrer-Policy exists to protect. That is acceptable here only because
  Vercel already logs every request path as the host, so this adds no party
  that could not already see it. **The same reasoning would not cover a
  third-party analytics script** — moving to one means redacting cube paths
  through `beforeSend` first, the way session replay is off in Sentry.
- **Exports and Buy presses are counted as Web Analytics custom events, and
  this list is the registry.** The export events answer one question: are
  people other than a cube's owner taking it away to draft? `buy_click`
  answers another: which surfaces lead people to TCGplayer? Impact records the
  clicks and the purchases, and gets the surface too, as `subId1` on every
  link (see "Buying a card from the detail box" in
  [card-browser.md](card-browser.md)); the event adds the `target` and counts
  presses whatever Impact later credits. **The `surface` values are one list,
  `BUY_SURFACES` in `src/lib/buy-links.ts`**, which `buy_click`'s type is
  taken from, so the two can be joined by surface and cannot drift apart:
  changing a value changes both, and moves `/privacy` with them.

  | Event | Sent from | Properties |
  | --- | --- | --- |
  | `export_draftmancer` | `draftmancer.txt` route, on a served file | `viewer`, `seats` |
  | `export_pack_image` | `pack.png` route, downloads (`dl`) only | `viewer` |
  | `export_deck_list` | `draft/deck-export.tsx`, after a clipboard write | `board` (`main` \| `side`) |
  | `buy_click` | `trackBuyClick` in `src/lib/buy-click.ts`, on a Buy press | `surface` (`card_page` \| `card_detail` \| `cube`), `target` (`product` \| `search` \| `main` \| `all`) |

  `viewer` is `owner`, `signed_in` or `anonymous`, from `canEditCube`. Adding
  an event or a property also moves `/privacy` (see
  [share-previews-and-seo.md](share-previews-and-seo.md)). **No event carries a cube slug, cube id or username.** The
  pathname reasoning above covers what Vercel sees incidentally as the host; it
  does not cover fields we choose to send, and an unlisted cube's URL is its
  secret. **An event carries at most two properties**, to stay inside Pro's
  per-event property limit, which is why `viewer` is listed first.
- **The two route events are sent server-side by `recordExport`**
  (`cube/[username]/[slug]/export-request.ts`), because an ad blocker drops the
  browser beacon and a click would count downloads that then failed. It is
  called only once the response body exists, never inside `readExportRequest`,
  so a 404, 400 or 401 is never counted. `after()` sends it once the response
  has gone, so a slow insights endpoint never delays a download.
  **Only `user-agent` and `x-forwarded-for` are forwarded to `track`**:
  `@vercel/analytics/server` copies any `cookie` header it is handed onto its
  own POST, and the cookie on these requests is the Supabase session. The deck
  list has no request to hook, so it is client-side; what that costs is in
  [draft.md](draft.md).
- **`buy_click` is client-side because the click leaves the site**: there is
  no response of ours to hook. The card link and the cube form both open a new
  tab, so the page stays alive behind it and the beacon is not cut off. It
  undercounts the way the deck list does, since an ad blocker drops it: read
  it as a split between surfaces, not a total. `surface` is
  which control was pressed: a card page's header link, the link at the foot of
  `CardDetail` (every surface that opens the box), or Buy this cube. `target`
  is where it went: for a card, `product` or `search`, decided by
  `isTcgplayerProductId` in `buy-links.ts`, the same test `tcgplayerBuyUrl`
  uses, so the event cannot disagree with the link; for a cube, the list
  chosen, `main` or `all`. Vercel records the page path with it, as for a page
  view, which the pathname reasoning above covers. **Vercel counts presses;
  Impact counts the clicks that reached TCGplayer and the sales they made**,
  and those are imported daily, under "Affiliate performance (Impact)" below.
- **Server-side events need `VERCEL_WEB_ANALYTICS_ENDPOINT` set for Production
  to `https://cubebound.gg/_vercel/insights/event`.** `track` posts to that
  variable or else to `VERCEL_URL`, and in production `VERCEL_URL` is the
  `*.vercel.app` host, which Deployment Protection (Vercel Authentication, on
  for every deployment except custom domains) refuses. A full `https` value is
  used as-is. **Without it the events fail silently**: the error reaches only
  `console.error` in the runtime logs, and the dashboard simply shows no
  server events. Locally there is no `VERCEL_URL`, so `track` sends nothing and
  logs `[Vercel Web Analytics] Track "…"` to the dev server console, which is
  how to check a change.

## Current state

- **Sentry is on in production.** `NEXT_PUBLIC_SENTRY_DSN` is set in Vercel and
  verified sending: a page load produces envelopes to the project's ingest host,
  and a deliberately thrown error produces two more. Client and edge/server
  capture share the same options, bar tracing on edge. `SENTRY_ORG` /
  `SENTRY_PROJECT` / `SENTRY_AUTH_TOKEN` are still unset,
  so stack traces are minified — those three additionally get readable ones, and
  **`SENTRY_AUTH_TOKEN` is a real secret**, unlike the DSN.
- **`instrumentation.ts` and `instrumentation-client.ts` live in `src/`, beside
  `app/`, never at the repository root.** Both sat at the root from Sentry's
  first deploy in August 2026 until December, and server-side Sentry was off in
  production the whole time with nothing failing. Next's build registers
  convention files only in the directory above `app/`, so it never listed the
  root file as a required server file and Vercel never packaged it; Turbopack
  still compiled it into `.next/`, so a local build and `next start` looked
  fine, and at runtime Next swallows the `MODULE_NOT_FOUND`. `register()` never
  ran, so neither did `Sentry.init` nor `onRequestError`, and every
  `captureException` and `captureMessage` in server code was a no-op. The
  browser kept reporting because `instrumentation-client` is found by a
  separate lookup, which is what hid it. `check:conventions`
  ([checks.md](checks.md)) now fails a build that puts either file back.
- **Check Sentry for a class of event that should exist, not only for the
  errors that do.** That is how the above was found: in 90 days, zero
  `platform:node` errors and zero `http.server` transactions against thousands
  of browser pageloads. After any change to the Sentry setup, confirm that
  server errors and server transactions both still arrive.
- **Server transactions are span volume the quota never carried before.**
  Until the fix, browser traces were the whole of it; now about a tenth of
  server requests sends one too, at the sample rate above, so watch Sentry's
  usage after a deploy that moves traffic.
- **Vercel functions run in the database's region, and the two move
  together.** Production Supabase is in AWS us-west-2, so functions run in
  `pdx1`, the same region; they were in `iad1` until 4 December 2026, when the
  owner approved the move, and every query crossed the continent. Spot checks
  of a cube page's TTFB went from about 1.37s to about 0.2s. **The region is a
  Vercel dashboard setting, not in `vercel.json`**, so nothing in the repo shows
  it. Verify it from the `x-vercel-id` response header, which reads edge region
  first and then `::<function region>::`.
- **A Sentry uptime monitor loads `/` every 20 minutes, on `/` on purpose**:
  the home page queries the database, so the monitor catches a database
  outage, which a static path would not. It ran every 60 seconds until 13
  December 2026, which alone drove about 1,440 home renders a day and many of
  the popularity reads in [discovery.md](discovery.md); the owner chose to keep
  it at the slower interval rather than remove it. Sentry offers only 1, 5, 10,
  20, 30 or 60 minutes, and the monitor needs three failures in a row, so **an
  outage can take up to about an hour to alert.**
- **Google Search Console is set up for the site (since 19 December 2026)**,
  under the owner's account; it is where indexing and search queries are read,
  which Web Analytics does not show.
- **What going over a limit does depends on the plan, so check which plan a
  service is on (its billing page) before choosing the control.** On a free
  plan there is no bill to cap and **"set a spend cap" is not the control** —
  an earlier version of these docs said it was, repeatedly, while both services
  were on free plans, and it was wrong. Exceeding a free plan's limits degrades,
  restricts or pauses the project rather than charging anything, so the goal
  there is staying inside them. On a paid plan, usage past what is included is
  billed, and spend management is the control. Either way the levers are the
  same: keep per-request query counts low (see [page-speed.md](page-speed.md)), keep card images on Riot's CDN, keep crawlers off URL variants (`robots.ts`, see [share-previews-and-seo.md](share-previews-and-seo.md)), and check Vercel → Usage and
  Supabase → Usage for actual headroom rather than guessing.
- **The Vercel team is on Pro, billed since 12 November 2026**, so Vercel usage
  past what is included is billed rather than pausing the project, and Web
  Analytics custom events are available. **Before that, on Hobby, Fluid Active
  CPU was the limit that bound**: 4 CPU-hours over a **rolling 30-day window**,
  and going over would have paused the project until old usage aged out. It
  came within 10% of that on 3 October 2026 with traffic flat day to day, which
  is why the middleware work below happened, and why a slow climb here is
  still a warning and not noise: on Pro it is a bill.
- **Look under Usage → Fluid Active CPU, and use its Type tab.** That splits
  middleware from functions, which is the first question to answer: at that
  alert, middleware was 49% of the total. Per-route CPU needs Observability
  Plus, an add-on that was not available on Hobby; without it the Type and
  Runtime tabs are the resolution there is.
- **Supabase egress is a metered quota, and it is the one that has been
  exceeded.** The free plan's 5 GB a cycle was overrun in the cycle of 9
  November to 9 December 2026: 7.74 GB by the usage page on 18 December, after
  the cycle closed (a mid-cycle reading is not the cycle's total). Almost all of it was "Shared Pooler Egress": query results sent
  to Vercel. **Read the current cycle off Supabase → Usage; it is not written
  down here.** What the overrun set in motion, from Supabase support's answer
  to a ticket on 18 December 2026 (given by its AI support agent, and
  consistent with its published docs):
  - **The grace period ends on 29 December 2026 and restricts nothing as long
    as the cycle then running stays under 5 GB.**
  - **The warning flag persists for several billing cycles, and an overage
    while it does restricts the project at once, with no new grace period.** So any cycle in that window going over is an outage, not a
    warning.
  - **Support cannot reset a cycle or extend the grace period**, so there is no
    one to ask once a cycle is over.
  - From Supabase's public docs rather than the ticket: a restricted project's
    API requests answer **402**, and the restriction lifts at the next cycle or
    on upgrading to Pro ($25 a month).

  **Find the cause under Supabase Reports / Observability → Query
  Performance, sorted by rows processed, and weigh each line by how wide its
  rows are, not by time.** That report needs the owner signed in to the
  Supabase dashboard: the production read-only role (`prod-read`,
  [agents.md](agents.md)) cannot read `pg_stat_statements`. A fast query
  returning full card rows to every cold instance outweighs a slow one
  returning a count. What was fixed, and the shared cache that fixed it, is in
  [page-speed.md](page-speed.md).
- **Each real popularity read logs `card popularity: reading every cube's
  card set from the database`**, so Vercel's runtime logs show when and under
  which path it ran, which `pg_stat_statements` cannot. Expect about 24 a day,
  at `:50`, under `/api/cron/card-popularity`, the cron writing the next hour
  ahead ([discovery.md](discovery.md)). Reads under `/` or a card page mean the
  cron missed and a page read in the foreground; several an hour there mean a
  stale entry's refresh is being frozen under Suspense again; a read on a
  server action's POST, such as a `/cube/*/edit` save, is a regression, an
  action back on `revalidatePath`; so is one off-cron read on an ordinary GET
  within the hour after a `/welcome` POST or a sign-out, since the expiry it
  stamps outlives the request (Vercel's logs do not name the action, so match
  by time); a burst at each deploy means the cache key churned
  ([page-speed.md](page-speed.md) has the last three).
- **Each real card-pool read logs `card pool: reading every card row from the
  database (period N)`**, for the same reason: it is the widest read on the
  site. Expect about 4 a day, at `:50` before each six-hour UTC period, under
  `/api/cron/card-pool` ([page-speed.md](page-speed.md)). A read under a cube
  page, a card page, a draft page or `pack.png`, or under a draft pick's POST
  (which hydrates its dealt cards from the pool), at a period's start means
  the cron missed; repeated ones there,
  or `card pool refresh failed; serving the previous pool`, mean the
  frozen-refresh pattern is back. A read on any other action's POST is the same
  regression as above, and a burst at each deploy the same key churn.
- **Each real pick-stats read logs `pick quality: reading per-card human pick
  stats from the database`**, for the same reason. It is read when a
  draft starts or a Draftmancer file downloads, and shared for six hours, so
  expect it rarely; the same three
  patterns mean the same three things.
- **Middleware runs on every non-static request bar the crawler files,
  prefetches included**, so a
  cost added there is multiplied by all traffic, including crawlers and the
  `<Link>` prefetches of visitors who never click. **Its CPU is a
  per-invocation cost, not a per-line one.** Middleware runs on the edge
  runtime, where a low-traffic site lands mostly on cold isolates that load the
  whole bundle (about 530 KB, mostly Supabase and Sentry) before the function
  body runs. So an early return inside it saves almost nothing: skipping the
  session refresh for cookieless requests left middleware's share unchanged at
  about half. What moves it is fewer invocations, a smaller bundle, or a warm
  runtime: `proxy.ts` on Node (the Next 16 replacement for `middleware.ts`) is
  the untried large lever. Narrowing the matcher is limited by the prefetch
  rule in [auth.md](auth.md), so it skips only what middleware could never act
  on: `robots.txt`, `sitemap.xml` and `riot.txt` are excluded, because the bots
  fetching them carry no cookie and middleware could only pass them through.
  Sentry tracing is off on edge for this reason
  (`src/instrumentation.ts`); errors are still reported.

## Affiliate performance (Impact)

- **Impact, TCGplayer's affiliate network, is imported once a day by
  `/api/cron/impact`** (vercel.json, migration `0016`) into four tables:
  `affiliate_actions`, `affiliate_action_items`, `affiliate_clicks_daily` and
  `affiliate_imports`. It answers what `buy_click` cannot: which clicks became
  purchases, for how much, and what we earned. **Nothing a visitor loads reads
  these tables**; they are read through `npm run stats -- --prod`, `prod-read`
  and the cloud monitors ([agents.md](agents.md)). The figures they hold are
  state, so none are written here.
- **What is kept is an allowlist, and no raw payload is stored.** Per action (a
  credited purchase): its id, state, event and locking dates, sale amount, our
  commission (payout), currency and `subId1`–`subId3`. Per line item: SKU,
  quantity and amount. Per Impact reporting day and `subId1`: a click count.
  Impact's action and click records also carry customer location, IP and ids,
  and a `jsonb` copy is how those would leak in. `normalise.ts` reads named
  fields rather than copying an object and deleting what we do not want, so a
  field Impact adds later never arrives; a `subId` not shaped like ours is
  stored as null, so it cannot carry free text in; and the click export is
  summed in memory and dropped, so no raw click row is ever kept.
- **Which field names are confirmed.** A read-only spike against our account
  on 22 December 2026 confirmed every action field the import reads (`Id`,
  `State`, `EventDate`, `LockingDate`, `Amount`, `Payout`, `Currency`,
  `SubId1`-`3`, all strings) and the item fields (`ActionItems` holding `Sku`,
  `Quantity`, `SaleAmount`). It also found that `/Actions` refuses a date range
  over 45 days, which is why the import asks in 30-day chunks, and that
  `LockingDate` fell 37 days after `EventDate`, inside the 90-day re-read
  window. The click export needs the token's Jobs Management scope ("Retrieve
  job" and "Download job", GET only; without it every poll answers 403). With
  it, the job reported `COMPLETED` within five seconds, and the CSV carries
  `EventDate` and `SubId1` among IP, location and device columns that are
  never read. Its dates parse as they are, as the first production import
  showed. Should their format change so that no row's date parses, the run
  records `partial` rather than storing zero clicks.
- **It runs at 14:20 UTC**: 6:20 or 7:20 Pacific depending on daylight saving,
  so before the 8am Pacific production monitor in both halves of the year and
  that monitor reads today's import, and clear of `:50`, where the two
  cache-warming crons run.
- **Actions are re-read 90 days back and upserted every run**, because an
  action's state and amounts change after the fact (approved, reversed,
  adjusted) until it locks. After writing, the run counts actions older than
  the window that are still unlocked; any at all means their later changes
  will never be read, so it logs a warning and sends a Sentry warning, and the
  window wants widening. **Items are fetched only for an action that is new,
  changed amount or has none yet**, one request each and at most 200 a run;
  the rest wait a day, and the run's `error` says how many were deferred.
  **Clicks are re-read for the last 7 finished days, one ClickExport job per
  day, and each day read replaces its stored rows**, so late or de-duplicated
  clicks settle and a surface absent from a fuller export keeps no stale count.
  Today is never asked for: Impact says to request a day only once it is over,
  and keeps refreshing a day's export for 7 days after it. At 14:20 UTC the UTC
  date is also the Pacific one, so each day asked for is finished in either
  zone; Impact's docs do not say which it counts in. The jobs are polled
  together under one 60-second deadline, and **the days are all or nothing**:
  any one failing fails the clicks stage and the next run reads the same days.
- **ClickExport takes a single `Date` and no range**
  ([Impact's reference](https://integrations.impact.com/partner-api-reference/reference/clicks/click-export)),
  and ignores a parameter it does not take, exporting today. Until 28 December
  2026 the import sent `DateStart`/`DateEnd`, so every run read only its own
  day's clicks up to 14:20 UTC, the rest of each day was never imported, and
  every run still recorded `ok`; each `affiliate_clicks_daily` row written then
  carries the date of the run that wrote it. **Click counts before the fix are
  undercounts**, and since Impact re-serves a day for only about 7 days, the
  first run after the fix repairs roughly the last week and anything older stays
  undercounted. `check:impact` pins the request shape and the replace.
- **A click day is Impact's reporting day, not a UTC day**, so it will not
  line up exactly with a day of `buy_click` in Vercel. Every click in an
  export is counted under the day that was asked for, never under the date in
  its own row, whose `EventDate` may be in another zone; that column is still
  read, but only to recognise the format.
- **A SKU is not a `cards.tcgplayer_product_id`.** A TCGplayer SKU is per
  printing and condition, a product id per printing, so items do not join to
  `cards`; naming the card bought needs a SKU-to-product mapping we do not have.
- **Read freshness from `affiliate_imports`, never from the absence of
  errors.** Every run writes one row unless it is refused: `ok`;
  `partial` when the clicks failed and the actions were still saved (the click
  overlap repairs those days on a later run); `failed` with the stage and a
  short message, never a response body; or `skipped` when the credentials are
  unset, recorded in production only, since dev and previews have none by
  design. Without it, "no sales" and "the import is dead" look identical. **A
  day with no row at all means the cron never ran or was refused** (401, or
  500 for an unset `CRON_SECRET`, see [security.md](security.md)), since those
  write nothing.
- **Its log lines**, in Vercel's runtime logs under `/api/cron/impact`:
  `impact import: N actions (window from …), M items for K actions, D click
  days (clicks by day: MM-DD n, …), status S` on a run that wrote, with
  `none read` in the parentheses when the clicks failed, and `D` counting
  (day, surface) rows rather than days; `impact import:
  IMPACT_ACCOUNT_SID/IMPACT_AUTH_TOKEN not set, skipping`; `impact import
  failed <stage>`; and three warnings: actions skipped for missing fields
  (field *names* only, never values), a click export with no recognisable
  date column (its header only), and actions before the window still unlocked.
