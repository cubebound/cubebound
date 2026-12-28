# Checks

## The scripts

| Script | Guards | Needs | Runs |
| --- | --- | --- | --- |
| `check:primer-safety` | hostile markdown renders inert through the real component | nothing | **CI** |
| `check:buy-link` | the real `CardDetail` and `BuyOnTcgplayer`, rendered with the affiliate code set and unset: the TCGplayer link is present with its text, a new tab, `rel` carrying `sponsored`, `noopener` and `noreferrer`; the URL is the Impact tracking link with the code as its path and exactly a `u=` destination and a `subId1=` naming the rendering surface (`card_page` or `card_detail`), the destination being the TCGplayer product page for a valid product id and otherwise the Riftbound-scoped search by `cardPageName` with no other parameters (null and invalid ids both search); a malformed code yields no link, and so does a surface off `BUY_SURFACES` (a slug, `cube`, empty or missing), each of which must be a plain lowercase word; the sync's tcgcsv matcher maps collector numbers, refuses name mismatches and drops doubly claimed ids, against literal tcgcsv shapes; unset renders no TCGplayer link; the card page's `page.tsx`, comments stripped, renders `<BuyOnTcgplayer` inside its `<header>` with `surface="card_page"`; in source with comments stripped, `BuyOnTcgplayer` calls `trackBuyClick(surface, isTcgplayerProductId(productId) …)` on click, `CardDetail` passes `surface="card_detail"`, `BuyCubeForm`'s `onSubmit` calls `trackBuyClick("cube", choice)`, `buy_click` carries exactly `{ surface, target }`, and `buy-click.ts` imports `BuySurface` from `buy-links.ts` rather than declaring its own; for a whole cube, `buyListEntries` folds printings and sections into one entry per name, names a legend champion first, strips treatments, and leaves out tokens and the maybeboard, `massEntryText` gives the exact main and everything lists and drops a `|` or line break inside a name, and `tcgplayerMassEntryForm` returns null with no code, a malformed code or an empty list, and otherwise posts to Mass Entry with exactly the list and affiliate fields, the affiliate field being the tracking link with our code and `?subId1=cube`, and no cube sentinel anywhere in it; the rendered `BuyCubeForm` is a POST to Mass Entry with `target="_blank"`, `rel` carrying `noopener` and `noreferrer`, exactly those two hidden inputs and its labels, and renders nothing with the code unset; both cube `page.tsx` files, comments stripped, render `<BuyCube` and call `canUseCube(`; and no file in `src/` other than `buy-links.ts` mentions `tcgplayer.com` | nothing | **CI** |
| `check:impact` | the Impact import's click export, which nothing outside production can call: `clickExportDays` gives yesterday back to seven days ago, newest first and never today, across a month and year boundary; `route.ts`, comments stripped, calls `/ClickExport?Date=` per day from `clickExportDays` and sends no `DateStart=` or `DateEnd=`; `countClicks` counts every row under the day asked for rather than its own `EventDate`, sums by surface, files a malformed or empty `subId1` as `''`, carries no other column, returns `[]` for an empty or header-only export and null for no date column or no parseable date; and `saveImportRun` deletes the re-read days' rows by `clickDaysRead` and does not upsert clicks | nothing | **CI** |
| `check:printings` | the TS and SQL `base_id` rules agree on every row; and separately that the browser's collapse rule agrees between `nameWithoutTreatment` and the `regexp_replace` in `collapseKey`, that every treatment printing folds onto the card it varies, that a mid-name parenthetical never folds (asserted on synthetic names, since no live row has one); that `isTokenCard` agrees on every row with the SQL form of the token rule (a restated copy of `tokenCard`'s expression, not the export), including synthetic production-only token ids with a null supertype; that no `base_id` group mixes tokens and cards; that cards named after a token are kept; that no offered printing has a retired promo as its canonical printing, that SQL and `isRetiredPrinting` agree on which rows are retired, and that every retired card printing has an offered target (`retiredPrintingTargets`); that each card's page URL is unique across the pool and identical across all of its printings; and that no stored rules text holds HTML character codes or tags, or the sources' literal `[NO TEXT]` placeholder, while more than a quarter of cards keep a line break; that no TCGplayer product id is shared by different cards (by `collapseIdentityKey`), no token has one, and every offered set has at least one, warning (not failing) with a list of offered printings that have none; and, pure against literal feed shapes, the Riot gallery adapter's id mapping, champion naming, gear might, rules text and `CORRECTIONS` behaviour | DB (read-only) | manual gate |
| `check:browse-grid` | a grouped tile is a card, an all-printings tile is itself | Supabase + dev server | manual gate |
| `check:card-filters` | multi-select ORs within a filter and ANDs across; energy buckets partition the pool; sorting uses the game's order; that "Most played" orders by a key that is not on the card at all — the same total as the default sort, since a sort orders and never filters; descending by the snapshot's own cube counts; ties alphabetical; surviving URL parsing; and every `CARD_SORTS` entry carrying a label, since one without renders as a blank row in the filter bar; independent counts exclude tokens and retired promo printings, and the pool exceeds what the browser counts by exactly those rows; browse and type-ahead return no token for any token word yet every real card whose name contains it, and no retired printing when searched by a retired card's name while the card itself is still found; and no filter option is carried only by tokens or retired printings (it fails, naming the JDG, OPP and PR sets and the Promo rarity, if `offeredCard` regresses to `realCard`) | DB (read-only) | manual gate |
| `check:copies-and-log` | quantity 2 lists as two entries; per-copy edits move one copy; edits reach the log | Supabase + dev server | manual gate |
| `check:public-cube` | visibility gating, cloning (the copy takes the name chosen for it, and a repeat gets `-2`), that Clone links to the clone page, which renders for a public cube and does not reveal a private cube's name to a stranger, that a token written into the source cube does not reach the clone, quantity-aware counts, that Clone is the prominent action (it imports `btn.primarySm` from `src/lib/ui.ts` rather than matching a palette string, so styling changes cannot break it), that a following visitor's Follow tile holds its count in `actionTile.iconRow` after the heart while the count after "Following" carries `actionTile.wideOnly`, that `compactCount` shortens and rounds down, and that the owner gets a real **307** to `/edit` rather than the page — a 200 there means the redirect degraded to a client-side hop | Supabase + dev server | manual gate |
| `check:auth-flow` | claiming a username refreshes the nav (`refresh()`) | Supabase + dev server + Chrome :9222 | manual gate |
| `check:cube-ownership` | replays an Add under another session and with no cookie, and the owner's own Add with a token id and then a retired promo id swapped in, each of which must be refused | Supabase + dev server + Chrome :9222 | manual gate |
| `check:magic-link` | the `redirect_to` actually sent to Supabase, and `/?code=` self-heal | `dev:probe` server + Chrome :9222 | manual gate |
| `check:import` | import parsing, matching, the line cap and the committed result, written through `addCubeCards` as the action does; that both previews go through `previewPastedList`; that `createCube` with cards is atomic, so a bad card leaves no cube; that the import catalog holds no token, so a pasted token name never resolves to one while namesakes still match; that it holds no retired promo printing, and pasting a promo's plain name matches the card's offered printing; and that every offered set's starter list clears the floor and holds no token, retired promo printing, basic rune, special-slot reprint, cross-set Showcase row or duplicate card | DB | manual gate |
| `check:draft` | a full seeded 8-seat draft: quantities, pack template, passing, determinism; bot 1 frozen to a golden hash and an unversioned stored config replaying onto it; `botVersion` stamped only by the server and unknown versions rejected; bot 2 replaying identically after every live card field a bot reads changes, refusing a draft without a complete frozen snapshot, rejecting malformed snapshots, the snapshot kept out of `DraftConfig` both ways and held under byte ceilings for the default and largest configs; bot 2's splash fit never rising with pips, equal at 0 and 1, lower at 3, splitting a multi-domain card's pips evenly and leaving main-pair cards untouched, with negative pips rejected; bot 2 deterministic and beating bot 1 on 100 seeded drafts (domain strays, main pair and splash, splash-domain pips, settling early, second legends, curve, rating) while staying noisy; pick quality's arithmetic (the forced last pick and one-card packs ignored, pack size normalised, the shrink toward rarity, exactly the prior below `PICK_MIN_DRAFTERS`, printings sharing a rating); `statsFromPicks` (the TypeScript twin of the SQL aggregate) dropping forced picks and counting distinct drafters over voluntary picks only; and, end to end, bots taking cards the pick stats favour earlier than on rarity alone, printing that measure | nothing | **CI** |
| `check:discovery` | explore is public-only, keywords AND, the card filter, sorting, follow state, both `/cubes` tabs; and that a card page answers a real 404 **status** rather than the soft 404 a loading boundary otherwise produces — for an unknown slug, for a non-canonical path, and for a real card the sitemap does not list. The eligible page it then asserts on (200, bare canonical, the share line, the footnote) is read out of the running server's own `/sitemap.xml`, so the server's hour-long popularity cache cannot make the script and the server disagree about which pages exist; a failure straight after seeding cubes means clearing the dev data cache and restarting `npm run dev` ([local-dev.md](local-dev.md)), not a bug | Supabase + dev server | manual gate |
| `check:analytics` | copies not rows, costless cards off the curve, Multi bucketing, keyword normalisation | nothing | **CI** |
| `check:markdown-edit` | the primer toolbar's transforms: every button toggles, headings replace rather than stack, `diffRange` is minimal | nothing | **CI** |
| `check:primer-toolbar` | the toolbar is *wired*: a click reaches React state, Ctrl+B matches the button, and the result saves byte-for-byte | Supabase + dev server + Chrome :9222 | manual gate |
| `check:deck-export` | drafted decks export as names other builders accept: legends rebuilt as `Champion, Title`, promo variant suffixes stripped, copies aggregated, and the result re-imports here | DB (read-only) | manual gate |
| `check:draftmancer` | the cube file Draftmancer reads: unique custom-card names, every sheet line resolving to an entry, no slot naming an unemitted sheet and no empty sheet across four configs, the either-slot weighted 50/50, `draftmancerSheetNeeded` matching every hand-run Draftmancer session, rarity in the accepted set with treatments resolved through `base_id` and a non-zero fallback, ratings following pick data in half steps between 1 and 4, exactly the rarity rating with no pick data or below the drafter floor, and pick data never changing `rarity`, costless as `""`, and only the drafted sections | nothing | **CI** |
| `check:pack-image` | the pack image's layout: the six worked shapes from the build spec, battlefields pairing into the majority's tile, an all-battlefield pack flipping to landscape, a short last row centred, every card placed exactly once inside the canvas, and the vendored wordmark font rasterising rather than silently falling back | nothing | **CI** |
| `check:staged-edit` | the edit panel's batching: collapse yields one row per (card, section) so a save cannot violate `ON CONFLICT`, netting cancels a staged-then-unstaged pair while two *different* printings stay two changes, quantities clamp, and `sectionForBoard` files a Legend to `legends` | nothing | **CI** |
| `check:popularity` | the arithmetic behind every percentage the site publishes about a card: one cube counts once however many copies or printings it holds, a present card never rounds to "0%" and a card missing from one cube never rounds up to "100%", the pairing list keeps only lift above 1 and is sorted by the strength it displays and never rises down the list, and the page floor counts **distinct owners** rather than cubes, so one person's private clones cannot unlock a page. Also that a card's URL is stable and legible: apostrophes drop rather than split, and a legend carries its champion. And that a request resolves **forwards** — an exact path finds its card, a lossy slug still does, a differently-cased one must not, and every path the sitemap would publish both clears the owner floor and resolves back to a card | nothing | **CI** |
| `check:oauth` | the backup rule, `providersOf` order, the provider allowlist, and that both sign-in actions still validate their input and build `redirectTo` through `authCallbackUrl`; and that middleware's `hasAuthCookie` accepts every supabase-js session cookie form (base, `.0`/`.1` chunks, code verifier) and rejects cookieless and unrelated ones | nothing | **CI** |
| `check:docs` | the doc split holds: the root stays under its line ceiling, every `docs/*.md` is reachable from the routing table or a stub, every relative link resolves, no `@` import reinstates the startup cost, and a stub stays a pointer | nothing | **CI** |
| `check:conventions` | Next's convention files (`instrumentation`, `instrumentation-client`, `middleware`, `proxy`) are not at the repository root, and `src/instrumentation.ts` and `src/instrumentation-client.ts` exist, where Next registers them beside `src/app`; a root-level one is never deployed ([monitoring.md](monitoring.md) has why and what it cost) | nothing | **CI** |
| `check:oauth-buttons` | `/login` offers both providers as form fields, links to no provider directly, and still carries the same-address warning | dev server | manual gate |
| `check:moderation` | hide/suspend take effect and drop out of every listing — the owner's own `/cubes`, and `/sitemap.xml`, whose separate query is the one that drifted; it asserts presence while clean before each absence, so a cube that fell under the sitemap's card floor cannot pass the absences vacuously; that they also drop out of the card statistics, where a miss would be invisible — a private cube at the floor counts, hiding it or suspending its owner stops it, and the floor itself holds against a cube one card short and against a maybeboard trying to make up the difference; and from the pick statistics, through a throwaway two-seat draft: the human's pick in a private cube counts, the bot's never does, and hiding the cube, suspending its owner and suspending the drafter each stop it counting while undoing each restores it; `canUseCube` refuses even the owner; deleting an account cascades and leaves a surviving log entry | DB | manual gate |
| `check:account-deletion` | self-serve deletion, which is the one check here that guards a mistake that must not happen *once* rather than one that already has: structurally, that `confirm` is the only form key the action reads and that the typed name is still *compared*; then that a wrong confirmation deletes nothing, that a forged body naming a bystander deletes the caller and not the bystander, that the cascade takes the cubes, cards, drafts and follows, that the log row outlives its author with a null actor, that a suspended account can still delete itself, and that the dead cookie no longer reaches `/settings`. The draft and follow it deletes are real rows it created first, because asserting `drafts = 0` for an account that never drafted passes whatever the schema does and only reads like coverage | Supabase + dev server | manual gate |
| `check:pool` | the pool is bounded and releases (`max` / `idle_timeout` / `connect_timeout`), the filter options and default card page are memoised, filtered searches are **not**, and the popularity snapshot is both memoised and *shared while in flight* — six concurrent cold callers must get back the same object, asserted by identity rather than by timing; and that neither `cards.ts` nor `discovery.ts` holds a hand-rolled `{ at, value }` memo in place of `memoize`; that the pick stats are memoised, share concurrent cold calls by identity, decode as finite numbers and key as `name|Type`, and agree with `statsFromPicks` on every real human pick, read raw with the moderation filters restated in the check on purpose (as `check:printings` restates the token rule); that the card pool, the popularity read and the pick stats go through `sharedCache`, the stats' memo holding a stale value through `ttlFor`; that `memoize`'s `ttlFor` overrides the lifetime (a stubbed clock, no database) and `popularityMemo` keeps a snapshot through it only while `value.period` is the current hour, never refusing it with a `readAt` `cacheIf`; that the popularity cron holds together: a warm at `:50` targets the next hour and one at `:30` the current one, the shared entry outlives its hour plus the warm lead, the route is `force-dynamic` and calls `warmCardPopularity`, and `vercel.json` runs it hourly at a minute that, plus the lead, crosses the hour; that the card-pool cron holds together the same way: `vercel.json` runs `/api/cron/card-pool` once in the last hour of each six-hour period at a minute that, plus the lead, crosses into the next, the shared entry outlives its period plus the lead, the route is `force-dynamic` and calls `warmCardPool`, and `cardPoolMemo`'s `ttlFor` keeps a pool only while `value.period` is the current period; that `sharedCache` gives its callback a fixed `toString`, so a cron's entry and a page's share one key; that the card page reads its pairing rows through `getRepresentativeCards`, and the pool's `pickRepresentatives` picks the same printing and printing count as `readRepresentativeCardsByKeys` for every card identity; that `getDraftCards` calls `getCardPool()` with no `db.select` in its body, that `draftCardsFromPool` over every pool id equals `readDraftCardsByIds` (`baseRarity` included), that an id in neither stays absent, and that with a card, or its base printing, cut from the pool the card is read directly and still matches; that `src/db/index.ts` sets `fetch_types: false` and arrays still decode without it, popularity keys reading `name|Type` and `card.domains` an array; and, scanning every `.ts`/`.tsx` under `src/` with comments stripped, that no code calls `revalidatePath` at all, `revalidatePath("/", "layout")` included, and that `revalidateCube` in `src/app/cube/actions.ts` and `revalidateAuthUi` in `src/app/auth/actions.ts` call `refresh()`, so neither an editor save nor a username claim or sign-out forces the card pool and popularity from the database. A crash prints Drizzle's error `cause`, the only part that names what failed | DB (14 reads) | manual gate |
| `check:share-previews` | all three OG routes return real PNGs; cover set and cover falling back; a private cube stays generic; `og:image` is absolute; no robots.txt rule matches an advertised `og:image` or a bare cube or profile page, while a cube's `?tab=` variant is disallowed | Supabase + dev server | manual gate |

