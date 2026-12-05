import { and, asc, desc, eq, inArray, lte, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import { db } from "..";
import {
  cards,
  cubeCards,
  cubeChanges,
  cubes,
  users,
  type Cube,
  type CubeChange,
  type NewCubeChange,
} from "../schema";
import {
  browseColumns,
  getBrowseCardsByIds,
  getCardPool,
  realCard,
  retiredPrinting,
  type BrowseCard,
} from "./cards";
import type { DraftmancerSourceCard } from "@/lib/draftmancer-export";
import type { CubeSection } from "@/lib/riftbound";
import { slugify, uniqueSlug } from "@/lib/slug";

export type CubeVisibility = Cube["visibility"];

export interface CubeWithOwner extends Cube {
  ownerUsername: string;
  /** Suspension lives on the account, so the read rule needs it alongside the
   *  cube's own `hiddenAt`. See `canViewCube`. */
  ownerSuspendedAt: Date | null;
}

export type CubeCardRow = BrowseCard & {
  section: CubeSection;
  quantity: number;
};

/**
 * A cube plus the one field of its owner the access rule needs.
 *
 * The join is not optional: `canViewCube` cannot decide without knowing
 * whether the owner is suspended, and a query that returned the cube alone
 * would simply not compile against `ViewableCube` — which is the point.
 */
export async function getCubeById(
  id: string,
): Promise<(Cube & { ownerSuspendedAt: Date | null }) | null> {
  const [row] = await db
    .select({ cube: cubes, ownerSuspendedAt: users.suspendedAt })
    .from(cubes)
    .innerJoin(users, eq(users.id, cubes.ownerId))
    .where(eq(cubes.id, id))
    .limit(1);
  return row ? { ...row.cube, ownerSuspendedAt: row.ownerSuspendedAt } : null;
}

export async function getCubeByOwnerAndSlug(
  username: string,
  slug: string,
): Promise<CubeWithOwner | null> {
  const [row] = await db
    .select({
      cube: cubes,
      ownerUsername: users.username,
      ownerSuspendedAt: users.suspendedAt,
    })
    .from(cubes)
    .innerJoin(users, eq(users.id, cubes.ownerId))
    .where(and(eq(users.username, username.toLowerCase()), eq(cubes.slug, slug.toLowerCase())))
    .limit(1);
  return row
    ? {
        ...row.cube,
        ownerUsername: row.ownerUsername,
        ownerSuspendedAt: row.ownerSuspendedAt,
      }
    : null;
}

/**
 * How many cubes one account may hold.
 *
 * Not a product decision so much as an abuse ceiling: field lengths are capped
 * but nothing bounded the row count, so one account could have made cubes until
 * the bill did the complaining. 25 is well past what anyone maintains by hand —
 * delete or clone-and-replace before you get near it.
 */
export const MAX_CUBES_PER_USER = 25;

export async function countCubesForOwner(ownerId: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(cubes)
    .where(eq(cubes.ownerId, ownerId));
  return row?.n ?? 0;
}

// Listing a user's own cubes is `searchCubes({ ownerId, includeNonPublic })` in
// `queries/discovery.ts` — one query behind every cube list on the site, so
// "how many cards is that" cannot mean two different things. The listing this
// file used to own counted the maybeboard, which the rest of the app does not.

export interface CubeChoice {
  id: string;
  name: string;
  slug: string;
}

/**
 * The owner's cubes as a picker needs them: name and address, most recently
 * edited first, capped at `MAX_CUBES_PER_USER`.
 *
 * Deliberately not `searchCubes`, which the comment above sends every *listing*
 * through: a picker shows no card count and no cover, and those are what that
 * query costs. `limit: 1` is "the cube you are probably working on".
 */
export async function listCubeChoices(ownerId: string, limit = MAX_CUBES_PER_USER): Promise<CubeChoice[]> {
  return db
    .select({ id: cubes.id, name: cubes.name, slug: cubes.slug })
    .from(cubes)
    .where(eq(cubes.ownerId, ownerId))
    .orderBy(sql`${cubes.updatedAt} desc nulls last`, asc(cubes.name))
    .limit(limit);
}

/**
 * Creates a cube, optionally with its first cards.
 *
 * **Cube and cards land in one transaction.** A starting point that created
 * the cube and then failed on the cards would leave exactly what the new-cube
 * screen exists to stop producing: another empty cube. Callers pass entries
 * already collapsed to one per (card, section), as `addCubeCards` requires.
 */
export async function createCube(
  input: {
    ownerId: string;
    name: string;
    description: string | null;
    visibility: CubeVisibility;
  },
  entries: { cardId: string; section: CubeSection; quantity: number }[] = [],
): Promise<Cube> {
  const existing = await db
    .select({ slug: cubes.slug })
    .from(cubes)
    .where(eq(cubes.ownerId, input.ownerId));

  const slug = uniqueSlug(slugify(input.name), new Set(existing.map((r) => r.slug)));

  return db.transaction(async (tx) => {
    const [cube] = await tx
      .insert(cubes)
      .values({ ...input, slug })
      .returning();
    if (entries.length > 0) {
      await tx
        .insert(cubeCards)
        .values(entries.map((entry) => ({ cubeId: cube.id, ...entry })));
    }
    return cube;
  });
}

export async function updateCube(
  cubeId: string,
  patch: { name: string; description: string | null; visibility: CubeVisibility },
): Promise<Cube> {
  const [cube] = await db
    .update(cubes)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(cubes.id, cubeId))
    .returning();
  return cube;
}

