# Status and roadmap

## What is shipped

Working: card ingestion (sources in [card-data.md](card-data.md)),
the `/cards` browser, magic-link auth with username claim, cube CRUD, the staged
edit panel, visual and text views, primer, change log, the public cube view with
Share and Clone, and CI.

**Bulk import has shipped** — paste a card list on the editor's Import tab,
preview exactly what matched, then commit.

**Cube analytics has shipped** — the Analytics tab on any cube page.

**Solo bot drafting has shipped, and its settings are configurable** — choose
seats, packs, pack size and reserved legend/battlefield slots, then draft
against bots. Milestone B made the bots smarter. Milestone C, a deck builder
over the drafted pool, is not built and is parked below. See
[draft.md](draft.md).

**Export to Draftmancer has shipped** — any cube downloads as a Draftmancer
Custom Card List, so eight people can draft it in a browser. It is not a
stopgap for multiplayer lobbies: those are parked, and this is the answer
instead. See [exports.md](exports.md).

**Crack-A-Pack has shipped** — the third tab on the draft settings screen draws
one pack as a single high-resolution image to post, replacing the screenshots
creators were taking of the pack view. It renders server-side because Riot's card
CDN sends no CORS headers, which makes it the first feature where card art costs
us bandwidth, and the reason it is the one export that needs an account. See
[crack-a-pack.md](crack-a-pack.md).

**Self-serve account deletion has shipped** — an account can delete itself from
`/settings`, and `/privacy` describes what that does. See
[moderation.md](moderation.md).

**Card popularity has shipped** — every card says how often it is cubed,
`/cards` opens on "Most played", each widely cubed card has a page of the cards
cubed alongside it, and a signed-in owner can add a card to a cube from any
card's detail box. See [card-browser.md](card-browser.md).

**Feature cubes on the home page has shipped** — `/` leads with the most-followed
cubes, chosen by the query rather than by hand, alongside the most-cubed cards
and the recently updated cubes. See "Landing page" in
[discovery.md](discovery.md).

**Buying cards has shipped** — every card's detail box and its own page carry
a "Buy on TCGplayer" affiliate link to the card's product, and a cube's Buy
button sends its main deck or the whole cube to TCGplayer's Mass Entry. See
"Buying a card from the detail box" and "Buying a whole cube" in
[card-browser.md](card-browser.md).

## The owner's priorities

Stated by the owner on 22 December 2026, in this order. They are what a new
item is weighed against; they do not reorder the list below, which only the
owner does.

1. **Speed and usability are the differentiator** against the other cube
   sites.
2. **Affiliate revenue is to cover hosting**, there having been no donations
   yet as of that date.
3. **Growth comes from social posts.**

## Build order

**The list below is the roadmap, and it is the only authoritative copy.** It
used to be a snapshot of a claude.ai build order artifact that it deferred to;
the owner decided on 5 December 2026 that the artifact is out of date and is
disregarded, so do not open it to check this list and do not update it. Where
an older item or the parked list says a reason is recorded in "the build order
doc", that record is the artifact's and is historical. A new decision is
written here, with its date.

**Now**

1. ✅ CLAUDE.md cleanup, before any feature. Merged `6175c9a`, `1081b67`, `389ce8e`.
2. ✅ The Legacy booster becomes the default everywhere. Merged `195a160`.
3. ✅ Account deletion. Merged `d9ed07d`. Self-serve from `/settings`;
   `/privacy` and the "Your data" copy moved in the same commit, and
   `check:account-deletion` guards it. See [moderation.md](moderation.md).
4. ✅ Investigate whether large imports are failing. Closed 26 September 2026 as
   not broken, with no code change; the verdict is recorded in the build order doc.
5. ✅ Give a new cube somewhere to start. Merged `0a1e34c`; see "Starting a
   cube" in [cube-editor.md](cube-editor.md).
5b. ✅ Rename a cube while cloning it, so a clone is not stuck with `copy-of-`.
    Merged in the same `0a1e34c`.
6. ✅ Popularity %, placed carefully. Merged `943841c`: how often a card is
    cubed on every surface showing a card, `/cards` opening on "Most played",
    a "Cards commonly cubed with" page per card at `/cards/{type}/{slug}`
    ranked by pairing strength, and adding a card to a cube from its detail
    box. The read is in [discovery.md](discovery.md), the arithmetic is
    `check:popularity`'s, and the surfaces are in
    [card-browser.md](card-browser.md).