`check:magic-link` needs the dev server started as `SIGNIN_PROBE=1 npm run
dev:probe`, which preloads `scripts/otp-probe.mjs` to intercept the outgoing
`/auth/v1/otp` call — so it reads the real wire value without sending mail or
creating a user. It asserts on the URL Supabase receives rather than on the
helper in isolation, because the production bug was invisible everywhere else:
localhost worked and the code read fine.

**`document.readyState === 'complete'` does not mean "the page is usable"** on
a route with a `loading.tsx`. Next flushes the loading shell early, so
readyState goes complete while the skeleton is still up and React has not
hydrated — a click then lands on a button with no handler and silently does
nothing. That is how `check:cube-ownership` started failing two runs in three
the moment the loading boundaries landed. It now waits for the skeleton to
clear *and* for the button to carry React's internal props key, then polls for
the write instead of sleeping a fixed budget. `check:primer-toolbar` waits the
same way on its own button. `check:auth-flow` and
`check:magic-link` still use readyState, which is fine only because `/welcome`
and `/login` have no loading boundary — **adding one to either route means
fixing those checks the same way.** `check:auth-flow` does poll for the nav after
signing out, for ten seconds: the sign-out POST takes about 1.5s on a dev
server, and the fixed 1.5s sleep it replaced failed two runs in three.

