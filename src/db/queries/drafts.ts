import { and, asc, count, desc, eq, inArray, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import { db } from "..";
import { cards, cubeCards, cubes, draftPicks, drafts, users, type Draft } from "../schema";
import type { DraftCard, DraftPools, PoolEntry } from "@/lib/draft/packs";
import { getCardPool, type CardPool } from "./cards";

/**
 * The cube's cards, split into the pools a draft deals from.
 *
 * Main is the main section only — never sideboard, runes, legends or
 * battlefields. Sideboard is a holding area for cards the owner has taken out,
 * so drafting it would undo their decision; runes are resources rather than
 * draftable cards.
 */
export async function getDraftPools(cubeId: string): Promise<DraftPools> {
  // **The order is part of the deal.** `generatePacks` shuffles this list with
  // a seeded RNG, so reordering it deals different packs from the same seed.
  const rows = await db
    .select({
      ...draftCardColumns,
      section: cubeCards.section,
      quantity: cubeCards.quantity,
    })
    .from(cubeCards)
    .innerJoin(cards, eq(cards.id, cubeCards.cardId))
    .leftJoin(baseCard, eq(baseCard.id, cards.baseId))
    .where(eq(cubeCards.cubeId, cubeId))
    .orderBy(asc(cards.id));

  const pools: DraftPools = { main: [], legends: [], battlefields: [] };
  for (const { section, quantity, ...card } of rows) {
    const entry: PoolEntry = { card, quantity };
    if (section === "main") pools.main.push(entry);
    else if (section === "legends") pools.legends.push(entry);
    else if (section === "battlefields") pools.battlefields.push(entry);
  }
  return pools;
}

/**
 * The base printing, for its rarity: Showcase and Promo are treatments rather
 * than power tiers, so the bots rate a reprint as the card it reprints — the
 * same look-through the Draftmancer export makes. A left join, so a missing
 * base degrades the rating rather than dropping the card.
 */
const baseCard = alias(cards, "base");

/**
 * Copies per drafted section, for the settings panel's arithmetic: three rows
 * where `getDraftPools` would send every card in the cube only to be added up.
 * The same rows `getDraftPools` reads (an inner join, so a card missing from
 * `cards` counts in neither).
 */
export async function countDraftPools(
  cubeId: string,
): Promise<{ main: number; legends: number; battlefields: number }> {
  const rows = await db
    .select({ poolSection: cubeCards.section, copies: sql<number>`sum(${cubeCards.quantity})::int` })
    .from(cubeCards)
    .innerJoin(cards, eq(cards.id, cubeCards.cardId))
    .where(and(eq(cubeCards.cubeId, cubeId), inArray(cubeCards.section, ["main", "legends", "battlefields"])))
    .groupBy(cubeCards.section);
  const of = (section: string) => rows.find((r) => r.poolSection === section)?.copies ?? 0;
  return { main: of("main"), legends: of("legends"), battlefields: of("battlefields") };
}

/** Every `DraftCard` field, selected once for both draft queries. */
const draftCardColumns = {
  id: cards.id,
  name: cards.name,
  type: cards.type,
  domains: cards.domains,
  energyCost: cards.energyCost,
  /** Rebuilds a legend's full name on export — see `deckListName`. */
  champion: cards.champion,
  rarity: cards.rarity,
  baseRarity: baseCard.rarity,
  powerCost: cards.powerCost,
};

/** A dealt card as the draft screen, the pick replay and the pack image read it. */
export type DetailedDraftCard = DraftCard & {
  imageThumb: string | null;
  imageFull: string | null;
};

/**
 * Card details for every id a draft dealt, so the UI can render them and
 * version-1 bots can replay against them.
 *
 * **Read from the shared card pool (`getCardPool`), not joined per request.**
 * Every pick paid this twice, in the action and in the page it refreshes, and
 * a draft deals about 370 ids at ~475 bytes each: about 350 KB of Supabase
 * egress per pick, which is what a day of drafting on 27 December 2026 spent
 * (docs/monitoring.md). The pool already holds every card row, whatever its
 * status. An id the cached pool lacks, or whose base printing it lacks, was
 * synced in after the pool filled and is read directly, so it is never
 * dropped; an id the database lacks too stays absent, which is what
 * `restoreDraftState` reports as unresumable.
 */
export async function getDraftCards(ids: string[]): Promise<Map<string, DetailedDraftCard>> {
  if (ids.length === 0) return new Map();
  const unique = [...new Set(ids)];
  const pool = await getCardPool();
  const late = await readDraftCardsByIds(lateDraftCardIds(unique, pool));
  return draftCardsFromPool(unique, pool, late);
}

/**
 * The ids the pool cannot answer on its own: absent from it, or present
 * without their base printing, whose rarity `baseRarity` needs.
 */
export function lateDraftCardIds(ids: readonly string[], pool: CardPool): string[] {
  return ids.filter((id) => {
    const card = pool.byId.get(id);
    return !card || !pool.byId.has(card.baseId);
  });
}

/**
 * Merges the pool and the directly read late cards into draft cards. **Each is
 * a fresh, narrow object**: the pool is shared between requests and must never
 * be mutated, and a pool row carries rules text and the rest of
 * `browseColumns`, which a draft never shows. Pure, so `check:pool` can run it
 * against a cut-down pool.
 */
export function draftCardsFromPool(
  ids: readonly string[],
  pool: CardPool,
  late: ReadonlyMap<string, DetailedDraftCard>,
): Map<string, DetailedDraftCard> {
  const out = new Map<string, DetailedDraftCard>();
  for (const id of ids) {
    const fetched = late.get(id);
    if (fetched) {
      out.set(id, fetched);
      continue;
    }
    const card = pool.byId.get(id);
    const base = card && pool.byId.get(card.baseId);
    if (!card || !base) continue;
    out.set(id, {
      id: card.id,
      name: card.name,
      type: card.type,
      domains: card.domains,
      energyCost: card.energyCost,
      champion: card.champion,
      rarity: card.rarity,
      baseRarity: base.rarity,
      powerCost: card.powerCost,
      imageThumb: card.imageThumb,
      imageFull: card.imageFull,
    });
  }
  return out;
}

/**
 * Draft cards straight from the database, for the ids the pool cannot answer.
 * Also what `check:pool` compares the pool's answer against.
 */
export async function readDraftCardsByIds(
  ids: readonly string[],
): Promise<Map<string, DetailedDraftCard>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({
      ...draftCardColumns,
      imageThumb: cards.imageThumb,
      imageFull: cards.imageFull,
    })
    .from(cards)
    .leftJoin(baseCard, eq(baseCard.id, cards.baseId))
    .where(inArray(cards.id, [...ids]));
  return new Map(rows.map((row) => [row.id, row]));
}

