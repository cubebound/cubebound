/**
 * Bot drafters, in two versions. Version 1 below is the original and is
 * frozen; version 2 follows it. See `botVersion` in config.ts for why both
 * must live on.
 *
 * Version 1 — deliberately dumb, from milestone A:
 *
 * A bot commits to the domains of its very first pick and thereafter takes a
 * random card that shares one of them, falling back to a random card when the
 * pack offers nothing in-domain. That is all: no curve, no signal reading, no
 * card quality. Version 2 below supersedes it for every new draft.
 *
 * Dumb is still useful. It drains the packs of a plausible *shape* — each seat
 * pulls consistently from two domains — so the human sees cards get taken in a
 * way that resembles a real table, without pretending to a skill the engine
 * does not have. Anything cleverer here would be guesswork we could not
 * measure, and it would be harder to tell a bot bug from a bot opinion.
 */

import { draftmancerRating } from "../draftmancer-export";
import { COLORLESS, DOMAINS } from "../riftbound";
import type { DraftCard } from "./packs";
import { createRng } from "./rng";

/** At most two domains, taken from the bot's first pick. */
export const MAX_BOT_DOMAINS = 2;

/**
 * The domains a bot locks onto, given its opening pick.
 *
 * A first pick with one domain commits the bot to one; there is nothing
 * principled to invent for the second, and guessing would make the bot's
 * behaviour depend on a coin flip nobody can see. A colourless first pick
 * commits it to nothing, so it keeps drafting at random until told otherwise.
 */
export function commitDomains(firstPick: DraftCard): string[] {
  return firstPick.domains.slice(0, MAX_BOT_DOMAINS);
}

export function isInDomain(card: DraftCard, committed: readonly string[]): boolean {
  if (committed.length === 0) return false;
  return card.domains.some((domain) => committed.includes(domain));
}

/**
 * Chooses a bot's pick from the pack in front of it.
 *
 * `committed` is null before the bot has picked anything. The rng must be
 * derived from the draft seed plus this seat and pick, so the choice replays
 * identically regardless of the order seats are evaluated in.
 */
export function chooseBotPick(
  pack: readonly DraftCard[],
  committed: readonly string[] | null,
  seed: string,
  round: number,
  pickNumber: number,
  seat: number,
): DraftCard | undefined {
  if (pack.length === 0) return undefined;
  const rng = createRng(seed, "bot", round, pickNumber, seat);

  if (committed && committed.length > 0) {
    const inDomain = pack.filter((card) => isInDomain(card, committed));
    if (inDomain.length > 0) return rng.pick(inDomain);
  }
  return rng.pick(pack);
}

/* ==========================================================================
 * Version 2: the bots every draft started after they shipped gets.
 *
 * Everything above this line is version 1 and is **frozen**. It is what every
 * draft without a `botVersion` in its config replays with (see `botVersion` in
 * config.ts), so changing a character of it changes drafts people already sat
 * in. `check:draft` pins it with a golden hash.
 *
 * Version 2 is still a heuristic and deliberately a little noisy. The loudest
 * complaint about Cube Cobra's bots is that they are *too* consistent, so each
 * seat gets a persona for the draft and every score carries jitter. What it
 * adds over version 1:
 *
 *  - **Card quality**, from rarity through `draftmancerRating`, the same tier
 *    the Draftmancer export rates by, so the two can never disagree.
 *  - **Domains held loosely, then committed**: a bot drafts on quality for its
 *    first few main cards, then leans into its best two domains, or its
 *    legend's once it has one.
 *  - **A curve**: cost buckets it is short of score higher.
 *  - **One legend, not five**: a legend is taken eagerly until the bot has one,
 *    then almost never, so a main slot is not burned on a second.
 *  - **Signatures need their champion**: a signature card whose champion the
 *    bot has no legend or unit for is near-worthless to it.
 *
 * Every number below is a guess, named so it can be tuned in one place, and
 * `check:draft` measures v2 against v1 on the same packs.
 * ======================================================================== */