/**
 * The card art that represents a cube — **one definition**, as a correlated
 * subquery so a list of cubes can select it per row without N round trips.
 *
 * Falls back rather than returning nothing: a cube with no cover still needs a
 * picture, and the owner shouldn't have to set one for a link or a search
 * result to look right. The fallback is a random card from the legends, main
 * and battlefields, seeded by the cube's id so it holds still between requests
 * (the thumbnail and the link preview must agree, and previews are CDN-cached).
 * It used to prefer the first legend by collector number, which made nearly
 * every uncovered cube the same Kai'Sa. The maybeboard is excluded — it isn't
 * part of the cube.
 *
 * Used by the share previews and by every cube list. Kept as one fragment
 * because two copies would drift, and then a cube's thumbnail and its link
 * preview would show different cards.
 *
 * **The outer references are written out as `"cubes"."…"` on purpose.** Passing
 * `${cubes.id}` looks tidier but Drizzle renders a column *unqualified* when the
 * outer query has no join — and inside these subqueries `cards` is in scope with
 * its own `id`, so Postgres silently binds to that instead. `cards.id` is text
 * and `cubes.id` is uuid, so it failed as `operator does not exist: uuid = text`
 * — but only from `getCubeCoverImage`, which selects from `cubes` alone.
 * `searchCubes` joins `users`, which made Drizzle qualify it there, so every
 * cube list worked and only the share previews 500'd. Explicit beats tidy here.
 */
export const cubeCoverImageSql = sql<string | null>`coalesce(
  (select cover.image_full from ${cards} cover where cover.id = "cubes"."cover_card_id"),
  (select art.image_full
     from ${cubeCards} pick
     join ${cards} art on art.id = pick.card_id
    where pick.cube_id = "cubes"."id"
      and pick.section in ('legends', 'main', 'battlefields')
    order by md5("cubes"."id"::text || pick.card_id)
    limit 1)
)`;

export async function getCubeCoverImage(cubeId: string): Promise<string | null> {
  const [row] = await db
    .select({ url: cubeCoverImageSql })
    .from(cubes)
    .where(eq(cubes.id, cubeId))
    .limit(1);
  return row?.url ?? null;
}

/** Sets or clears a cube's cover. The card is validated by the caller. */
export async function setCubeCover(cubeId: string, cardId: string | null): Promise<void> {
  await db
    .update(cubes)
    .set({ coverCardId: cardId, updatedAt: new Date() })
    .where(eq(cubes.id, cubeId));
}

/** Whether a card sits in a cube at all — the rule for what may be its cover. */
export async function cubeHasCard(cubeId: string, cardId: string): Promise<boolean> {
  const [row] = await db
    .select({ one: sql`1` })
    .from(cubeCards)
    .where(and(eq(cubeCards.cubeId, cubeId), eq(cubeCards.cardId, cardId)))
    .limit(1);
  return Boolean(row);
}

export async function updateCubePrimer(cubeId: string, primer: string | null): Promise<void> {
  await db
    .update(cubes)
    .set({ primer, updatedAt: new Date() })
    .where(eq(cubes.id, cubeId));
}

export async function deleteCube(cubeId: string): Promise<void> {
  await db.delete(cubes).where(eq(cubes.id, cubeId));
}