export async function createDraftRow(input: {
  cubeId: string;
  drafterId: string;
  seed: string;
  config: Record<string, unknown>;
  packs: string[][][];
  seats: number;
  humanSeat: number;
}): Promise<Draft> {
  const [row] = await db.insert(drafts).values(input).returning();
  return row;
}

export async function getDraft(id: string): Promise<Draft | null> {
  const [row] = await db.select().from(drafts).where(eq(drafts.id, id)).limit(1);
  return row ?? null;
}

/**
 * The drafter's most recent draft of a cube, finished or not.
 *
 * Not filtered to active: the same page shows the end screen after the last
 * pick, and filtering here would make a completed draft vanish the moment it
 * finished.
 */
export async function getLatestDraft(
  cubeId: string,
  drafterId: string,
): Promise<Draft | null> {
  const [row] = await db
    .select()
    .from(drafts)
    .where(and(eq(drafts.cubeId, cubeId), eq(drafts.drafterId, drafterId)))
    .orderBy(desc(drafts.createdAt))
    .limit(1);
  return row ?? null;
}

export interface DraftSummary {
  id: string;
  cubeId: string;
  cubeName: string;
  cubeSlug: string;
  ownerUsername: string;
  status: "active" | "complete";
  createdAt: Date;
  updatedAt: Date;
  /** Cards the drafter has taken so far. */
  picked: number;
}

/**
 * Every draft the user has sat in, newest first.
 *
 * Joined to the cube so the list reads as "which cube, when" rather than a
 * column of ids, and counts only the drafter's own picks — the bot rows would
 * multiply the number by the number of seats.
 */
export const DRAFTS_PAGE_SIZE = 20;

export interface DraftPage {
  drafts: DraftSummary[];
  total: number;
}

export async function countDraftsForUser(userId: string): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(drafts)
    .where(eq(drafts.drafterId, userId));
  return row?.n ?? 0;
}