6b. ✅ Tokens are not cards: hide them from the browser and keep them out of
    cubes. Merged `351526a`; see the tokens bullet in
    [card-browser.md](card-browser.md).
6c. ✅ Radiance via Riot's gallery feed. Added and pulled forward by the owner on
    17 October 2026, because Riftcodex stopped updating and never carried
    Radiance: Riot's own feed becomes the only source, with corrections for
    the cards Riot has wrong, and the promo sets it does not carry are retired
    (kept for old drafts, offered nowhere, every cube moved off them by
    `retire-promos`). Merged `4218593`; production was synced and moved off the
    promos before the deploy, in the order [card-data.md](card-data.md) gives.
    See also [printings.md](printings.md).
6d. ✅ Next.js 16.4.3, out of order for the 14 October 2026 security release.
    Merged `f0ae84c`.
6e. ✅ Codebase cleanup from the 23 October 2026 review, with the owner's calls
    on it. Merged `975f8e3`, `75d9933`, `3309b05`. It includes the 9 October
    to-do "stop a deploy from silently losing editor saves": a stale tab now
    says the site was updated, and its staged edits survive the reload
    ([cube-editor.md](cube-editor.md)). The `proxy.ts` move was built on
    a branch held for a Fluid Active CPU baseline, and dropped unmerged by the
    owner on 4 December 2026; its last commit was `c25c788`
    ([monitoring.md](monitoring.md) still lists the move as untried).
6f. ✅ Feature cubes on the home page. Added to the build order unordered on 26
    September 2026 and pulled forward by the owner on 11 November 2026. Merged
    `f970223`, `6273731`: the most-followed cubes, the most-cubed cards and a hero that
    changes once a UTC day; see "Landing page" in [discovery.md](discovery.md).
6g. ✅ Ko-fi tips toward hosting, added and pulled forward by the owner on 12
    November 2026 ahead of moving to Vercel Pro. Merged `f9b9a4e`: a link in
    the footer, the account menu and under a finished draft's export, and
    nowhere else; see the tips bullet in [chrome-and-theme.md](chrome-and-theme.md).
6h. ✅ Cut Supabase egress, added and pulled forward by the owner on 30 November
    2026 after production went over the free plan's egress quota. Merged
    `05a92f0`: cube pages hydrate from a card pool shared across instances, the
    popularity snapshot is read once an hour for the whole site, and postgres-js
    no longer reads `pg_type` per connection; see [page-speed.md](page-speed.md)
    and the egress bullet in [monitoring.md](monitoring.md).
6i. ✅ Next.js 16.4.6, out of order for the November 2026 security release.
    Merged `a7d454a`.
6j. ✅ Card pages read their pairing rows from the shared card pool, a
    follow-up to 6h added by the owner on 2 December 2026, after the first
    day's numbers showed card pages had become the largest egress line.
    Merged `897beec`; see [page-speed.md](page-speed.md).
6k. ✅ The popularity read runs about once an hour again, a follow-up to 6h
    added by the owner on 4 December 2026 after production showed it running
    about 85 times a day: a snapshot past its hour is held for 30 seconds
    instead of refused, and each real read is logged. Merged `43d672d`;
    see [discovery.md](discovery.md) and [monitoring.md](monitoring.md).
6l. ✅ Count exports, added by the owner on 4 December 2026 to measure whether
    the Draftmancer export and Crack-A-Pack are used: server-side Vercel Web
    Analytics events for the Draftmancer file and a downloaded pack image, and
    a client event for a copied deck list. Merged `3fd8706`; see
    [monitoring.md](monitoring.md) and [exports.md](exports.md). Server events
    need `VERCEL_WEB_ANALYTICS_ENDPOINT` set in Production to arrive.
6m. ✅ Snappiness pass, added by the owner on 4 December 2026, who sees speed
    as the site's edge over its competitors: optimistic filters, edits, picks
    and Add to cube, parallel server reads, loading screens, client-switched
    cube views and tabs, image priority, a card box that keeps its size, and
    the Sort label on `/cards`. Merged `8ce7a75`, with `cec71a6` fixing a
    `check:auth-flow` race that predated it. The details are in
    [cube-views.md](cube-views.md), [cube-editor.md](cube-editor.md),
    [card-browser.md](card-browser.md), [card-images.md](card-images.md) and
    [draft.md](draft.md).