/** Bumps updated_at so the cube list orders by real activity. */
async function touchCube(cubeId: string): Promise<void> {
  await db.update(cubes).set({ updatedAt: new Date() }).where(eq(cubes.id, cubeId));
}

/**
 * Every card in a cube, with its section and quantity, in set order.
 *
 * Only `cube_cards` is queried; the card details come from the shared card
 * pool (`getCardPool`). Joining `cards` here was half of the project's
 * Supabase egress, for data that changes only when a sync runs. A card the
 * cached pool does not know yet was synced in after it filled, and is read
 * directly rather than dropped; those few go last, in their own set order.
 *
 * Each row is a fresh object, because the pool is shared between requests
 * and nothing may mutate it.
 */
export async function getCubeCards(cubeId: string): Promise<CubeCardRow[]> {
  const [held, pool] = await Promise.all([
    db
      .select({ cardId: cubeCards.cardId, section: cubeCards.section, quantity: cubeCards.quantity })
      .from(cubeCards)
      .where(eq(cubeCards.cubeId, cubeId)),
    getCardPool(),
  ]);

  const missing = [...new Set(held.map((row) => row.cardId).filter((id) => !pool.byId.has(id)))];
  const late = new Map(
    (await getBrowseCardsByIds(missing)).map((card, index) => [card.id, { card, index }]),
  );
  const position = (id: string) =>
    pool.order.get(id) ?? pool.order.size + (late.get(id)?.index ?? 0);

  return held
    .flatMap((row): CubeCardRow[] => {
      const card = pool.byId.get(row.cardId) ?? late.get(row.cardId)?.card;
      // cube_cards.card_id is a foreign key, so a card is always found; this
      // only keeps the type honest.
      return card ? [{ ...card, section: row.section, quantity: row.quantity }] : [];
    })
    .sort((a, b) => position(a.id) - position(b.id));
}

/** Total copies, not distinct rows — a cube running four of a card holds four. */
export async function countCubeCards(cubeId: string): Promise<number> {
  // Named for what it is, not `value` — see the note in `searchCards`.
  const [{ total }] = await db
    .select({ total: sql<number>`coalesce(sum(${cubeCards.quantity}), 0)::int` })
    .from(cubeCards)
    .where(eq(cubeCards.cubeId, cubeId));
  return total;
}

/**
 * Every card in a cube, with the columns the Draftmancer export needs.
 *
 * Its own query rather than `getCubeCards`, for two columns that page never
 * wants. `champion` rebuilds a legend's full name — the sync stores only the
 * title — which is the same reason `getDraftCards` selects it. And the base
 * printing's rarity is joined because Showcase and Promo are printing
 * treatments rather than power tiers, so the bot rating has to look through
 * them; see `draftmancerRating`.
 *
 * A left join on purpose: `base_id` always points at a real row today, so a
 * missing one would mean a data fault, and degrading the rating beats dropping
 * the card out of the cube someone is trying to export.
 */
export async function getCubeCardsForExport(
  cubeId: string,
): Promise<DraftmancerSourceCard[]> {
  const base = alias(cards, "base");
  return db
    .select({
      id: cards.id,
      name: cards.name,
      champion: cards.champion,
      type: cards.type,
      supertype: cards.supertype,
      rarity: cards.rarity,
      baseRarity: base.rarity,
      domains: cards.domains,
      energyCost: cards.energyCost,
      powerCost: cards.powerCost,
      might: cards.might,
      rulesText: cards.rulesText,
      setCode: cards.setCode,
      collectorNo: cards.collectorNo,
      imageFull: cards.imageFull,
      section: cubeCards.section,
      quantity: cubeCards.quantity,
    })
    .from(cubeCards)
    .innerJoin(cards, eq(cards.id, cubeCards.cardId))
    .leftJoin(base, eq(base.id, cards.baseId))
    .where(eq(cubeCards.cubeId, cubeId));
}

/**
 * Appends to a cube's change log. Never throws into the caller's path: a
 * failure to record history must not undo or block the edit itself.
 */
export async function recordCubeChange(entry: NewCubeChange): Promise<void> {
  try {
    await db.insert(cubeChanges).values(entry);
  } catch (error) {
    console.error("failed to record cube change", entry.kind, error);
  }
}