export async function listDraftsForUser(
  userId: string,
  options: { limit?: number; offset?: number; cubeId?: string } = {},
): Promise<DraftSummary[]> {
  const rows = await db
    .select({
      id: drafts.id,
      cubeId: drafts.cubeId,
      cubeName: cubes.name,
      cubeSlug: cubes.slug,
      ownerUsername: users.username,
      status: drafts.status,
      createdAt: drafts.createdAt,
      updatedAt: drafts.updatedAt,
      humanSeat: drafts.humanSeat,
    })
    .from(drafts)
    .innerJoin(cubes, eq(cubes.id, drafts.cubeId))
    .innerJoin(users, eq(users.id, cubes.ownerId))
    .where(
      options.cubeId
        ? and(eq(drafts.drafterId, userId), eq(drafts.cubeId, options.cubeId))
        : eq(drafts.drafterId, userId),
    )
    .orderBy(desc(drafts.createdAt))
    .limit(options.limit ?? 500)
    .offset(options.offset ?? 0);

  if (rows.length === 0) return [];

  // Counted in the database, human seat only. This used to fetch every pick
  // row of every listed draft, bots included, to count them here: about eight
  // rows per counted pick, sent on every load of the draft screen.
  const counts = await db
    .select({ draftId: draftPicks.draftId, n: count() })
    .from(draftPicks)
    .innerJoin(
      drafts,
      and(eq(drafts.id, draftPicks.draftId), eq(draftPicks.seat, drafts.humanSeat)),
    )
    .where(inArray(draftPicks.draftId, rows.map((row) => row.id)))
    .groupBy(draftPicks.draftId);

  const picked = new Map(counts.map((row) => [row.draftId, Number(row.n)]));

  return rows.map((row) => ({
    id: row.id,
    cubeId: row.cubeId,
    cubeName: row.cubeName,
    cubeSlug: row.cubeSlug,
    ownerUsername: row.ownerUsername,
    status: row.status,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    picked: picked.get(row.id) ?? 0,
  }));
}

/**
 * The human seat's picks, in order, and only what the replay and the pool
 * read. Every pick reads this twice (the action, then the page it
 * revalidates), and the bots' rows are seven in eight of a draft's picks while
 * nothing on the draft screen uses them: they are stored for comparing bot
 * versions, not for replay. Reading them here was most of a draft's egress.
 */
export async function getHumanPicks(draftId: string, humanSeat: number) {
  return db
    .select({
      round: draftPicks.round,
      pickNumber: draftPicks.pickNumber,
      cardId: draftPicks.cardId,
      board: draftPicks.board,
    })
    .from(draftPicks)
    .where(and(eq(draftPicks.draftId, draftId), eq(draftPicks.seat, humanSeat)))
    .orderBy(asc(draftPicks.round), asc(draftPicks.pickNumber));
}

export async function recordPicks(
  draftId: string,
  picks: { round: number; pickNumber: number; seat: number; cardId: string }[],
): Promise<void> {
  if (picks.length === 0) return;
  await db
    .insert(draftPicks)
    .values(picks.map((pick) => ({ draftId, ...pick })))
    // Re-submitting the same pick (a double click, a replayed request) must not
    // fork the draft; the first write wins and the rest are no-ops.
    .onConflictDoNothing();
}

/**
 * Moves one drafted card between the main board and the sideboard.
 *
 * Keyed by (round, pickNumber) rather than card id: a pool can hold two copies
 * of a card, and they must be movable independently.
 */
export async function setPickBoard(
  draftId: string,
  seat: number,
  round: number,
  pickNumber: number,
  board: "main" | "side",
): Promise<void> {
  await db
    .update(draftPicks)
    .set({ board })
    .where(
      and(
        eq(draftPicks.draftId, draftId),
        eq(draftPicks.seat, seat),
        eq(draftPicks.round, round),
        eq(draftPicks.pickNumber, pickNumber),
      ),
    );
}

/**
 * Removes a draft and everything it recorded.
 *
 * `draft_picks` cascades on the foreign key, so the picks go with it. Scoped
 * by drafter as well as id: the id alone is a guessable handle, and the caller
 * is checked in the action too — this is the second lock, not the only one.
 */
export async function deleteDraft(draftId: string, drafterId: string): Promise<void> {
  await db
    .delete(drafts)
    .where(and(eq(drafts.id, draftId), eq(drafts.drafterId, drafterId)));
}

export async function markDraftComplete(draftId: string): Promise<void> {
  await db
    .update(drafts)
    .set({ status: "complete", updatedAt: new Date() })
    .where(eq(drafts.id, draftId));
}