6n. ✅ Smarter bots, item 9 pulled forward ahead of item 8 by the owner on 4
    December 2026: version-2 bots that read inputs frozen at draft start, weigh
    power cost when splashing, and rate cards by real human pick order before
    rarity, which the Draftmancer export's ratings now follow too. Merged
    `478d96a`, with draft reads trimmed for Supabase egress in the same branch.
    See [draft.md](draft.md) and [exports.md](exports.md).
6o. ✅ The popularity read runs once an hour, from a cron, a follow-up to 6k
    after production still showed about 67 reads a day, most of them on `/`
    for Sentry's uptime monitor: a stale shared entry read under Suspense
    never refreshes. Each hour is now its own entry, written fifteen minutes
    ahead by `/api/cron/card-popularity` (vercel.json). Merged `2438f02`
    on 13 December 2026; see [discovery.md](discovery.md) and
    [page-speed.md](page-speed.md).
6p. ✅ Server actions stop forcing shared-cache reads, a follow-up to 6h/6o,
    approved by the owner on 13 December 2026: every editor save was
    re-reading the card pool and popularity from the database, because an
    action's `revalidatePath` expired them. Actions now re-render with
    `refresh()`, and each real card-pool read is logged. Merged `5e52619` on
    17 December 2026, no migration; see [page-speed.md](page-speed.md) and
    [monitoring.md](monitoring.md).
6q. ✅ A "Buy on TCGplayer" affiliate link in every card detail box, added by the
    owner on 13 December 2026. **Going ahead was the owner's call**, made after
    being told that Riot's Legal Jibber Jabber policy does not mention
    affiliate links, that its Riftbound Digital Tools Policy says "You can't
    monetize your App", and that its Developer API Policy allows a free tier
    "which may include advertising". The owner also chose the placement,
    public cube pages and the editor included, knowingly departing from the
    tips bar in [chrome-and-theme.md](chrome-and-theme.md), and approved a
    Production build failing without the affiliate code. On 17 December 2026
    the owner also chose to show no on-screen affiliate disclosure, after
    being told the programme-terms risk. The same day the owner decided the
    link must open the card's product page, as Cube Cobra's does, and
    explicitly allowed a migration for this item (`0015`) after being told
    the deploy-order cost. See "Buying a card from the detail box" in
    [card-browser.md](card-browser.md).
    Merged `c9c4fa8` on 17 December 2026, with the affiliate code set in
    Vercel's Production environment and `0015` applied to production first.
    Product ids reach production only through `sync-cards`; until a card has
    one its link falls back to a TCGplayer search. Why the order matters is
    in [database.md](database.md).
6r. ✅ The "Buy on TCGplayer" link on each card's own page, `/cards/{type}/{slug}`,
    a follow-up to 6q, approved by the owner on 17 December 2026. It sits in
    the page's header and opens the representative printing's product, as the
    `/cards` box does. Merged `8d98b33` on 18 December 2026, no migration.
    Why the page may carry it is in
    [chrome-and-theme.md](chrome-and-theme.md); how it works is "Buying a
    card from the detail box" in [card-browser.md](card-browser.md).
6s. ✅ "Buy this cube on TCGplayer", a follow-up to 6r, designed by the owner
    from mockups on 18 December 2026: a Buy button in a cube's header, on the
    public page and the editor, whose menu sends the main deck or the whole cube to
    TCGplayer's Mass Entry as a form POST, and on a narrow public page the
    action row as one row of icon tiles. The owner also approved the Buy
    tile's accent outline. Merged `9f6bc51` on 18 December 2026, no
    migration. See "Buying a whole cube" in
    [card-browser.md](card-browser.md), the tiles in
    [cube-access.md](cube-access.md), and the accent exception in
    [chrome-and-theme.md](chrome-and-theme.md).
6t. ✅ The card pool written ahead by a cron, a follow-up to 6o after
    production logged two or three failed card-pool refreshes every six hours
    that never reached Sentry. Each six-hour period is now its own entry,
    written ten minutes ahead by `/api/cron/card-pool` (vercel.json). It
    also fixes `sharedCache` keying on the callback's text, which meant no
    page ever found an entry a cron wrote. Merged `786ee05` on 22 December
    2026, no migration. See [page-speed.md](page-speed.md) and
    [monitoring.md](monitoring.md).
6u. ✅ Every Buy link and the cube's Mass Entry form tagged with Impact's
    `subId1`, naming the surface pressed, approved by the owner on 22
    December 2026, so Impact's purchases split by surface the way `buy_click`
    does. Merged `778ad92` on 22 December 2026, no migration. See "Buying a card from the detail box" in
    [card-browser.md](card-browser.md) and the registry in
    [monitoring.md](monitoring.md).