/**
 * The same, for a batch. One insert rather than one per change.
 *
 * The edit panel saves a whole session at once and logs a row per card change,
 * so a run of edits would otherwise be a run of round trips purely to write
 * history — the fan-out rule in docs/page-speed.md applies to the log as much as
 * to the edit. Keeps `recordCubeChange`'s contract exactly: a failure here is
 * reported and swallowed, never raised into a caller whose write already
 * committed.
 */
export async function recordCubeChanges(entries: NewCubeChange[]): Promise<void> {
  if (entries.length === 0) return;
  try {
    await db.insert(cubeChanges).values(entries);
  } catch (error) {
    console.error("failed to record cube changes", entries.length, error);
  }
}

export async function listCubeChanges(
  cubeId: string,
  limit = 200,
): Promise<CubeChange[]> {
  return db
    .select()
    .from(cubeChanges)
    .where(eq(cubeChanges.cubeId, cubeId))
    .orderBy(desc(cubeChanges.createdAt), desc(cubeChanges.id))
    .limit(limit);
}

export interface CubeHolding {
  /** Copies of any printing of this card, across every section. */
  total: number;
  /** Copies keyed by the exact printing. */
  byPrinting: Record<string, number>;
  /** The printing the cube actually holds — most copies, canonical to break ties. */
  held: BrowseCard;
}

/**
 * What the cube holds for each of the given base cards.
 *
 * The browse grid shows one tile per card, so it needs to know that a cube
 * holding only the alt art still holds that card — and which printing to show.
 */
export async function getCubeHoldingsForBases(
  cubeId: string,
  baseIds: string[],
): Promise<Record<string, CubeHolding>> {
  if (baseIds.length === 0) return {};

  const rows = await db
    .select({ ...browseColumns, printingCount: sql<number>`1::int`, quantity: cubeCards.quantity })
    .from(cubeCards)
    .innerJoin(cards, eq(cards.id, cubeCards.cardId))
    .where(and(eq(cubeCards.cubeId, cubeId), inArray(cards.baseId, baseIds)));

  const holdings: Record<string, CubeHolding> = {};
  for (const row of rows) {
    const { quantity, ...card } = row;
    const holding = (holdings[card.baseId] ??= { total: 0, byPrinting: {}, held: card });
    holding.total += quantity;
    holding.byPrinting[card.id] = (holding.byPrinting[card.id] ?? 0) + quantity;

    // Prefer the printing with the most copies; canonical breaks a tie.
    const bestSoFar = holding.byPrinting[holding.held.id] ?? 0;
    const thisOne = holding.byPrinting[card.id];
    const isCanonical = card.id === card.baseId;
    if (thisOne > bestSoFar || (thisOne === bestSoFar && isCanonical)) {
      holding.held = card;
    }
  }
  return holdings;
}

/** A card's offered printings, base first: what the printing picker lists. */
export async function getPrintings(baseId: string): Promise<BrowseCard[]> {
  return db
    .select({ ...browseColumns, printingCount: sql<number>`count(*) over ()::int` })
    .from(cards)
    .where(and(eq(cards.baseId, baseId), sql`not ${retiredPrinting}`))
    .orderBy(sql`(${cards.id} = ${cards.baseId}) desc`, asc(cards.id));
}

/**
 * Adds a printing to a cube. Cubes commonly run multiples of a card, so adding
 * one that is already there increments its quantity rather than doing nothing.
 */
export async function addCubeCard(
  cubeId: string,
  cardId: string,
  section: CubeSection,
  quantity = 1,
): Promise<void> {
  await addCubeCards(cubeId, [{ cardId, section, quantity }]);
}

/**
 * Adds many printings in **one** round trip and **one** `updated_at` bump.
 *
 * Calling `addCubeCard` in a loop is the obvious way to write an import and it
 * is wrong twice over. Supabase is remote, so a 426-line buylist paid 426
 * inserts plus 426 updates in sequence at ~60ms each — and every one of those
 * updates hit the *same* `cubes` row, leaving 852 dead tuples for autovacuum
 * behind a cube that changed once. Production bore this out: `update cubes set
 * updated_at` was 5,001 calls against 144 cube creations and 42 edits, by far
 * the most-executed statement on the table.
 *
 * Callers must pass rows already collapsed to one per (card, section) — see
 * `mergeImportRows`. Postgres refuses to let a single `ON CONFLICT DO UPDATE`
 * touch one row twice, so a duplicate is an error rather than a silent merge.
 */