**The CDP plumbing is shared; the readiness wait is not.** `scripts/lib/chrome.ts`
holds the target lookup, the socket, the reply map and `evaluate`, which the
Chrome-driven checks used to copy four times with small drifts, two of them
defaulting to `localhost` where the rest used `127.0.0.1`. `CDP_URL` now
defaults to `http://127.0.0.1:9222` for all of them, because Chrome binds the
debugging port on IPv4. The wait stays in each check because it names that
check's own control; `waitForLoad` is only the readyState poll above.

`check:cube-ownership` is also structural: it fails if a new action in
`src/app/cube/actions.ts` skips `requireOwnedCube` without a documented
exemption naming the gate it uses instead. **The gate has to be called, not
mentioned**: the scan strips comments and looks for `gate(`. A plain substring
match passed `cloneCubeAction` for months on a comment reading "canUseCube, not
canViewCube" while the exemption named the wrong gate, so deleting the real
call and keeping the comment would still have passed. It scans the **draft** and **follow**
actions the same way, against their own gates — a mutation living in a file the
check does not read would escape the guarantee entirely, which is worse than an
exemption.

**Judge a check by its exit status, never by piped output.** In a pipeline the
shell reports the last command's status, so `npm run check:x | tail` exits 0
when the check fails. On 22 December 2026 that is how a failing
`check:buy-link` was pushed to `master`: it was run through `tail`, and
`tail`'s 0 stood in for the check's 1. Run checks bare, or use
`set -o pipefail` in bash; the PowerShell equivalent is in
[gate-runbook.md](gate-runbook.md).