6v. ✅ A daily import of Impact's affiliate data, approved by the owner on 22
    December 2026 together with its migration, which lifts the parking of
    "anything needing a migration" below for this item only. It follows 6u,
    the `subId1` tagging, whose surfaces it splits clicks and orders by.
    `/api/cron/impact` writes the actions, their items and daily click counts
    to the `affiliate_*` tables, and `npm run stats` reports them. **Migration
    `0016`**: applied to dev, and to production on 22 December 2026 through
    the Supabase connector on the owner's approval, before the merge;
    `CRON_SECRET` was set in Vercel Production the same day. Merged
    `fdf76f7` on 22 December 2026. See "Affiliate performance (Impact)" in
    [monitoring.md](monitoring.md) and the cron bullets in
    [security.md](security.md).
6w. ✅ A draft's dealt cards come from the shared card pool, a follow-up to
    6h, added by the owner on 28 December 2026 after a day of drafting took
    Supabase egress to 358 MB against about 75 MB without, with the free
    plan's cycle at risk. Each pick read every dealt card's row twice, about
    350 KB; now about 25–30 KB. Merged `ea398ef` on 28 December 2026, no
    migration. See "What a pick costs on the server" in [draft.md](draft.md).
6x. ✅ Impact clicks exported one day at a time, a fix to 6v found by the
    daily production monitor and approved by the owner on 28 December 2026.
    ClickExport takes a single `Date`, so the range the import sent was
    ignored and each run read only its own morning's clicks. Each run now
    re-reads the last seven finished days and replaces them, and the pure
    `check:impact` runs in CI. Merged `037e834` on 28 December 2026, no
    migration. See "Affiliate performance (Impact)" in
    [monitoring.md](monitoring.md).
6y. ✅ Sign-in, settings and moderation actions stop expiring the shared cache,
    a follow-up to 6p found in production logs from 25 to 28 December 2026
    and approved by the owner on 28 December 2026:
    every username claim, and most likely every sign-out, was followed by an
    off-cron foreground read of the card pool, because the
    `revalidatePath("/", "layout")` those actions kept reaches every
    instance. They now re-render with `refresh()`, and `check:pool` allows
    no `revalidatePath` at all. Merged `1e5ca7c` on 28 December 2026, no
    migration. See [page-speed.md](page-speed.md) and
    [auth.md](auth.md).

**Next**

8. The Draftmancer round trip — a spike, not a build.

**Workflow** (items 10 to 14, all of which are about how the work gets done rather
than what ships)

10. ✅ Give Claude the data — `npm run stats`, the read-only production role, MCP.
11. ✅ The four agents in `.claude/agents/`.
12. Automation worth having.
13. How we work, changed.
14. ✅ CLAUDE.md, split by what it costs not to know. This doc set is that item.

**Parked, with the decision already made — do not re-argue these.** Multiplayer
draft lobbies are **not being built**: item 8, the Draftmancer handoff, is the
answer instead. **Limited formats are not being built either**, decided 27
September 2026: no sealed tab, no retail sealed or retail draft at printed odds,
because Rift Atlas's sealed builder already does it well; item 7 was removed
for that reason, and the items after it kept their numbers. Also parked: one shared filter expression language (the card pool
is small enough that it is not required yet), proxy sheets, a deck builder over a
drafted pool, cube snapshots, a public read API, surfacing draftability on the cube
page, and anything needing a migration. The doc records your reason for each.

**The old phase-2 list is superseded** and is only in git history now. It led with
search syntax and had multiplayer lobbies at item 4, and both of those are decided
the other way.

## Phase 1 milestones

1. ✅ Scaffold — Next.js + Tailwind + Drizzle + Supabase, env setup, CI.
2. ✅ Card ingestion — sync script, all sets, per-set counts verified.
3. ✅ Card browser — `/cards`, filters for set/domain/type/rarity, name search.
4. ✅ Auth + profiles — magic links, username claim.
5. ✅ Cube CRUD — create/edit/delete, add/remove cards, sections.
6. ✅ Cube view — public page, domain/cost grouping, view toggle, clone.
7. ✅ Deploy to Vercel with the production domain — live at cubebound.gg.

Phase 1 is done, and so is bulk import. What comes next is under "Build order"
above.