export async function addCubeCards(
  cubeId: string,
  entries: { cardId: string; section: CubeSection; quantity: number }[],
): Promise<void> {
  if (entries.length === 0) return;

  await db
    .insert(cubeCards)
    .values(entries.map((entry) => ({ cubeId, ...entry })))
    .onConflictDoUpdate({
      target: [cubeCards.cubeId, cubeCards.cardId, cubeCards.section],
      // `excluded` is the row this statement tried to insert, which is how one
      // statement adds a different quantity per conflicting row.
      set: { quantity: sql`${cubeCards.quantity} + excluded.quantity` },
    });
  await touchCube(cubeId);
}

/** Hard cap so a stuck key can't write an absurd number into the column. */
export const MAX_CARD_QUANTITY = 99;

/**
 * Moves a card's quantity by `delta`, deleting the row when it reaches zero.
 * Returns the resulting quantity (0 when the row was removed).
 */
export async function adjustCubeCardQuantity(
  cubeId: string,
  cardId: string,
  section: CubeSection,
  delta: number,
): Promise<number> {
  const where = and(
    eq(cubeCards.cubeId, cubeId),
    eq(cubeCards.cardId, cardId),
    eq(cubeCards.section, section),
  );

  const result = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select({ quantity: cubeCards.quantity })
      .from(cubeCards)
      .where(where)
      .limit(1);
    if (!existing) return 0;

    const next = Math.min(MAX_CARD_QUANTITY, existing.quantity + delta);
    if (next <= 0) {
      await tx.delete(cubeCards).where(where);
      return 0;
    }
    await tx.update(cubeCards).set({ quantity: next }).where(where);
    return next;
  });

  await touchCube(cubeId);
  return result;
}

/** Removes every copy of a printing from a section; returns how many went. */
export async function removeCubeCard(
  cubeId: string,
  cardId: string,
  section: CubeSection,
): Promise<number> {
  const removed = await db
    .delete(cubeCards)
    .where(
      and(
        eq(cubeCards.cubeId, cubeId),
        eq(cubeCards.cardId, cardId),
        eq(cubeCards.section, section),
      ),
    )
    .returning({ quantity: cubeCards.quantity });
  await touchCube(cubeId);
  return removed.reduce((sum, row) => sum + row.quantity, 0);
}

/**
 * Takes a given number of copies off each of several slots, in one statement.
 *
 * `adjustCubeCardQuantity` is the single-slot version, and it is a transaction
 * of three statements plus a `touchCube` *each* — fine for one click, a fan-out
 * when a saved batch removes a dozen cards. This decrements every named slot in
 * one `UPDATE ... FROM (VALUES ...)`, then deletes whatever that took to zero.
 *
 * Returns what was **actually** removed per slot, which is not always what was
 * asked: a slot may hold fewer copies than the batch was built against if
 * something else edited the cube first. Every existing action logs only what
 * really happened, and the change log has to keep doing that, so the caller
 * reads its quantities from here rather than from its own request.
 */
export async function removeCubeCardCopies(
  cubeId: string,
  entries: { cardId: string; section: CubeSection; quantity: number }[],
): Promise<{ cardId: string; section: CubeSection; removed: number }[]> {
  if (entries.length === 0) return [];

  const wanted = sql.join(
    entries.map(
      (entry) =>
        sql`(${entry.cardId}::text, ${entry.section}::cube_section, ${entry.quantity}::int)`,
    ),
    sql`, `,
  );

  const removed = await db.transaction(async (tx) => {
    // `held` snapshots what each slot holds *before* the update, which is the
    // whole reason for the CTE: RETURNING hands back post-update values, so the
    // original quantity is not recoverable from the UPDATE alone, and a slot
    // holding one copy against a staged removal of three would otherwise report
    // three. Every other action logs what really happened; so does this.
    const rows = await tx.execute<{
      card_id: string;
      section: CubeSection;
      removed: number;
    }>(sql`
      with wanted(card_id, section, quantity) as (values ${wanted}),
      held as (
        select target.card_id,
               target.section,
               target.quantity as held,
               wanted.quantity as asked
          from ${cubeCards} as target
          join wanted
            on wanted.card_id = target.card_id
           and wanted.section = target.section
         where target.cube_id = ${cubeId}
      ),
      updated as (
        update ${cubeCards} as target
           set quantity = target.quantity - least(target.quantity, held.asked)
          from held
         where target.cube_id = ${cubeId}
           and target.card_id = held.card_id
           and target.section = held.section
        returning target.card_id
      )
      select card_id, section, least(held, asked) as removed from held
    `);
    // Separate statement, not another CTE: every CTE reads the same snapshot,
    // so a delete inside that one would still see the pre-update quantities.
    await tx
      .delete(cubeCards)
      .where(and(eq(cubeCards.cubeId, cubeId), lte(cubeCards.quantity, 0)));
    return [...rows];
  });

  await touchCube(cubeId);
  return removed.map((row) => ({
    cardId: row.card_id,
    section: row.section,
    removed: Number(row.removed),
  }));
}