/** Legends and battlefields have no rarity tier worth reading; fixed bases. */
const LEGEND_BASE = 2.5;
const BATTLEFIELD_BASE = 1.5;
/** A second legend is a burned main slot. */
const LEGEND_ALREADY_OWNED = 0.05;
/** Legend fit to committed domains, by how many of its domains match: 0, 1, 2. */
const LEGEND_FIT = [0.3, 0.7, 1.4] as const;
/** Battlefields past this many are worth little. */
const BATTLEFIELD_CAP = 3;
const BATTLEFIELD_PAST_CAP = 0.1;

/** Domain fit for a main card once committed. */
const FIT_ALL = 1;
const FIT_PARTIAL = 0.3;
const FIT_NONE = 0.1;
const FIT_COLORLESS = 0.9;
/** With one committed domain, a card off it. */
const FIT_SINGLE_OFF = 0.5;

/** Main cards held before the curve starts to matter. */
const CURVE_FROM = 6;
/** Target share of main cards per cost bucket: 2 or less, 3, 4, 5, 6 or more. */
const CURVE_TARGET = [0.3, 0.22, 0.2, 0.14, 0.14] as const;
const CURVE_MIN = 0.7;
const CURVE_MAX = 1.3;

/**
 * Signature multipliers: the champion's legend owned, only a champion unit,
 * neither. docs/riftbound.md says a signature is playable without its
 * champion; the roadmap item says it is near-worthless without one. This
 * follows the roadmap, and setting all three to 1 turns the rule off.
 */
const SIGNATURE_WITH_LEGEND = 1.2;
const SIGNATURE_WITH_UNIT = 0.5;
const SIGNATURE_ORPHAN = 0.15;

/** Per-card noise, plus or minus 30%. */
const JITTER = 0.3;

export interface BotPersona {
  /** How much rarity matters to this seat: the rating is raised to this power. */
  rarityExp: number;
  /** Main cards held before the seat commits to domains. */
  commitAt: number;
  /** How hard a curve gap pulls. */
  curveSlope: number;
}

/**
 * A seat's temperament for one draft, from its own RNG stream so it does not
 * depend on the order anything else is evaluated in.
 */
export function botPersona(seed: string, seat: number): BotPersona {
  const rng = createRng(seed, "bot-v2-persona", seat);
  return {
    rarityExp: 0.7 + rng.next() * 0.6,
    commitAt: 3 + rng.int(3),
    curveSlope: 0.1 + rng.next() * 0.1,
  };
}

const isLegend = (card: DraftCard) => card.type === "Legend";
const isBattlefield = (card: DraftCard) => card.type === "Battlefield";
/** Our sources report a domainless card as `Colorless` or with no domain. */
const realDomains = (card: DraftCard) => card.domains.filter((d) => d !== COLORLESS);

function curveBucket(cost: number): number {
  if (cost <= 2) return 0;
  if (cost >= 6) return 4;
  return cost - 2;
}

export interface PoolSummary {
  mainCount: number;
  legends: number;
  battlefields: number;
  /** The domains a committed seat is drafting; empty while it is still open. */
  target: string[];
  /** Main cards with a cost, per `curveBucket`. */
  curve: number[];
  /** Champions this seat has a legend for, lower-cased. */
  legendChampions: Set<string>;
  /** Champions this seat has a champion unit for, lower-cased. */
  unitChampions: Set<string>;
}

/**
 * What a seat has drafted so far, reduced to what scoring reads. Computed once
 * per pick so each card scores in constant time.
 */
export function summarisePool(pool: readonly DraftCard[], persona: BotPersona): PoolSummary {
  const summary: PoolSummary = {
    mainCount: 0,
    legends: 0,
    battlefields: 0,
    target: [],
    curve: [0, 0, 0, 0, 0],
    legendChampions: new Set(),
    unitChampions: new Set(),
  };
  const domainCounts = new Map<string, number>();
  let legendDomains: string[] | null = null;

  for (const card of pool) {
    if (isLegend(card)) {
      summary.legends += 1;
      legendDomains ??= realDomains(card);
      if (card.champion) summary.legendChampions.add(card.champion.toLowerCase());
      continue;
    }
    if (isBattlefield(card)) {
      summary.battlefields += 1;
      continue;
    }
    summary.mainCount += 1;
    if (card.energyCost !== null) summary.curve[curveBucket(card.energyCost)] += 1;
    if (card.type === "Unit" && card.supertype === "Champion" && card.champion) {
      summary.unitChampions.add(card.champion.toLowerCase());
    }
    for (const domain of realDomains(card)) {
      domainCounts.set(domain, (domainCounts.get(domain) ?? 0) + 1);
    }
  }

  if (legendDomains && legendDomains.length > 0) {
    // A legend decides the deck's domains outright.
    summary.target = legendDomains.slice(0, MAX_BOT_DOMAINS);
  } else if (summary.mainCount >= persona.commitAt) {
    // Top two by count, ties in the canonical domain order, never Map order.
    summary.target = DOMAINS.filter((domain) => (domainCounts.get(domain) ?? 0) > 0)
      .sort((a, b) => (domainCounts.get(b) ?? 0) - (domainCounts.get(a) ?? 0))
      .slice(0, MAX_BOT_DOMAINS);
  }
  return summary;
}

