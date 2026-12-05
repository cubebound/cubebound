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

import { DOMAINS } from "../riftbound";
import type { BotCard } from "./bot-inputs";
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
 * **What matters most is settling on domains early and sticking to them.** A
 * deck may use up to three domains (docs/riftbound.md), and a real drafter
 * builds two main domains with a light splash of a third. So after its first
 * few main cards a version-2 bot fixes a main pair and a splash, scores cards
 * in the pair highest, a splash card well below that, and anything outside
 * the three as almost worthless. Because the pair is recomputed from what it
 * holds, and it holds mostly the pair, it does not wander.
 *
 * **It reads only `BotCard`, frozen when the draft starts** (bot-inputs.ts),
 * never a live `DraftCard`: a draft replays on every view, so a sync changing
 * a card must not be able to change a pick already made.
 *
 * Beyond that:
 *  - **Card quality**, the `quality` frozen into each `BotCard` on
 *    Draftmancer's 1 to 4 scale.
 *  - **A curve**: cost buckets it is short of score higher.
 *  - **One legend, not five**: a legend is taken eagerly until the bot has one,
 *    then almost never, so a main slot is not burned on a second. A legend's
 *    domains count extra toward the main pair.
 *  - **Deliberately a little noisy.** The loudest complaint about Cube Cobra's
 *    bots is that they are *too* consistent, so each seat gets a persona for
 *    the draft and every score carries jitter.
 *
 * Signature cards get no special treatment: any deck can play any signature
 * card (docs/riftbound.md).
 *
 * Every number below is a guess, named so it can be tuned in one place, and
 * `check:draft` measures version 2 against version 1 on the same packs.
 * ======================================================================== */

/** Legends and battlefields score on fixed bases; their quality is unused. */
const LEGEND_BASE = 2.5;
const BATTLEFIELD_BASE = 1.5;
/** A second legend is a burned main slot. */
const LEGEND_ALREADY_OWNED = 0.02;
/** Legend fit to the main pair, by how many of its domains are in it: 0, 1, 2. */
const LEGEND_FIT = [0.3, 0.7, 1.4] as const;
/** An owned legend's domains count as this many main cards each. */
const LEGEND_DOMAIN_WEIGHT = 3;
/**
 * The first main cards a seat takes count this much more toward its pair.
 * Those are its choices; later in each pack a bot is often handed whatever is
 * left, and weighting the early picks keeps those leftovers from dragging it
 * off the domains it settled on. Order is available because a pool is kept
 * in pick order.
 */
const EARLY_PICKS = 10;
const EARLY_WEIGHT = 2;
/** Battlefields past this many are worth little. */
const BATTLEFIELD_CAP = 3;
const BATTLEFIELD_PAST_CAP = 0.1;

/**
 * Domain fit for a main card once the seat has committed.
 *
 * In the main pair: full value. Touching the splash, and nothing outside the
 * three: worth taking over a weak pair card, not over a good one. Anything
 * outside the three is a card the deck cannot play.
 */
const FIT_MAIN = 1;
const FIT_SPLASH = 0.45;
const FIT_OUTSIDE = 0.06;
const FIT_COLORLESS = 0.9;
/**
 * Before a splash exists, a card that would start one. Lower than a splash
 * card proper, so the third domain is chosen by what turns up rather than
 * chased.
 */
const FIT_NEW_SPLASH = 0.3;
/**
 * A splash card's fit, scaled by the power it needs in the splash domain: 0,
 * 1, 2, 3 or more pips. A deck splashing a domain runs few of its runes, so
 * one pip is castable and three rarely are. Never above 1: a card with no
 * power cost is the easiest splash there is, not a better card.
 */
const SPLASH_BY_PIPS = [1, 1, 0.6, 0.3] as const;
/**
 * The splash stays light: past this share of the main cards, splash cards
 * are worth half as much again.
 */
const SPLASH_SHARE = 0.2;
const SPLASH_FULL = 0.5;

/** Main cards held before the curve starts to matter. */
const CURVE_FROM = 6;
/** Target share of main cards per cost bucket: 2 or less, 3, 4, 5, 6 or more. */
const CURVE_TARGET = [0.3, 0.22, 0.2, 0.14, 0.14] as const;
const CURVE_MIN = 0.7;
const CURVE_MAX = 1.3;

/** Per-card noise, plus or minus 30%. */
const JITTER = 0.3;

export interface BotPersona {
  /** How much quality matters to this seat: quality is raised to this power. */
  qualityExp: number;
  /** Main cards held before the seat commits to domains: early, on purpose. */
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
    qualityExp: 0.7 + rng.next() * 0.6,
    commitAt: 2 + rng.int(3),
    curveSlope: 0.1 + rng.next() * 0.1,
  };
}

const isLegend = (card: BotCard) => card.kind === "legend";
const isBattlefield = (card: BotCard) => card.kind === "battlefield";
/** Colorless is already dropped from a `BotCard`'s domains. */
const realDomains = (card: BotCard) => card.domains;

function curveBucket(cost: number): number {
  if (cost <= 2) return 0;
  if (cost >= 6) return 4;
  return cost - 2;
}

