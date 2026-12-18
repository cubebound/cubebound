# Moderation

Owner-only, and deliberately small. `users.is_admin` is the flag; there is no
moderator role beyond it yet.

- **Suspend and hide are the primary verbs; delete is the last resort.** There
  is no point-in-time recovery on this plan, so a wrong delete cannot be undone
  from anywhere. All three delete paths require the cube name or username typed
  exactly, and a check fails the build if any of them stops *comparing* that
  confirmation — `check:cube-ownership` for the two a moderator drives,
  `check:account-deletion` for an account deleting itself. Checking only that
  the word `confirm` appears is not enough: that let a mutation through which
  deleted the guard and left the variable behind.
- **`canViewCube` is still the one read rule**, now taking `hiddenAt` and
  `ownerSuspendedAt`. Those live on `ViewableCube` as a required type rather
  than being read loosely, so adding a moderation state breaks every call site
  that has not considered it — which is how the check scripts caught up.
- **A hidden cube stays visible to its owner; a suspended account's cubes do
  not, even to the owner.** Hiding tells the owner why, on the page, because
  otherwise they conclude the site is broken and email about it. Suspension is
  the account being switched off, so it applies to them too. Admins see
  everything, since reviewing what you hid is the job.
- **Suspension stops the account acting, not only being seen.** `suspensionError`
  is checked in `requireOwnedCube`, `createCubeAction`, `requireCreator` (the
  paste-a-list starting point), the clone path, the draft
  gate and the follow gate. It was missing at first: a suspended account could go
  on creating and editing cubes — invisible to everyone, but still accumulating
  against the 25-cube ceiling, and a suspension that lets you keep working is not
  one. Read paths deliberately do **not** use it, because the moderator still has
  to look at what the account made. `check:moderation` asserts every write gate
  calls it.
- **`is_admin` is not writable from the web at all.** No form field, no action,
  no input reaches it — the only ways to set it are SQL and the dev-only
  `dev:login --admin`. A moderator therefore cannot be created by a bug in a
  form, only by someone with database access.
- **`canUseCube` is separate from `canViewCube`**: readable is not usable.
  Cloning, drafting, following and the cube's Buy list all go through the
  stricter one, so a hidden cube cannot be copied out from under the moderation
  by its own owner.
- **The exclusion lives in `conditions()` in `discovery.ts`, above the
  `includeNonPublic` branch**, so it applies to *every* listing — Explore, a
  profile, the followed tab, the sitemap, and the owner's own `/cubes`. That
  last one is the point: the owner's list is where a hidden cube would
  otherwise still be advertised. **A listing calls `conditions()` rather than
  writing its own `where`**, however narrow its select: the sitemap's query
  restated `visibility = 'public'` and the card floor, which looked complete and
  silently dropped the moderation pair, so a hidden cube and a suspended owner's
  cube stayed in `/sitemap.xml` — the worst place to leak one, because a crawler
  fetches, indexes and caches it long after the row changed.
- **It reaches the card statistics too, and that is the one place a miss would
  be invisible.** The percentages are computed over cubes their owners marked
  private, so nobody reading "in 34% of cubes" can see which cubes those were; a
  hidden cube that still moves a published number is moderation that did not
  take. It holds because the reader goes through the same `conditions()` rather
  than counting cubes for itself (see [discovery.md](discovery.md)), and
  `check:moderation` asserts it end to end: a private cube at the floor counts,
  hiding it or suspending its owner stops it counting, and un-doing either
  restores it. **In production that takes as long as the popularity cache
  holds, not an instant:** the numbers come from a cache shared across
  instances with a memo per instance in front of it (the layering and its worst
  case are in [discovery.md](discovery.md)). A moderation action's
  `revalidatePath('/', 'layout')` does expire the shared entry as a side
  effect ([page-speed.md](page-speed.md)), but that is not relied on, and each
  warm instance's memo still holds its copy for up to five minutes.
  The check runs outside Next, where there is no shared layer, and resets the
  memo itself, so it proves the exclusion but not the timing. Clearing the
  statistic deliberately on a moderation action, with `revalidateTag` and the
  memo, is a choice not yet made, for a percentage nobody can trace back to a
  cube.
- **The pick statistics the bots rate cards by obey the same rules, plus one.**
  `readPickStats` goes through `conditions({ includeNonPublic: true })`, so
  picks in a hidden cube or a suspended owner's cube do not count and picks in
  a private cube do; and **a suspended drafter's picks do not count either**,
  through a `drafter` alias of `users`, since `users` there is the cube owner.
  A miss here would be even less visible than a percentage, because it would
  only move what bots take. **The values are frozen into each draft at its
  start** ([draft.md](draft.md)), so a later moderation action changes drafts
  started after it and never one already played. `check:moderation` asserts
  each exclusion end to end, and that undoing it restores the pick.
- **`moderation_log` is outside every cascade.** `actor_id` sets null and
  `target_id` is deliberately not a foreign key, because the record has to
  outlive both the moderator and the thing acted on; `snapshot` is the only
  trace a deleted cube or account leaves. Unlike `recordCubeChange`, logging
  here does **not** swallow failures, and it is written *before* the action, so
  an action with no audit trail cannot happen.
- **An account can delete itself from `/settings`, and that path deliberately
  inherits neither of the admin path's refusals.** `deleteUserAction` refuses
  self-deletion and refuses deleting another admin; both exist to stop a
  moderator acting on the wrong row, and neither means anything when the actor
  *is* the row. So an **admin can delete their own account** — and because
  nothing in `src/` writes `is_admin`, the last one doing that leaves
  `/moderation` unreachable until someone runs SQL against production, which is
  why `/settings` asks `countAdmins()` and warns on the form. And a
  **suspended account can delete itself**: `suspensionError` gates the paths
  that let an account go on building things, and refusing here would turn a
  suspension into data retention. Both are decisions, not oversights, and
  `check:account-deletion` pins the second one — `check:moderation` reads the
  write gates structurally and `src/app/settings/actions.ts` is deliberately not
  among them, so without that case either answer would pass the whole gate.
- **There is no grace period and no soft delete.** Submitting the form deletes
  the row. A window in which the account still exists means keeping the data
  you have just told someone is gone, plus a restore path and a signed-out way
  to reach it, and none of that is worth building at this size. The copy on
  `/settings` and `/privacy` therefore says the deletion is immediate.
- **Not every `moderation_log` row has a moderator.** A self-deletion writes
  `account_self_deleted` with a **null** `actor_id`: the actor is the row being
  deleted, so even writing the id would leave the FK to null it a moment later.
  `actor_username` is NOT NULL and is what keeps the row readable, which is what
  makes "where did that cube go" answerable afterwards. `ModerationEntry.actorId`
  is `string | null` for that reason, so anything rendering the log has to
  handle a missing actor rather than assume one.
- Deleting an account deletes the **`auth.users`** row, not just the profile.
  Deleting the public row alone would leave an auth account that can still sign
  in and claim a fresh username on `/welcome` — the same person, a clean slate,
  no record.
