/**
 * What a version-2 bot knows about each card, frozen when the draft starts.
 *
 * A draft is a log, replayed on every pick and on every view of a finished
 * draft, and the bots' picks are recomputed rather than stored as input. If
 * the bots read card fields live, a sync correcting a card's domain, type or
 * cost would change a bot pick after the fact, the human's stored pick could
 * then be missing from its pack, and the draft would be lost. So version 2
 * reads **only** this snapshot, which `startDraftAction` writes into
 * `drafts.config` beside `botVersion`. The engine takes the decoded map and
 * the bots take `BotCard`, never `DraftCard`, so "version 2 never reads a live
 * column" is a type, not a convention.
 *
 * **The stored format freezes on its first production deploy**, like the bot
 * that reads it: a change after that is a new `v` that old rows still decode.
 *
 * Compact on purpose. The draft row is read on every pick and page load, so
 * the snapshot is columnar arrays aligned to `dealtIds(packs)` rather than an
 * object per card, and stores no ids of its own: `packs` already holds them.
 */

import { draftmancerRating } from "../draftmancer-export";
import { DOMAINS, totalPips } from "../riftbound";
import type { DraftCard, PackGrid } from "./packs";

export { BOT_INPUTS_KEY } from "./config";

/** The stored format's version, which old rows keep forever. */
export const BOT_INPUTS_FORMAT = 1;

export type BotCardKind = "legend" | "battlefield" | "main";

/** A card as a version-2 bot sees it. */
export interface BotCard {
  id: string;
  kind: BotCardKind;
  /** Real domains in canonical order; Colorless and unknown values dropped. */
  domains: readonly string[];
  energyCost: number | null;
  /** Total power pips. Which domain they belong to is derived from `domains`,
   *  since our sources give one total (see `DraftCard.powerCost`). */
  pips: number;
  /** How good the card is, on Draftmancer's 1 to 4 rating scale. */
  quality: number;
}

/** How a draft rates a card when it starts. Point it at better data and the
 *  draft keeps whatever it was given. */
export type QualityOf = (card: DraftCard) => number;

/** The rarity tier the Draftmancer export rates by: the prior every quality
 *  signal falls back to. */
export const rarityQuality: QualityOf = (card) => draftmancerRating(card);

export interface StoredBotInputs {
  v: typeof BOT_INPUTS_FORMAT;
  /** One character per card: L legend, B battlefield, M anything else. */
  kind: string;
  /** Domains as a bitmask over `DOMAINS`. */
  dom: number[];
  cost: (number | null)[];
  /** Total power pips. */
  pw: number[];
  /** Quality in hundredths, so it stores as a short integer. */
  q: number[];
}

const KIND_CODE: Record<BotCardKind, string> = { legend: "L", battlefield: "B", main: "M" };
const CODE_KIND: Record<string, BotCardKind> = { L: "legend", B: "battlefield", M: "main" };

function kindOf(card: Pick<DraftCard, "type">): BotCardKind {
  if (card.type === "Legend") return "legend";
  if (card.type === "Battlefield") return "battlefield";
  return "main";
}

function domainMask(domains: readonly string[]): number {
  let mask = 0;
  DOMAINS.forEach((domain, bit) => {
    if (domains.includes(domain)) mask |= 1 << bit;
  });
  return mask;
}

function maskDomains(mask: number): string[] {
  return DOMAINS.filter((_, bit) => (mask & (1 << bit)) !== 0);
}

/** Draftmancer's rating scale, which every quality is held to. */
export const QUALITY_MIN = 1;
export const QUALITY_MAX = 4;

/** A card's bot view, from its live row. Also how a check builds one directly.
 *  Quality is clamped and rounded exactly as storing it would, so a bot built
 *  here and one decoded from a snapshot cannot differ. */
export function botCardOf(card: DraftCard, quality: number): BotCard {
  const clamped = Math.min(QUALITY_MAX, Math.max(QUALITY_MIN, quality));
  return {
    id: card.id,
    kind: kindOf(card),
    domains: maskDomains(domainMask(card.domains)),
    energyCost: card.energyCost,
    pips: totalPips(card.powerCost),
    quality: Math.round(clamped * 100) / 100,
  };
}

/** Every distinct id a draft dealt, in first-appearance order: the snapshot's
 *  row order, derived from `packs` so it never has to be stored. */
export function dealtIds(packs: readonly (readonly (readonly string[])[])[]): string[] {
  return [...new Set(packs.flat(2))];
}

/** The snapshot for a freshly dealt draft. */
export function buildBotInputs(packs: PackGrid, qualityOf: QualityOf): StoredBotInputs {
  const byId = new Map(packs.flat(2).map((card) => [card.id, card]));
  const ids = dealtIds(packs.map((round) => round.map((pack) => pack.map((c) => c.id))));
  const stored: StoredBotInputs = { v: BOT_INPUTS_FORMAT, kind: "", dom: [], cost: [], pw: [], q: [] };
  for (const id of ids) {
    const card = byId.get(id)!;
    const bot = botCardOf(card, qualityOf(card));
    stored.kind += KIND_CODE[bot.kind];
    stored.dom.push(domainMask(bot.domains));
    stored.cost.push(bot.energyCost);
    stored.pw.push(bot.pips);
    stored.q.push(Math.round(bot.quality * 100));
  }
  return stored;
}

const isWhole = (n: unknown, min: number, max: number): n is number =>
  typeof n === "number" && Number.isInteger(n) && n >= min && n <= max;

/**
 * Decodes a stored snapshot against the draft's own `packs`. Null for anything
 * that is not exactly a snapshot of those packs: a draft whose bot inputs
 * cannot be trusted must not be replayed with made-up ones.
 */
export function readBotInputs(
  stored: unknown,
  packs: readonly (readonly (readonly string[])[])[],
): Map<string, BotCard> | null {
  if (typeof stored !== "object" || stored === null) return null;
  const s = stored as Partial<StoredBotInputs>;
  if (s.v !== BOT_INPUTS_FORMAT) return null;
  const ids = dealtIds(packs);
  const n = ids.length;
  if (
    typeof s.kind !== "string" ||
    s.kind.length !== n ||
    !Array.isArray(s.dom) ||
    s.dom.length !== n ||
    !Array.isArray(s.cost) ||
    s.cost.length !== n ||
    !Array.isArray(s.pw) ||
    s.pw.length !== n ||
    !Array.isArray(s.q) ||
    s.q.length !== n
  ) {
    return null;
  }

  const cards = new Map<string, BotCard>();
  for (let i = 0; i < n; i++) {
    const kind = CODE_KIND[s.kind[i]];
    const dom = s.dom[i];
    const cost = s.cost[i];
    const pw = s.pw[i];
    const q = s.q[i];
    if (!kind || !isWhole(dom, 0, (1 << DOMAINS.length) - 1)) return null;
    if (cost !== null && !(typeof cost === "number" && Number.isFinite(cost))) return null;
    if (!isWhole(pw, 0, 99)) return null;
    if (!isWhole(q, QUALITY_MIN * 100, QUALITY_MAX * 100)) return null;
    cards.set(ids[i], {
      id: ids[i],
      kind,
      domains: maskDomains(dom),
      energyCost: cost,
      pips: pw,
      quality: q / 100,
    });
  }
  return cards;
}