export interface PoolSummary {
  mainCount: number;
  legends: number;
  battlefields: number;
  /** The two domains the seat is built on; empty until it commits. */
  main: string[];
  /** The third domain, lightly; null until one turns up after committing. */
  splash: string | null;
  /** Main cards touching the splash. */
  splashCards: number;
  /** Main cards with a cost, per `curveBucket`. */
  curve: number[];
}

/**
 * What a seat has drafted so far, reduced to what scoring reads. Computed once
 * per pick so each card scores in constant time.
 */
export function summarisePool(pool: readonly BotCard[], persona: BotPersona): PoolSummary {
  const summary: PoolSummary = {
    mainCount: 0,
    legends: 0,
    battlefields: 0,
    main: [],
    splash: null,
    splashCards: 0,
    curve: [0, 0, 0, 0, 0],
  };
  const weight = new Map<string, number>();
  const add = (domain: string, by: number) => weight.set(domain, (weight.get(domain) ?? 0) + by);

  for (const card of pool) {
    if (isLegend(card)) {
      // Only the first legend counts: a second is a card the bot did not want.
      if (summary.legends === 0) for (const d of realDomains(card)) add(d, LEGEND_DOMAIN_WEIGHT);
      summary.legends += 1;
      continue;
    }
    if (isBattlefield(card)) {
      summary.battlefields += 1;
      continue;
    }
    summary.mainCount += 1;
    if (card.energyCost !== null) summary.curve[curveBucket(card.energyCost)] += 1;
    const w = summary.mainCount <= EARLY_PICKS ? EARLY_WEIGHT : 1;
    for (const domain of realDomains(card)) add(domain, w);
  }

  if (summary.mainCount < persona.commitAt && summary.legends === 0) return summary;

  // Ranked by weight, ties in the canonical domain order, never Map order.
  const ranked = DOMAINS.filter((d) => (weight.get(d) ?? 0) > 0).sort(
    (a, b) => (weight.get(b) ?? 0) - (weight.get(a) ?? 0),
  );
  summary.main = ranked.slice(0, 2);
  summary.splash = ranked[2] ?? null;
  if (summary.splash) {
    const splash = summary.splash;
    summary.splashCards = pool.filter(
      (card) => !isLegend(card) && !isBattlefield(card) && realDomains(card).includes(splash),
    ).length;
  }
  return summary;
}

/**
 * The pips a card needs in one of its domains. A single-domain card's pips are
 * all its own; a multi-domain card's total is split evenly, rounded up, since
 * our sources do not say how it divides. A guess, like every number here.
 */
function pipsPerDomain(card: BotCard): number {
  if (card.pips === 0) return 0;
  if (card.domains.length <= 1) return card.pips;
  return Math.max(1, Math.ceil(card.pips / card.domains.length));
}

const splashPipFactor = (card: BotCard) =>
  SPLASH_BY_PIPS[Math.min(pipsPerDomain(card), SPLASH_BY_PIPS.length - 1)];

function domainFit(card: BotCard, pool: PoolSummary): number {
  if (pool.main.length === 0) return 1;
  const domains = realDomains(card);
  if (domains.length === 0) return FIT_COLORLESS;
  if (domains.every((d) => pool.main.includes(d))) return FIT_MAIN;

  const outside = domains.filter((d) => !pool.main.includes(d));
  if (pool.splash === null) {
    // One new domain could become the splash; two could not both.
    return new Set(outside).size === 1 ? FIT_NEW_SPLASH * splashPipFactor(card) : FIT_OUTSIDE;
  }
  if (!outside.every((d) => d === pool.splash)) return FIT_OUTSIDE;
  const heavy = pool.splashCards >= SPLASH_SHARE * Math.max(pool.mainCount, 1);
  return (heavy ? FIT_SPLASH * SPLASH_FULL : FIT_SPLASH) * splashPipFactor(card);
}

/** How much a card is worth to this seat, before noise. */
export function scoreCard(card: BotCard, pool: PoolSummary, persona: BotPersona): number {
  if (isLegend(card)) {
    if (pool.legends > 0) return LEGEND_BASE * LEGEND_ALREADY_OWNED;
    if (pool.main.length === 0) return LEGEND_BASE;
    const overlap = realDomains(card).filter((d) => pool.main.includes(d)).length;
    return LEGEND_BASE * LEGEND_FIT[Math.min(overlap, 2)];
  }
  if (isBattlefield(card)) {
    return pool.battlefields >= BATTLEFIELD_CAP
      ? BATTLEFIELD_BASE * BATTLEFIELD_PAST_CAP
      : BATTLEFIELD_BASE;
  }

  let score = card.quality ** persona.qualityExp * domainFit(card, pool);

  if (card.energyCost !== null && pool.mainCount >= CURVE_FROM) {
    const bucket = curveBucket(card.energyCost);
    const deficit = CURVE_TARGET[bucket] * (pool.mainCount + 1) - pool.curve[bucket];
    score *= Math.min(CURVE_MAX, Math.max(CURVE_MIN, 1 + persona.curveSlope * deficit));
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
  pack: readonly BotCard[],
  pool: readonly BotCard[],
  seed: string,
  round: number,
  pickNumber: number,
  seat: number,
): BotCard | undefined {
  if (pack.length === 0) return undefined;
  const persona = botPersona(seed, seat);
  const summary = summarisePool(pool, persona);
  const rng = createRng(seed, "bot-v2", round, pickNumber, seat);

  let best: BotCard | undefined;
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
