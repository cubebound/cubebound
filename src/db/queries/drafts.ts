import { and, asc, count, desc, eq, inArray } from "drizzle-orm";

import { db } from "..";
import { cards, cubeCards, cubes, draftPicks, drafts, users, type Draft } from "../schema";
import type { DraftCard, DraftPools, PoolEntry } from "@/lib/draft/packs";

/**
 * The cube's cards, split into the pools a draft deals from.
 *
 * Main is the main section only — never sideboard, runes, legends or
 * battlefields. Sideboard is a holding area for cards the owner has taken out,
 * so drafting it would undo their decision; runes are resources rather than
 * draftable cards.
 */
export async function getDraftPools(cubeId: string): Promise<DraftPools> {
  const rows = await db
    .select({
      id: cards.id,
      name: cards.name,
      type: cards.type,
      domains: cards.domains,
      section: cubeCards.section,
      quantity: cubeCards.quantity,
    })
    .from(cubeCards)
    .innerJoin(cards, eq(cards.id, cubeCards.cardId))
    .where(eq(cubeCards.cubeId, cubeId))
    .orderBy(asc(cards.id));

  const pools: DraftPools = { main: [], legends: [], battlefields: [] };
  for (const row of rows) {
    const entry: PoolEntry = {
      card: { id: row.id, name: row.name, type: row.type, domains: row.domains },
      quantity: row.quantity,
    };
    if (row.section === "main") pools.main.push(entry);
    else if (row.section === "legends") pools.legends.push(entry);
    else if (row.section === "battlefields") pools.battlefields.push(entry);
  }
  return pools;
}

/** Card details for every id a draft dealt, so the UI can render them. */
export async function getDraftCards(ids: string[]): Promise<Map<string, DraftCard & {
  imageThumb: string | null;
  imageFull: string | null;
  energyCost: number | null;
  powerCost: Record<string, number> | null;
  /** Needed to rebuild a legend's full name on export — see `deckListName`. */
  champion: string | null;
}>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({
      id: cards.id,
      name: cards.name,
      type: cards.type,
      domains: cards.domains,
      imageThumb: cards.imageThumb,
      imageFull: cards.imageFull,
      energyCost: cards.energyCost,
      powerCost: cards.powerCost,
      champion: cards.champion,
    })
    .from(cards)
    .where(inArray(cards.id, [...new Set(ids)]));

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

export async function getDraftPicks(draftId: string) {
  return db
    .select()
    .from(draftPicks)
    .where(eq(draftPicks.draftId, draftId))
    .orderBy(asc(draftPicks.round), asc(draftPicks.pickNumber), asc(draftPicks.seat));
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
