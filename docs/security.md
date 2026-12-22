# Security posture

Audited before the first wide share. What was checked, and what it turned up.

**Verified sound, don't undo it:**
- **RLS deny-all holds.** The publishable key was fired directly at PostgREST:
  `cubes`, `users`, `cube_cards`, `drafts`, `cube_follows` and `cards` all
  return zero rows, and `INSERT` returns 401. That is the backstop working —
  see [cube-access.md](cube-access.md) for why it exists rather than SELECT policies.
- **No secret has ever been committed.** `.env*` is gitignored bar the example,
  and a scan of full history turns up only placeholders.
- **Every mutation is gated.** All 30 server actions in the four files
  `check:cube-ownership` reads call one of `requireOwnedCube` /
  `requireDraftableCube` / `requireOwnDraft` / `requireFollowableCube` /
  `requireAdmin` / `requireCreator` / `getCurrentUser`, and the check fails the build if a new one
  doesn't. **The fifth `"use server"` file, `src/app/auth/actions.ts`, is not
  among them** — its five sign-in actions are gated on their own provider
  allowlist and on `getUser()`, but they sit outside that structural guarantee
  rather than inside it. That predates OAuth (`claimUsername` has always lived
  there) and is worth closing separately. **The sixth, `src/app/settings/actions.ts`,
  sits outside it by design**: `deleteOwnAccountAction` takes its target from
  `getCurrentUser()` and reads a single field from the form, which it *compares*
  and never selects on, so there is no caller-supplied id left to gate.
  `check:account-deletion` asserts that structurally — that `confirm` is the only
  key read — which reaches the same guarantee by a different route. CSRF is
  covered by Next's Server Action origin check — a spoofed `x-forwarded-host`
  without a matching `Origin` is rejected.
- **The auth callback's `next=` cannot leave the origin.** `${origin}${next}`
  was tested against `//evil`, `/\evil`, `///evil` and an absolute URL: the
  authority is already fixed by the time the path is appended. Since sign-in
  began carrying a return path, `safeReturnPath` also refuses those shapes
  before they get that far; see [auth.md](auth.md).
- **No `dangerouslySetInnerHTML` anywhere**, and the only rendered email
  address is your own on `/welcome`.
