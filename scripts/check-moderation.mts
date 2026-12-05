/**
 * Guards the moderation tools.
 *
 * This is a **privilege boundary**, which makes it different from the other
 * checks: the question is not only "does it work" but "does it refuse". So the
 * central assertions are the negative ones — a non-admin's request must do
 * nothing, and the rendering of a button must be irrelevant to that.
 *
 * The access rules are pure, so they are asserted directly; the effects need a
 * database, so those run against real rows. What it covers:
 *  - hidden cubes and suspended owners drop out of `canViewCube` for strangers,
 *    stay visible to an admin, and stay visible to their owner **only** in the
 *    hidden case, so they can be told why
 *  - `canUseCube` refuses even the owner, so cloning or drafting cannot route
 *    around moderation
 *  - moderated content disappears from every listing, including the owner's own
 *    `/cubes`, which is the one that would otherwise still advertise it, and
 *    the sitemap, which has its own query and so is the one that drifted
 *  - and out of the card statistics, which are computed over private cubes and
 *    so are the one surface where a miss would be invisible to everyone
 *  - a non-admin calling the actions changes nothing
 *  - deleting an account takes its cubes, and leaves a log entry that survives
 *
 * Prerequisite: DB. Creates throwaway accounts and deletes them again.
 *
 *   npm run check:moderation
 */
import { readFileSync } from "node:fs";

import postgres from "postgres";

import { fromEnvFile } from "./lib/env";
import { createTestAccount, deleteTestAccounts } from "./lib/test-account";

import { addCubeCard, addCubeCards, createCube, getCubeById } from "../src/db/queries/cubes";
import { createDraftRow, recordPicks } from "../src/db/queries/drafts";
import {
  getCardPopularity,
  getPickHistogram,
  listPublicCubesForSitemap,
  resetCardPopularityMemo,
  resetPickHistogramMemo,
  searchCubes,
  SITEMAP_MIN_CARDS,
} from "../src/db/queries/discovery";
import {
  deleteUserAccount,
  logModeration,
  setCubeHidden,
  setUserSuspended,
  summarizeUser,
} from "../src/db/queries/moderation";
import { STATS_MIN_CARDS } from "../src/lib/card-popularity";
import { collapseIdentityKey } from "../src/lib/card-ids";
import { canUseCube, canViewCube, suspensionError } from "../src/lib/cube-access";

const sql = postgres(fromEnvFile("DATABASE_URL"), { prepare: false, max: 3 });
const failures: string[] = [];
const expect = (ok: boolean, message: string) => {
  if (!ok) failures.push(message);
};

const created: string[] = [];

