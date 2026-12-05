/**
 * How good a card is, judged by when real people take it.
 *
 * Rarity is the only quality signal a card carries, and in a cube it is a weak
 * one: every card has already been chosen by the owner. What the site does
 * know is the order humans pick in. A card taken early, again and again, is
 * one people want. This turns those picks into a rating on Draftmancer's 1 to
 * 4 scale, which a new draft freezes into its bots' inputs (bot-inputs.ts), so
 * no later pick, deletion or moderation action changes a draft already played.
 *
 * The read (`readPickStats` in src/db/queries/discovery.ts) aggregates per
 * card in SQL, to keep it small; `statsFromPicks` below is the same aggregate
 * in TypeScript, and `check:pool` asserts the two agree on real rows. Every
 * other decision is made here, where `check:draft` can test it without a
 * database.
 *
 * The rules, each a choice:
 *  - **Human seats only.** Bot picks are the bots' opinion, and feeding them
 *    back would make the bots rate cards by what bots took.
 *  - **The last pick of a pack is ignored**, as is any pack of one card: it is
 *    handed over, not chosen, and counting it would mark every leftover weak
 *    for reasons the drafter had no say in.
 *  - **Every other pick counts the same.** Position already *is* the score, so
 *    weighting early picks more would hide the evidence that makes a weak card
 *    look weak: being passed and taken late.
 *  - **Pack size is normalised away**, so the same relative position scores
 *    the same in a 6-card pack and a 24-card one.
 *  - **Shrunk toward rarity by sample size.** A card with a handful of picks
 *    rates close to its rarity, one with hundreds by its picks; with none it is
 *    exactly its rarity.
 *  - **Nothing until three different people have drafted it.** One person's
 *    habits must not become everyone's bots, the floor `CARD_PAGE_MIN_OWNERS`
 *    sets for card pages.
 *  - **Printings are one card**, keyed by `collapseIdentityKey`, the same
 *    grouping as the card browser and the popularity statistics, whose SQL
 *    twin (`collapseKeyOf`) `check:printings` holds to it on every row.
 */

import { collapseIdentityKey } from "../card-ids";

/** How many picks weigh as much as the rarity prior. */
export const PICK_PRIOR_WEIGHT = 30;

/** Distinct drafters a card needs before its picks count at all. */
export const PICK_MIN_DRAFTERS = 3;

/**
 * One card's voluntary human picks, as the database aggregates them
 * (`readPickStats` in src/db/queries/discovery.ts): how many, the sum of their
 * `pickScore`s, and how many different people made them. One row per card
 * rather than per card and position, because the read is egress: the shared
 * cache holds this, and every refresh sends it. JSON-safe for the same reason.
 */
export interface CardPicks {
  key: string;
  picks: number;
  scoreSum: number;
  drafters: number;
}

export interface PickStats {
  cards: CardPicks[];
}

/** One stored human pick, for `statsFromPicks`. */
export interface StoredPick {
  key: string;
  packSize: number;
  /** 0-based, as `draft_picks.pick_number` stores it. */
  pickNumber: number;
  drafterId: string;
}

export interface PickSummary {
  /** Voluntary picks counted. */
  picks: number;
  /** Mean position score: 1 for a first pick, toward 0 for a late one. */
  mean: number;
  drafters: number;
}

/**
 * A pick's position as a score from 1 (first) toward 0, or null if it was not
 * a choice. `pickNumber / (packSize - 1)` puts the forced last pick at 0, so
 * every voluntary pick scores above it. `readPickStats` computes the same
 * expression in SQL; `check:pool` holds the two to each other on real rows.
 */
export function pickScore(pickNumber: number, packSize: number): number | null {
  if (!Number.isInteger(packSize) || packSize <= 1) return null;
  if (!Number.isInteger(pickNumber) || pickNumber < 0 || pickNumber >= packSize - 1) return null;
  return 1 - pickNumber / (packSize - 1);
}

/**
 * The aggregate `readPickStats` computes, written in TypeScript over raw
 * picks: forced picks dropped, scores summed, and distinct drafters counted
 * over the voluntary picks only. The reference the SQL is checked against,
 * and how the checks build stats by hand.
 */
export function statsFromPicks(picks: readonly StoredPick[]): PickStats {
  const byKey = new Map<string, { picks: number; scoreSum: number; drafters: Set<string> }>();
  for (const { key, packSize, pickNumber, drafterId } of picks) {
    const score = pickScore(pickNumber, packSize);
    if (score === null) continue;
    const t = byKey.get(key) ?? { picks: 0, scoreSum: 0, drafters: new Set<string>() };
    t.picks += 1;
    t.scoreSum += score;
    t.drafters.add(drafterId);
    byKey.set(key, t);
  }
  return {
    cards: [...byKey].map(([key, t]) => ({
      key,
      picks: t.picks,
      scoreSum: t.scoreSum,
      drafters: t.drafters.size,
    })),
  };
}

/** One summary per card, independent of row order. */
export function summarisePicks(stats: PickStats): Map<string, PickSummary> {
  const summary = new Map<string, PickSummary>();
  for (const { key, picks, scoreSum, drafters } of stats.cards) {
    if (!(picks > 0)) continue;
    summary.set(key, { picks, mean: scoreSum / picks, drafters });
  }
  return summary;
}

/**
 * One card's rating: its picks on the 1 to 4 scale, shrunk toward `prior` by
 * how many there are. Exactly `prior` with no picks or too few drafters.
 */
export function blendQuality(summary: PickSummary | undefined, prior: number): number {
  if (!summary || summary.picks === 0 || summary.drafters < PICK_MIN_DRAFTERS) return prior;
  const observed = 1 + 3 * summary.mean;
  return (summary.picks * observed + PICK_PRIOR_WEIGHT * prior) / (summary.picks + PICK_PRIOR_WEIGHT);
}

/**
 * Pick data where there is enough of it, `prior` (the rarity rating)
 * everywhere else. Generic over the card shape, because two callers rate
 * cards with it: a new draft, which freezes the result into its bots' inputs,
 * and the Draftmancer export, which writes it into the file's `rating`.
 */
export function pickQuality<C extends { name: string; type: string }>(
  stats: PickStats,
  prior: (card: C) => number,
): (card: C) => number {
  const summary = summarisePicks(stats);
  return (card) => blendQuality(summary.get(collapseIdentityKey(card)), prior(card));
}