/**
 * Moves a single copy from one (printing, section) slot to another.
 *
 * Both "put this copy in the sideboard" and "make this copy the alt art" are
 * the same operation: take one copy off the source slot and add it to the
 * target. Copies are listed individually in the UI, so these always act on one
 * copy — never on every copy of a card.
 */
async function moveOneCopy(
  cubeId: string,
  from: { cardId: string; section: CubeSection },
  to: { cardId: string; section: CubeSection },
): Promise<boolean> {
  if (from.cardId === to.cardId && from.section === to.section) return false;

  const moved = await db.transaction(async (tx) => {
    const source = and(
      eq(cubeCards.cubeId, cubeId),
      eq(cubeCards.cardId, from.cardId),
      eq(cubeCards.section, from.section),
    );
    const [existing] = await tx
      .select({ quantity: cubeCards.quantity })
      .from(cubeCards)
      .where(source)
      .limit(1);
    if (!existing) return false;

    if (existing.quantity <= 1) {
      await tx.delete(cubeCards).where(source);
    } else {
      await tx.update(cubeCards).set({ quantity: existing.quantity - 1 }).where(source);
    }

    // Merge into whatever is already in the target slot rather than losing
    // the copy being moved.
    await tx
      .insert(cubeCards)
      .values({ cubeId, cardId: to.cardId, section: to.section, quantity: 1 })
      .onConflictDoUpdate({
        target: [cubeCards.cubeId, cubeCards.cardId, cubeCards.section],
        set: { quantity: sql`least(${MAX_CARD_QUANTITY}, ${cubeCards.quantity} + 1)` },
      });
    return true;
  });

  if (moved) await touchCube(cubeId);
  return moved;
}

/** Moves one copy to a different section, keeping its printing. */
export async function moveCopyToSection(
  cubeId: string,
  cardId: string,
  from: CubeSection,
  to: CubeSection,
): Promise<boolean> {
  return moveOneCopy(cubeId, { cardId, section: from }, { cardId, section: to });
}

/** Switches one copy to a different printing, keeping its section. */
export async function switchCopyPrinting(
  cubeId: string,
  fromCardId: string,
  toCardId: string,
  section: CubeSection,
): Promise<boolean> {
  return moveOneCopy(cubeId, { cardId: fromCardId, section }, { cardId: toCardId, section });
}

/**
 * Copies a cube's card list into a new private cube owned by `ownerId`.
 *
 * Sections, chosen printings and quantities all carry over, except tokens:
 * they are not cards (see `tokenCard`), and a cube that picked one up before
 * the add paths refused them should not hand it on to every copy. The description
 * and primer deliberately do not: they are the original author's writing, and
 * the clone is a starting point for the new owner's own list.
 */
export async function cloneCube(
  sourceCubeId: string,
  ownerId: string,
  name: string,
): Promise<Cube> {
  const existing = await db
    .select({ slug: cubes.slug })
    .from(cubes)
    .where(eq(cubes.ownerId, ownerId));
  const slug = uniqueSlug(slugify(name), new Set(existing.map((r) => r.slug)));

  return db.transaction(async (tx) => {
    const source = await tx
      .select({
        cardId: cubeCards.cardId,
        section: cubeCards.section,
        quantity: cubeCards.quantity,
      })
      .from(cubeCards)
      .innerJoin(cards, eq(cards.id, cubeCards.cardId))
      .where(and(eq(cubeCards.cubeId, sourceCubeId), realCard));

    const [clone] = await tx
      .insert(cubes)
      .values({ ownerId, name, description: null, visibility: "private", slug })
      .returning();

    if (source.length > 0) {
      await tx
        .insert(cubeCards)
        .values(source.map((row) => ({ ...row, cubeId: clone.id })));
    }

    return clone;
  });
}