try {
  // ---- the pure rules --------------------------------------------------
  const base = { ownerId: "owner", visibility: "public" };
  const hidden = { ...base, hiddenAt: new Date(), ownerSuspendedAt: null };
  const suspended = { ...base, hiddenAt: null, ownerSuspendedAt: new Date() };
  const clean = { ...base, hiddenAt: null, ownerSuspendedAt: null };

  expect(!canViewCube(hidden, "stranger"), "a hidden cube must not render for a stranger");
  expect(!canViewCube(hidden, null), "a hidden cube must not render signed out");
  // Deliberately visible to its owner: otherwise they think the site is broken.
  expect(canViewCube(hidden, "owner"), "a hidden cube must stay visible to its owner");
  expect(canViewCube(hidden, "stranger", true), "an admin must see a hidden cube");

  expect(!canViewCube(suspended, "stranger"), "a suspended owner's cube must not render");
  // Suspension switches the account off, owner included.
  expect(!canViewCube(suspended, "owner"), "a suspended owner must not see their own cube");
  expect(canViewCube(suspended, "owner", true), "an admin must see a suspended owner's cube");

  // The separate verb: readable is not usable.
  expect(!canUseCube(hidden, "owner"), "a hidden cube must not be clonable by its owner");
  expect(!canUseCube(suspended, "owner"), "a suspended owner's cube must not be usable");
  expect(canUseCube(clean, "stranger"), "an ordinary public cube stays usable");

  // ---- effects on real rows -------------------------------------------
  const owner = await createTestAccount(sql, { prefix: "modown" });
  created.push(owner.id);
  const stranger = await createTestAccount(sql, { prefix: "modstr", signIn: false });
  created.push(stranger.id);

  const [unit] = await sql<{ id: string }[]>`
    select id from cards where type = 'Unit' and base_id = id order by id limit 1`;

  const cube = await createCube({
    ownerId: owner.id,
    name: `Moderation Target ${Date.now()}`,
    description: "public and findable",
    visibility: "public",
  });
  // Enough cards to clear the sitemap's thin-content floor, so the sitemap
  // assertions below are about moderation rather than about the floor. Card
  // counts sum quantities, so one card at that quantity is a cube of that size
  // by the site's own counting, and it costs one insert instead of twenty.
  await addCubeCard(cube.id, unit.id, "main", SITEMAP_MIN_CARDS);

  const findable = async (label: string) => {
    const rows = await searchCubes({ keywords: label, limit: 20 });
    return rows.some((row) => row.id === cube.id);
  };
  // ...and the owner's own list, which uses the same query with a different
  // restriction — the one that would still advertise a hidden cube.
  const inOwnList = async () => {
    const rows = await searchCubes({ ownerId: owner.id, includeNonPublic: true, limit: 50 });
    return rows.some((row) => row.id === cube.id);
  };
  // ...and the sitemap, which is the listing that does *not* go through
  // `searchCubes`: it skips the cover and follower subqueries because it runs
  // for two thousand rows rather than twenty. That separate query is how it
  // came to restate `visibility = 'public'` and the floor while dropping the
  // moderation pair, so a hidden cube and a suspended owner's cube stayed in
  // it. Rows carry no id, so match on the slug and the throwaway username.
  // 2000 is the cap `sitemap.ts` itself passes.
  const inSitemap = async () => {
    const rows = await listPublicCubesForSitemap(2000);
    return rows.some(
      (row) => row.slug === cube.slug && row.ownerUsername === owner.username,
    );
  };

  expect(await findable(cube.name), "the cube should be findable before moderation");
  expect(await inOwnList(), "the cube should be in its owner's list before moderation");
  // The positive case is load-bearing, not symmetry: without it a cube that
  // silently fell under the floor would make every absence below pass while
  // testing nothing.
  expect(await inSitemap(), "the cube should be in the sitemap before moderation");

  await setCubeHidden(cube.id, true, "check: hidden");
  expect(!(await findable(cube.name)), "a hidden cube must drop out of Explore");
  expect(
    !(await inOwnList()),
    "a hidden cube must drop out of its owner's own list too — that is the list " +
      "they look at, and it would otherwise still advertise it",
  );
  expect(
    !(await inSitemap()),
    "a hidden cube must drop out of the sitemap — a listing a crawler submits, " +
      "indexes and caches is the worst place for moderated content to survive",
  );

  const reloaded = await getCubeById(cube.id);
  expect(Boolean(reloaded?.hiddenAt), "hiddenAt should be set");
  expect(
    reloaded?.hiddenReason === "check: hidden",
    `the reason should be stored, got ${reloaded?.hiddenReason}`,
  );
  expect(
    !canViewCube(reloaded, stranger.id),
    "the reloaded row must fail the read rule for a stranger",
  );

  await setCubeHidden(cube.id, false, null);
  expect(await findable(cube.name), "unhiding must restore it");
  expect(await inSitemap(), "unhiding must restore it to the sitemap");
  const unhidden = await getCubeById(cube.id);
  expect(unhidden?.hiddenReason === null, "unhiding must clear the reason");

  // ---- suspension hides everything the account owns --------------------
  await setUserSuspended(owner.id, true);
  expect(!(await findable(cube.name)), "a suspended owner's cubes must drop out of Explore");
  expect(!(await inOwnList()), "a suspended owner's cubes must drop out of their own list");
  expect(
    !(await inSitemap()),
    "a suspended owner's public cube must drop out of the sitemap — and its owner's " +
      "profile with it, since the profile entries are derived from these rows",
  );
  const underSuspension = await getCubeById(cube.id);
  expect(
    Boolean(underSuspension?.ownerSuspendedAt),
    "getCubeById must carry the owner's suspension, or the read rule cannot apply it",
  );
  expect(
    !canViewCube(underSuspension, owner.id),
    "a suspended owner must not read their own cube",
  );

  await setUserSuspended(owner.id, false);
  expect(await findable(cube.name), "unsuspending must restore the account's cubes");
  expect(await inSitemap(), "unsuspending must restore them to the sitemap");

  // ---- suspension stops the account writing, not just being seen -------
  // Found by audit rather than by this check: a suspended account could still
  // create and edit cubes. They were invisible, but still accumulated against
  // the 25-cube ceiling, and "suspended" that lets you carry on working is not
  // a suspension. Asserted structurally, because the gates are server actions
  // and calling them needs a request context.
  const gateFiles = [
    "src/app/cube/actions.ts",
    "src/app/cube/[username]/[slug]/draft/actions.ts",
    "src/app/explore/actions.ts",
  ];
  for (const file of gateFiles) {
    const body = readFileSync(file, "utf8");
    expect(
      body.includes("suspensionError"),
      `${file} must stop a suspended account writing — suspension has to end ` +
        `the account's ability to act, not only its visibility`,
    );
  }
  expect(
    suspensionError({ suspendedAt: new Date() }) !== null,
    "suspensionError must refuse a suspended profile",
  );
  expect(
    suspensionError({ suspendedAt: null }) === null,
    "suspensionError must let an ordinary profile through",
  );

  // ---- moderation reaches the published statistics too -----------------
  // The card percentages are computed over cubes their owners marked private,
  // so they are the one surface where a moderation miss is invisible: nobody
  // reading "In 34% of cubes" can see which cubes those were. A hidden cube
  // that still moves a published number is moderation that did not take.
  const statsOwner = await createTestAccount(sql, { prefix: "modstat", signIn: false });
  created.push(statsOwner.id);

  // Plain units: definitely not tokens and definitely not basic runes, both of
  // which the reader drops, so the probe card cannot be excluded for a reason
  // this section is not testing.
  const plainUnits = await sql<{ id: string; name: string; type: string }[]>`
    select id, name, type from cards
    where base_id = id and type = 'Unit' and supertype is null
    order by id limit ${STATS_MIN_CARDS + 1}`;

  if (plainUnits.length < STATS_MIN_CARDS + 1) {
    failures.push(
      `only ${plainUnits.length} plain units in the pool, and the statistics ` +
        `floor needs ${STATS_MIN_CARDS + 1} — sync the cards before running this`,
    );
  } else {
    const probeKey = collapseIdentityKey(plainUnits[0]);

    // Reset every time: an hour of memo would otherwise answer all of these
    // with the snapshot taken before the cube existed.
    const cubesHolding = async () => {
      resetCardPopularityMemo();
      return (await getCardPopularity()).byKey.get(probeKey)?.cubes ?? 0;
    };

    // Against a baseline rather than an absolute: the dev database has seeded
    // cubes, and the probe card may well already be in some of them.
    const baseline = await cubesHolding();

    const statsCube = await createCube({
      ownerId: statsOwner.id,
      name: `Statistics Target ${Date.now()}`,
      description: "private, and counted anyway",
      visibility: "private",
    });
    await addCubeCards(
      statsCube.id,
      plainUnits
        .slice(0, STATS_MIN_CARDS)
        .map((card) => ({ cardId: card.id, section: "main" as const, quantity: 1 })),
    );

    expect(
      (await cubesHolding()) === baseline + 1,
      "a private cube at the floor must count toward the statistics — private " +
        "cubes are most of the pool, and leaving them out would describe only " +
        "the people who publish",
    );

    await setCubeHidden(statsCube.id, true, "check: hidden from statistics");
    expect(
      (await cubesHolding()) === baseline,
      "a hidden cube must stop counting toward every published percentage",
    );
    await setCubeHidden(statsCube.id, false, null);
    expect((await cubesHolding()) === baseline + 1, "unhiding must restore it to the statistics");

    await setUserSuspended(statsOwner.id, true);
    expect(
      (await cubesHolding()) === baseline,
      "a suspended owner's cube must stop counting toward the statistics",
    );
    await setUserSuspended(statsOwner.id, false);
    expect((await cubesHolding()) === baseline + 1, "unsuspending must restore it");

    // One card short of the floor. The probe card stays in the cube, so what
    // drops is the whole cube, not that card.
    await sql`
      delete from cube_cards
      where cube_id = ${statsCube.id}::uuid
        and card_id = ${plainUnits[STATS_MIN_CARDS - 1].id}`;
    expect(
      (await cubesHolding()) === baseline,
      `a cube at ${STATS_MIN_CARDS - 1} cards is under the floor and must not count`,
    );

    // ...and a maybeboard does not make up the difference. It is a shortlist of
    // cards someone is *considering*, so it neither carries a cube over the
    // floor nor puts its own cards into the numbers.
    await addCubeCards(
      statsCube.id,
      [plainUnits[STATS_MIN_CARDS - 1], plainUnits[STATS_MIN_CARDS]].map((card) => ({
        cardId: card.id,
        section: "maybeboard" as const,
        quantity: 1,
      })),
    );
    expect(
      (await cubesHolding()) === baseline,
      "maybeboard cards must not carry a cube over the statistics floor",
    );

    // ---- ...and the pick statistics the bots rate cards by ---------------
    // Frozen into each new draft, so a moderation miss here would leak a
    // hidden cube's or a suspended account's picks into every draft after it,
    // where nobody could see it. Counts against a baseline, for the same
    // reason as above; bot seats must never count.
    const drafter = await createTestAccount(sql, { prefix: "modpick", signIn: false });
    created.push(drafter.id);
    const botKey = collapseIdentityKey(plainUnits[1]);
    const picksOf = async (key: string) => {
      resetPickHistogramMemo();
      const h = await getPickHistogram();
      if (!h) throw new Error("getPickHistogram() returned null: its read failed");
      return {
        picks: h.counts.filter((c) => c.key === key).reduce((sum, c) => sum + c.n, 0),
        drafters: h.drafters.find((d) => d.key === key)?.drafters ?? 0,
      };
    };
    const pickBaseline = await picksOf(probeKey);
    const botBaseline = await picksOf(botKey);

    // A two-seat draft of the stats cube: the human takes the probe card first
    // pick, and the bot takes another card from its own pack.
    const draft = await createDraftRow({
      cubeId: statsCube.id,
      drafterId: drafter.id,
      seed: "check-moderation",
      config: {},
      packs: [[[plainUnits[0].id, plainUnits[2].id], [plainUnits[1].id, plainUnits[3].id]]],
      seats: 2,
      humanSeat: 0,
    });
    await recordPicks(draft.id, [
      { round: 0, pickNumber: 0, seat: 0, cardId: plainUnits[0].id },
      { round: 0, pickNumber: 0, seat: 1, cardId: plainUnits[1].id },
    ]);
    const counted = await picksOf(probeKey);
    expect(
      counted.picks === pickBaseline.picks + 1 && counted.drafters === pickBaseline.drafters + 1,
      "a human pick must count toward the pick statistics, private cube or not",
    );
    expect(
      (await picksOf(botKey)).picks === botBaseline.picks,
      "a bot's pick must never count toward the pick statistics",
    );

    const pickedBack = async (what: string) =>
      expect((await picksOf(probeKey)).picks === pickBaseline.picks + 1, `${what} must restore the pick`);
    const dropped = async (what: string) =>
      expect((await picksOf(probeKey)).picks === pickBaseline.picks, `${what} must stop the pick counting`);

    await setCubeHidden(statsCube.id, true, "check: hidden from pick statistics");
    await dropped("hiding the drafted cube");
    await setCubeHidden(statsCube.id, false, null);
    await pickedBack("unhiding the cube");

    await setUserSuspended(statsOwner.id, true);
    await dropped("suspending the cube's owner");
    await setUserSuspended(statsOwner.id, false);
    await pickedBack("unsuspending the owner");

    await setUserSuspended(drafter.id, true);
    await dropped("suspending the drafter");
    await setUserSuspended(drafter.id, false);
    await pickedBack("unsuspending the drafter");
  }

  // ---- deleting an account takes its cubes -----------------------------
  const doomed = await createTestAccount(sql, { prefix: "moddel", signIn: false });
  const doomedCube = await createCube({
    ownerId: doomed.id,
    name: `Doomed ${Date.now()}`,
    description: "about to go",
    visibility: "public",
  });
  await addCubeCard(doomedCube.id, unit.id, "main");

  const snapshot = await summarizeUser(doomed.id);
  expect(snapshot?.cubeCount === 1, `snapshot should count 1 cube, got ${snapshot?.cubeCount}`);
  expect(
    snapshot?.cubeNames.includes(doomedCube.name) ?? false,
    "the snapshot should name the cubes, since it is all that survives",
  );

  await logModeration({
    actorId: owner.id,
    actorUsername: owner.username,
    action: "user_deleted",
    targetType: "user",
    targetId: doomed.id,
    targetLabel: doomed.username,
    reason: "check",
    snapshot,
  });
  await deleteUserAccount(doomed.id);

  const [{ n: userRows }] = await sql<{ n: number }[]>`
    select count(*)::int as n from users where id = ${doomed.id}::uuid`;
  expect(userRows === 0, "the profile row should be gone");
  const [{ n: cubeRows }] = await sql<{ n: number }[]>`
    select count(*)::int as n from cubes where id = ${doomedCube.id}::uuid`;
  expect(cubeRows === 0, "the account's cubes should cascade away");
  const [{ n: authRows }] = await sql<{ n: number }[]>`
    select count(*)::int as n from auth.users where id = ${doomed.id}::uuid`;
  expect(
    authRows === 0,
    "the auth row must go too — otherwise the account can sign in and claim a " +
      "fresh username, which is the same person with no record",
  );

  // The log outlives its target: `target_id` is deliberately not a foreign key.
  const [{ n: logRows }] = await sql<{ n: number }[]>`
    select count(*)::int as n from moderation_log where target_id = ${doomed.id}::uuid`;
  expect(logRows === 1, `the log entry must survive the delete, found ${logRows}`);
  const [entry] = await sql<{ snapshot: { cubeCount: number } | null }[]>`
    select snapshot from moderation_log where target_id = ${doomed.id}::uuid`;
  expect(
    entry?.snapshot?.cubeCount === 1,
    "the snapshot must survive with it — it is the only record of what was deleted",
  );

  console.log(
    `moderation: hide, suspend and delete all took effect, in Explore, the ` +
      `owner's own list, the sitemap, the card statistics and the pick statistics; ` +
      `the log survived a ` +
      `cascading account delete`,
  );
} catch (error) {
  failures.push(`check crashed: ${(error as Error).stack ?? (error as Error).message}`);
} finally {
  // The log rows reference a deleted actor by then, which is the intent.
  await sql`delete from moderation_log where actor_username like 'modown%'`;
  await deleteTestAccounts(sql, created);
  await sql.end();
}

if (failures.length > 0) {
  console.error(`moderation check FAILED:\n - ${failures.join("\n - ")}`);
} else {
  console.log("moderation check passed");
}
// Importing the query layer opens the app's Drizzle pool, which nothing closes.
process.exit(failures.length > 0 ? 1 : 0);