**This checkout is CRLF, and CI's is not.** The Windows working tree uses
`core.autocrlf=true`, so every text file has `\r\n` line endings locally and
`\n` on CI's Linux runner. **A check's regex over source must accept `\r?\n`**:
the one `check:buy-link` used to isolate `BuyOnTcgplayer` matched a bare `\n`,
so it failed locally on correct code, and CI, never seeing CRLF, could not
have caught the opposite mistake. The same applies to any scripted
find-and-replace over files here: a pattern spanning a line break must allow
the `\r`.

**There is no Prettier config, so do not run a formatter over files you did
not otherwise change.** `npx prettier` then falls back to its 80-column
default and rewrites hundreds of lines; `--print-width 100` is what reproduces
`master`. Lint is the style gate CI runs; a reformat buries a diff's real
change.

### What CI runs

`.github/workflows/ci.yml`, on every push and pull request: typecheck, lint,
the pure checks listed under [What CI covers today](#what-ci-covers-today), and
a production build. It uses **placeholder** Supabase
values, never real ones — every route is dynamic, so the build renders no page
and opens no connection, but `src/lib/supabase/config.ts` throws when the vars
are absent. **No production credentials belong in CI under any arrangement.**

### The dev keep-alive

`.github/workflows/dev-keepalive.yml` is not a check: it exists only to stop
`cubebound-dev` pausing (why is in [environments.md](environments.md#keeping-dev-awake)).
It makes one PostgREST `GET` on `cards` and fails unless the answer is 200. RLS
with no policies means the result is `[]`, but the request still reaches
Postgres, which is what counts as activity.

- **It is the one workflow holding real values, and they are dev's
  browser-safe ones only.** The repository secrets `DEV_SUPABASE_URL` and
  `DEV_SUPABASE_PUBLISHABLE_KEY` are set by hand in GitHub. Never a secret key,
  a `DATABASE_URL`, or anything from production: the publishable key can read
  and write nothing under RLS, so leaking it costs nothing, and that is the only
  reason this sits alongside the rule above. The step refuses any key not
  prefixed `sb_publishable_`.
- **A schedule only fires from the default branch**, so the workflow does
  nothing until it is on `master`. Run it by hand from the Actions tab
  (`workflow_dispatch`) to confirm the secrets are set; a missing one fails the
  run by name.

`npm run typecheck` runs `next typegen` first, because Next generates the global
route helpers (`LayoutProps<"/">`, `PageProps<…>`) into `.next/types` and
tsconfig includes them — plain `tsc` fails on a tree that has never been built.

**Never run `npm run build` while `npm run dev` is up — use
`npm run build:isolated`.** They share `.next`, and a build overwrites the dev
server's client chunks: the browser then asks for
`/_next/static/development/...` files that no longer exist and pages stop
loading, while `curl` keeps getting 200 because server-rendered HTML is
unaffected. That combination — working fetches, broken browser — is very hard
to read as a build problem, and it has cost real debugging time twice. The
isolated build targets `.next-build` via `NEXT_DIST_DIR` and leaves the dev
server alone. If it has already happened: restart `npm run dev` and hard-reload
the browser.

**In the gate, that collision surfaces as `check:magic-link` and nothing else.** It fails
with "no /auth/v1/otp request was captured within 15s", which reads as a broken sign-in
path. The real cause is that the check waits for React to hydrate before clicking submit,
and a poisoned `.next` never hydrates, so the click degrades to a native POST that Next
rejects and no OTP request is ever made. Every other check passes, which makes it look
specific to sign-in. There is no browser to hard-reload in a headless run, so the fix is
to stop the dev server, delete `.next`, and restart it. Confirmed 19 September 2026: it
failed identically on a comment-only branch and on `master`, and passed on both once
`.next` was removed.

**Verify CI changes from a fresh clone, not the working tree.** A local run
reuses a populated `.next` and an existing `.env.local`, so it passes on state
CI does not have; that exact gap shipped a red build. `git clone` to a temp dir,
`npm ci`, set placeholder env, then run the steps.

## What CI covers today

- **CI covers typecheck, lint, build and the thirteen pure checks** on push and PR:
  `check:primer-safety`, `check:buy-link`, `check:impact`, `check:draft`, `check:analytics`, `check:markdown-edit`,
  `check:draftmancer`, `check:pack-image`, `check:staged-edit`, `check:popularity`,
  `check:oauth`, `check:docs` and `check:conventions`. The other seventeen need a live Supabase or the
  card pool and are a documented pre-deploy manual gate — see
  [gate-runbook.md](gate-runbook.md). Run that gate before deploying.
  (Thirty scripts in total. `check:docs` derives all three numbers from
  `package.json` and `ci.yml` and fails when this sentence disagrees, which is
  why no other file states them.)
