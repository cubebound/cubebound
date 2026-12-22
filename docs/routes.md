# Routes

```
/                                     landing — most-followed and recently updated cubes,
                                      most-cubed cards; see [discovery.md](discovery.md)
/cards                                card browser (milestone 3)
/cards/{type}/{slug}                  "Cards commonly cubed with {card}" — exists only
                                      for a card over the distinct-owner floor
/guides/riftbound-cube-drafting       the format explained — static, no data
/guides/draftmancer                   export a cube and draft it with friends — static, no data
/privacy                              privacy policy — static, must match the code
/explore                              public cube search — ?q= &card= &sort= &page=
/u/{username}                         public profile — their public cubes; ?q= &page=
/profile                              redirect to your own /u/{username}
/settings                             account settings — sign-in methods, delete your account
/login  /welcome  /auth/callback      magic link, username claim, PKCE exchange
/cubes                                the signed-in user's cubes; ?tab=followed &q= &page=
/cubes/new                            choose how a new cube starts;
                                      ?start=clone|list|set|empty,
                                      &from={username}/{slug} pre-fills the clone form
/cube/{username}/{slug}               public view — visibility-gated;
                                      307s the cube's own owner to /edit
/cube/{username}/{slug}/edit          owner editor;
                                      ?mode=maybeboard|primer|analytics|log|browse|import
/cube/{username}/{slug}/settings      rename, visibility, delete
/cube/{username}/{slug}/draft         solo draft against bots — any viewer, not just the owner
                                      ?draft={id} opens a specific one, else the latest
                                      ?new=1 is the settings screen:
                                      Draftmancer export | bots | Crack-A-Pack
/cube/{username}/{slug}/draftmancer.txt  the cube as a Draftmancer Custom Card List
                                      ?packSize= &legendSlots= &… is the pack template;
                                      a route handler, so it gates itself — see [exports.md](exports.md)
/cube/{username}/{slug}/pack.png      one pack drawn as an image — see [crack-a-pack.md](crack-a-pack.md)
                                      ?seed= &packSize= &… regenerates it deterministically;
                                      ?tier=preview is the on-page size, ?dl=1 downloads;
                                      needs an account, unlike the export beside it
/drafts                               every draft the signed-in user has sat in
/robots.txt  /sitemap.xml             crawl rules; static pages + public cubes and
                                      profiles + the card pages that exist
/opengraph-image                      share previews — also under /cube/… and /u/…
/api/cron/card-popularity             Vercel Cron, hourly at :50 (vercel.json) — writes the
                                      next hour's popularity entry; 204, no body, not navigable,
                                      so no loading.tsx; see [discovery.md](discovery.md)
/api/cron/card-pool                   Vercel Cron, at :50 before each six-hour UTC period —
                                      writes the next period's card-pool entry; the same
                                      shape; see [page-speed.md](page-speed.md)
/api/cron/impact                      Vercel Cron, daily at 14:20 UTC — imports Impact's
                                      affiliate actions and clicks; needs CRON_SECRET's
                                      bearer header, unlike the two above; 204, no body;
                                      see [monitoring.md](monitoring.md), [security.md](security.md)
```

- **A card page decides whether it exists in `layout.tsx`**, above its
  `loading.tsx`, for the same reason every owner-only cube route does
  ([cube-access.md](cube-access.md)). Three different things 404 there and they
  are indistinguishable from outside, deliberately: an unknown slug, a
  non-canonical spelling of a real card, and a real card below the
  distinct-owner floor ([card-browser.md](card-browser.md)). The third is why
  they have to look alike — "this card exists but has no page" is itself a
  statement about how few people run it, and on a site this size that is close
  to a statement about which people. `generateMetadata` repeats the same test,
  because metadata is generated before the layout's `notFound()` is reached.
  `check:discovery` asserts the **status** rather than the body, since the
  boundary makes a soft 404 the silent default.
- **`/cards` keeps its `loading.tsx` inside the `(browser)` route group**, not
  in `src/app/cards/`. There it would also sit above `cards/[type]/[slug]/layout.tsx`
  and commit a 200 before that layout could 404 an unknown card page, the
  trap above. The group scopes the boundary to the browser alone, the way
  `(public)` does for a cube page. A new route under `/cards` gets its own
  boundary, never one in the segment root.
- **`/` deliberately has no `loading.tsx`, and streams through a `<Suspense>`
  per section instead.** It reads data, so by the root `CLAUDE.md`'s rule it
  would otherwise want one, but a loading boundary commits HTTP 200 as soon
  as its shell flushes, and the page's first job is the near-miss `?code=`
  redirect to `/auth/callback` ([auth.md](auth.md)), which `check:magic-link`
  asserts is a 30x. A root-level `loading.tsx` would also become the boundary
  for every route without its own, `/login`, `/welcome`, the guides and
  `/privacy` among them. Per-section boundaries let the hero paint at once
  while the queries run side by side.

Server Actions live in `src/app/cube/actions.ts`, `src/app/auth/actions.ts`,
`src/app/cube/[username]/[slug]/draft/actions.ts`, `src/app/explore/actions.ts`,
`src/app/moderation/actions.ts` and `src/app/settings/actions.ts`.