function domainFit(card: DraftCard, target: readonly string[]): number {
  if (target.length === 0) return 1;
  const domains = realDomains(card);
  if (domains.length === 0) return FIT_COLORLESS;
  const overlap = domains.filter((domain) => target.includes(domain)).length;
  if (target.length === 1) return overlap > 0 ? FIT_ALL : FIT_SINGLE_OFF;
  if (overlap === domains.length) return FIT_ALL;
  return overlap > 0 ? FIT_PARTIAL : FIT_NONE;
}

/** How much a card is worth to this seat, before noise. */
export function scoreCard(card: DraftCard, pool: PoolSummary, persona: BotPersona): number {
  if (isLegend(card)) {
    if (pool.legends > 0) return LEGEND_BASE * LEGEND_ALREADY_OWNED;
    if (pool.target.length === 0) return LEGEND_BASE;
    const overlap = realDomains(card).filter((d) => pool.target.includes(d)).length;
    return LEGEND_BASE * LEGEND_FIT[Math.min(overlap, 2)];
  }
  if (isBattlefield(card)) {
    return pool.battlefields >= BATTLEFIELD_CAP
      ? BATTLEFIELD_BASE * BATTLEFIELD_PAST_CAP
      : BATTLEFIELD_BASE;
  }

  let score = draftmancerRating(card) ** persona.rarityExp * domainFit(card, pool.target);

  if (card.energyCost !== null && pool.mainCount >= CURVE_FROM) {
    const bucket = curveBucket(card.energyCost);
    const deficit = CURVE_TARGET[bucket] * (pool.mainCount + 1) - pool.curve[bucket];
    score *= Math.min(CURVE_MAX, Math.max(CURVE_MIN, 1 + persona.curveSlope * deficit));
  }

  if (card.supertype === "Signature") {
    // The champion is a tag, not the `champion` column, which is null on
    // every signature card the sync has seen.
    const tags = card.tags.map((tag) => tag.toLowerCase());
    if (tags.some((tag) => pool.legendChampions.has(tag))) score *= SIGNATURE_WITH_LEGEND;
    else if (tags.some((tag) => pool.unitChampions.has(tag))) score *= SIGNATURE_WITH_UNIT;
    else score *= SIGNATURE_ORPHAN;
  }

  return score;
}

/**
 * Version 2's pick: the best-scoring card after noise.
 *
 * One RNG stream per seat and pick, labelled apart from version 1's, and one
 * draw per card in pack order, which is deterministic because the engine
 * removes picks in place. So a replay makes exactly the same choice. A tie
 * goes to the earlier card.
 */
export function chooseBotPickV2(
  pack: readonly DraftCard[],
  pool: readonly DraftCard[],
  seed: string,
  round: number,
  pickNumber: number,
  seat: number,
): DraftCard | undefined {
  if (pack.length === 0) return undefined;
  const persona = botPersona(seed, seat);
  const summary = summarisePool(pool, persona);
  const rng = createRng(seed, "bot-v2", round, pickNumber, seat);

  let best: DraftCard | undefined;
  let bestScore = -Infinity;
  for (const card of pack) {
    const jitter = 1 - JITTER + rng.next() * 2 * JITTER;
    const score = scoreCard(card, summary, persona) * jitter;
    if (score > bestScore) {
      best = card;
      bestScore = score;
    }
  }
  return best;
}