- **The cube's Buy button sends another company a card list and nothing that
  identifies the cube.** It is a form POST to TCGplayer (see "Buying a whole
  cube" in [card-browser.md](card-browser.md)), and an unlisted cube's *URL is
  the secret*, so two things hold it shut. `tcgplayerMassEntryForm` emits
  exactly two fields, the card names and counts and our affiliate link
  (whose only addition is the fixed `cube` surface, as `subId1`), and takes
  nothing a caller could put a cube's name, slug or owner into; and the
  form carries `rel="noopener noreferrer"`, so the browser sends no `Referer`
  naming the page it was posted from. `check:buy-link` fails if either
  changes. **A future CSP must allow `https://store.tcgplayer.com` in
  `form-action`**: a `form-action 'self'` would break the button with no error
  on our side, which is noted where the CSP will be written, in
  `next.config.ts`.

**Fixed in this pass:**
- **Response headers were entirely absent.** `next.config.ts` now sets
  `X-Frame-Options`, `frame-ancestors 'none'`, `nosniff`, `Referrer-Policy` and
  a `Permissions-Policy`. The referrer one is load-bearing: every page fetches
  card art from Riot's CDN, and an unlisted cube's *URL is the secret*. Chrome
  already truncates to the origin; this stops that being a browser default.
- **`tunnelRoute` was removed** — see the note in `next.config.ts`.
- **The card browser's filters were uncapped**, so a kilobyte-long `?q=` became
  a kilobyte-long `ILIKE` across 1,288 rows. Now 100 chars, matching the cube
  searches.

**Known and accepted, not fixed in code:**
- **Sign-in has no application-level throttle.** Anyone can ask for a magic
  link to any address, which spends your Supabase quota and sends from your
  domain — a deliverability risk to `cubebound.gg` more than a security one.
  Supabase's own auth rate limit is the only brake; **set it deliberately in
  the dashboard** rather than inheriting a default. **OAuth narrows this
  without closing it**: `signInWithOAuth` sends no mail and spends no quota, so
  every visitor who takes a provider button is one who never touches the limit —
  but the magic-link endpoint is still there and still unthrottled.
- **No report or takedown path** for user-written cube text now that Explore
  indexes it. That matters more the wider this goes.
- **`/api/cron/card-popularity` and `/api/cron/card-pool` are
  unauthenticated.** Anyone can call them, and they carry no `CRON_SECRET`
  check. Accepted because they return nothing (204 or 500, no body), and each
  reads through the shared cache behind a memo held for a minute, so once a
  period's entry exists a call costs no database read at all: the most a
  caller can force is the read the cron pays anyway, a few minutes earlier
  than it would have run. If that changes, gate them on Vercel's `CRON_SECRET`
  bearer header, as the third cron already is.
- **`/api/cron/impact` is authenticated, unlike those two.** It writes to the
  database and spends Impact's rate limit with our token, so the reasoning
  above does not cover it: it requires Vercel Cron's `Authorization: Bearer
  $CRON_SECRET`, compared in constant time, answers 401 to anything else, and
  **refuses to run at all when `CRON_SECRET` is unset**, with a 500 and a
  Sentry message, rather than falling open (with no Impact credentials
  either, as in dev and previews, there is nothing to guard and it answers
  204). The bearer check comes before any write, the `skipped` row included,
  so an outside caller can never put a row in the database. **The Impact credentials,
  `IMPACT_ACCOUNT_SID` and `IMPACT_AUTH_TOKEN`, are Secret values in Vercel's
  Production environment only**: never Preview, never `.env.local`, never
  `NEXT_PUBLIC_`. A Preview with them would import into whatever database it
  points at, and unset is the designed state everywhere but production (the
  import logs a skip and does nothing). The token is read-only, `GET` on
  Actions, Clicks and Reports plus Jobs Management's "Retrieve job" and
  "Download job" (the click export runs as a job), and nothing in the import logs or throws a
  response body or a request header, since bodies carry customer fields and
  headers carry the token. `CRON_SECRET` is Production-only and Secret too.

**Also fixed, after measuring rather than assuming:**
- **The OG image routes are the most expensive unauthenticated endpoint** — a
  database read, a fetch of the cover art and a PNG render each. This file used
  to claim the day-long CDN cache was bypassable on all of them via `?v=…`, and
  half of that was wrong. Measured against production: the site-wide
  `/opengraph-image` is prerendered and every random query returned a cache
  **HIT**, while `/cube/…/opengraph-image` returned **MISS** every time at
  1–2.5s each. So only the dynamic per-cube and per-profile previews were
  amplifiable. `src/middleware.ts` now 308s any query string on an
  `/opengraph-image` path to the bare path, collapsing every variant onto one
  cache entry, and skips session refresh there entirely — scrapers carry no
  cookies, so that was a Supabase round trip per scrape for a route that could
  not use the result.
  **It must be a redirect, not a rewrite**: Vercel keys the CDN on the incoming
  URL, so a rewrite would change nothing. And **Next appends its own hash** to
  `og:image` (`?c2531773f482a645`), so legitimate scrapers do go through the
  redirect — `check:share-previews` follows the advertised URL and compares the
  bytes against the cube's own preview. Comparing against a *size* instead let a
  mutation through that sent every cube to the generic site image.

## Still open

- Still open before a wide launch: a **Supabase auth rate limit** (not code —
  see above). Moderation covers hiding, suspension and removal, and an account
  can now delete itself from `/settings`; a user-facing *report* path is still
  absent, so problems have to be noticed rather than reported.
