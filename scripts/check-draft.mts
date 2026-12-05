/**
 * Drives a full seeded 8-seat draft through the real engine.
 *
 * Pure: it builds its own pool rather than reading a cube, so it needs no
 * database and runs in CI. That also makes the fixture say what it is testing —
 * quantities above one, a colourless card, and enough legends and battlefields
 * to fill every guaranteed slot — instead of depending on whatever a live cube
 * happens to contain today.
 *
 *   npm run check:draft
 */
import { createHash } from "node:crypto";

import {
  BOT_INPUTS_FORMAT,
  BOT_INPUTS_KEY,
  botCardOf,
  buildBotInputs,
  dealtIds,
  rarityQuality,
  readBotInputs,
  type BotCard,
  type QualityOf,
} from "../src/lib/draft/bot-inputs";
import {
  botPersona,
  chooseBotPick,
  chooseBotPickV2,
  isInDomain,
  scoreCard,
  type PoolSummary,
} from "../src/lib/draft/bots";
import {
  botVersionOf,
  CURRENT_BOT_VERSION,
  DEFAULT_DRAFT_CONFIG,
  finalPoolSize,
  mainSlotsPerPack,
  canUseEitherSlot,
  passDirectionForRound,
  readDraftConfig,
  storedDraftConfig,
  totalMainCardsNeeded,
  validateDraftConfig,
  type DraftConfig,
} from "../src/lib/draft/config";
import { applyPick, createDraft, replay } from "../src/lib/draft/engine";
import { draftmancerRating } from "../src/lib/draftmancer-export";
import { collapseIdentityKey } from "../src/lib/card-ids";
import {
  blendQuality,
  PICK_MIN_DRAFTERS,
  pickQuality,
  pickScore,
  statsFromPicks,
  summarisePicks,
  type PickStats,
} from "../src/lib/draft/pick-quality";
import {
  buildMainPool,
  generatePacks,
  type DraftCard,
  type DraftPools,
  type PackGrid,
  type PoolEntry,
} from "../src/lib/draft/packs";
import { createRng } from "../src/lib/draft/rng";

const failures: string[] = [];
const expect = (ok: boolean, message: string) => {
  if (!ok) failures.push(message);
};

const DOMAINS = ["Fury", "Calm", "Mind", "Body", "Chaos", "Order"];
const config: DraftConfig = DEFAULT_DRAFT_CONFIG;

const RARITY_CYCLE = ["Common", "Common", "Uncommon", "Rare", "Epic"];

/** A fixture card. The bot-only fields default to a plain common with no
 *  cost; dealing and version 1 read none of them, so the golden run below is
 *  unaffected by what they hold. */
function fixtureCard(
  base: Pick<DraftCard, "id" | "name" | "type" | "domains">,
  extra: Partial<DraftCard> = {},
): DraftCard {
  return {
    energyCost: null,
    champion: null,
    rarity: "Common",
    baseRarity: null,
    powerCost: null,
    ...base,
    ...extra,
  };
}

/**
 * A pool comfortably larger than the draft needs, with deliberate quantities
 * above one so "at most its quantity" is actually exercised.
 */
function buildPools(): DraftPools {
  const main: PoolEntry[] = [];
  const needed = totalMainCardsNeeded(config);
  let copies = 0;
  let index = 0;
  while (copies < needed + 40) {
    // Every seventh card is a triple, every third a pair, the rest singletons.
    const quantity = index % 7 === 0 ? 3 : index % 3 === 0 ? 2 : 1;
    const domains =
      index % 11 === 0
        ? [] // colourless: a bot must never treat this as in-domain
        : index % 5 === 0
          ? [DOMAINS[index % 6], DOMAINS[(index + 2) % 6]]
          : [DOMAINS[index % 6]];
    main.push({
      card: fixtureCard(
        { id: `MAIN-${index}`, name: `Main Card ${index}`, type: "Unit", domains },
        { energyCost: index % 9, rarity: RARITY_CYCLE[index % RARITY_CYCLE.length] },
      ),
      quantity,
    });
    copies += quantity;
    index++;
  }

  const legends: PoolEntry[] = Array.from({ length: 14 }, (_, i) => ({
    card: fixtureCard({
      id: `LEG-${i}`,
      name: `Legend ${i}`,
      type: "Legend",
      domains: [DOMAINS[i % 6], DOMAINS[(i + 3) % 6]],
    }),
    quantity: i % 4 === 0 ? 2 : 1,
  }));

  const battlefields: PoolEntry[] = Array.from({ length: 12 }, (_, i) => ({
    card: fixtureCard({ id: `BF-${i}`, name: `Battlefield ${i}`, type: "Battlefield", domains: [] }),
    quantity: 1,
  }));

  return { main, legends, battlefields };
}

const pools = buildPools();
const fmt3 = (x: number) => x.toFixed(3);

const packIds = (packs: PackGrid) => packs.map((r) => r.map((p) => p.map((c) => c.id)));

/** The bot inputs as `startDraftAction` stores them and `restoreDraftState`
 *  reads them back: through JSON, as `drafts.config` is. */
function frozenInputs(packs: PackGrid, qualityOf: QualityOf = rarityQuality) {
  const stored = JSON.parse(JSON.stringify(buildBotInputs(packs, qualityOf)));
  const map = readBotInputs(stored, packIds(packs));
  if (!map) throw new Error("a freshly built bot-input snapshot failed to read back");
  return map;
}

/** Singleton entries of one type, for the configurable-slot cases below, where
 *  the interesting variable is the slot counts rather than the quantities. */
function makeEntries(prefix: string, count: number, type: string): PoolEntry[] {
  return Array.from({ length: count }, (_, i) => ({
    card: fixtureCard({
      id: `${prefix}-${i}`,
      name: `${prefix} ${i}`,
      type,
      domains: [DOMAINS[i % 6]],
    }),
    quantity: 1,
  }));
}

function quantityOf(pools: DraftPools, id: string): number {
  for (const section of [pools.main, pools.legends, pools.battlefields]) {
    const entry = section.find((e) => e.card.id === id);
    if (entry) return entry.quantity;
  }
  return 0;
}

/** Runs a complete draft, choosing the human's picks from a seeded stream. */
function runDraft(seed: string) {
  const generated = generatePacks(config, pools, seed);
  if (!generated.ok) throw new Error(`pack generation failed: ${generated.error}`);

  let state = createDraft({ config, packs: generated.packs, seed });
  const log: { seat: number; round: number; pickNumber: number; cardId: string }[] = [];
  const humanRng = createRng(seed, "human-choices");

  // Everything the assertions need to look back at, captured as we go.
  const passObservations: { ok: boolean; round: number; pickNumber: number }[] = [];
  const botObservations: { inDomainAvailable: boolean; pickedInDomain: boolean }[] = [];

  let guard = 0;
  while (state.status === "active") {
    if (guard++ > 10_000) throw new Error("draft did not terminate");

    const before = state.packs.map((pack) => pack.map((card) => card.id));
    const committedBefore = state.committed.map((c) => (c ? [...c] : null));
    const { round, pickNumber } = state;

    const pack = state.packs[state.humanSeat];
    const choice = humanRng.pick(pack);
    if (!choice) throw new Error("human pack was empty while the draft was active");

    const result = applyPick(state, choice.id);

    for (const pick of result.picks) {
      log.push({ seat: pick.seat, round: pick.round, pickNumber: pick.pickNumber, cardId: pick.card.id });

      if (pick.seat === state.humanSeat) continue;
      const seatPack = state.packs[pick.seat];
      const committed = committedBefore[pick.seat];
      if (committed && committed.length > 0) {
        const available = seatPack.filter((card) => isInDomain(card, committed));
        botObservations.push({
          inDomainAvailable: available.length > 0,
          pickedInDomain: isInDomain(pick.card, committed),
        });
      }
      // The engine's bot choice must equal the pure function's, called cold.
      const expectedChoice = chooseBotPick(
        seatPack,
        committed,
        seed,
        round,
        pickNumber,
        pick.seat,
      );
      if (expectedChoice && expectedChoice.id !== pick.card.id) {
        failures.push(
          `bot at seat ${pick.seat} picked ${pick.card.id}, but chooseBotPick says ${expectedChoice.id}`,
        );
      }
    }

    // Passing: the pack that was at seat (s - step) should now be at seat s,
    // minus whatever that seat took from it.
    const after = result.state.packs.map((pack) => pack.map((card) => card.id));
    const openedNewRound = result.state.round !== round;
    if (!openedNewRound) {
      // Restate the alternation rule here rather than calling the engine's
      // helper: asserting through `directionForRound` would verify the engine
      // against itself and pass even if it stopped alternating. Round 0 goes
      // left, and it flips every round after.
      const step = round % 2 === 0 ? 1 : -1;
      const seats = config.seats;
      let ok = true;
      for (let seat = 0; seat < seats; seat++) {
        const from = (((seat - step) % seats) + seats) % seats;
        const taken = log.find(
          (l) => l.round === round && l.pickNumber === pickNumber && l.seat === from,
        );
        const expected = before[from].filter((id) => id !== taken?.cardId);
        // One copy removed, not every copy of a duplicated id.
        const expectedCounts = before[from].slice();
        const at = expectedCounts.indexOf(taken?.cardId ?? "");
        if (at >= 0) expectedCounts.splice(at, 1);
        const same =
          after[seat].length === expectedCounts.length &&
          after[seat].every((id, i) => id === expectedCounts[i]);
        if (!same) ok = false;
        void expected;
      }
      passObservations.push({ ok, round, pickNumber });
    }

    state = result.state;
  }

  return { state, log, generated, passObservations, botObservations };
}

const SEED = "check-draft-seed-1";
const run = runDraft(SEED);

// --- 1. Quantity is never exceeded across the whole draft --------------------
const dealtCounts = new Map<string, number>();
for (const round of run.generated.packs) {
  for (const pack of round) {
    for (const card of pack) dealtCounts.set(card.id, (dealtCounts.get(card.id) ?? 0) + 1);
  }
}
const overdealt = [...dealtCounts.entries()].filter(([id, n]) => n > quantityOf(pools, id));
expect(
  overdealt.length === 0,
  `no card may be dealt more than its quantity; over-dealt: ${overdealt
    .slice(0, 5)
    .map(([id, n]) => `${id} ${n}/${quantityOf(pools, id)}`)
    .join(", ")}`,
);

// --- 2. Every pack matches the template -------------------------------------
const packSizes = new Set<number>();
let packsWithWrongLb = 0;
for (const round of run.generated.packs) {
  for (const pack of round) {
    packSizes.add(pack.length);
    const lb = pack.filter((c) => c.type === "Legend" || c.type === "Battlefield").length;
    if (lb !== config.legendOrBattlefieldSlots) packsWithWrongLb++;
  }
}
expect(
  packSizes.size === 1 && packSizes.has(config.packSize),
  `every pack should hold ${config.packSize} cards, saw sizes ${[...packSizes].join(", ")}`,
);
expect(
  packsWithWrongLb === 0,
  `every pack should hold exactly ${config.legendOrBattlefieldSlots} legend/battlefield ` +
    `card with this fixture (it has enough of both); ${packsWithWrongLb} did not`,
);
expect(
  run.generated.warnings.length === 0,
  `a pool this size should raise no warnings, got: ${run.generated.warnings.join(" | ")}`,
);
const totalDealt = config.seats * config.packsPerPlayer * config.packSize;
expect(
  [...dealtCounts.values()].reduce((a, b) => a + b, 0) === totalDealt,
  "the dealt cards should total seats × packs × packSize",
);

// --- 3. Passing alternates left, right, left --------------------------------
expect(
  [0, 1, 2, 3, 4].map((r) => passDirectionForRound(config, r)).join(",") ===
    "left,right,left,right,left",
  `passing should alternate from left for any number of rounds, got ` +
    `${[0, 1, 2, 3, 4].map((r) => passDirectionForRound(config, r)).join(",")}`,
);
const badPasses = run.passObservations.filter((o) => !o.ok);
expect(
  badPasses.length === 0,
  `packs must move one seat in the round's direction each pick; ${badPasses.length} pick(s) ` +
    `passed wrongly (first at round ${badPasses[0]?.round}, pick ${badPasses[0]?.pickNumber})`,
);

// --- 4. Bots stay in-domain when the pack allows ----------------------------
const missedInDomain = run.botObservations.filter((o) => o.inDomainAvailable && !o.pickedInDomain);
expect(
  missedInDomain.length === 0,
  `a bot must take an in-domain card whenever one is in the pack; ${missedInDomain.length} did not`,
);
expect(
  run.botObservations.some((o) => o.inDomainAvailable),
  "the fixture should actually offer bots in-domain choices, or this proves nothing",
);

// --- 5. Final pools are exactly packs × packSize ----------------------------
const expectedPool = finalPoolSize(config);
const wrongPools = run.state.pools
  .map((pool, seat) => ({ seat, size: pool.length }))
  .filter((p) => p.size !== expectedPool);
expect(
  wrongPools.length === 0,
  `every seat should end with ${expectedPool} cards; wrong: ${wrongPools
    .map((p) => `seat ${p.seat}=${p.size}`)
    .join(", ")}`,
);
expect(run.state.status === "complete", "the draft should end complete");

// --- 6. The same seed reproduces the identical draft ------------------------
const rerun = runDraft(SEED);
expect(
  JSON.stringify(rerun.log) === JSON.stringify(run.log),
  "the same seed must reproduce an identical pick log",
);
const other = runDraft("a-different-seed");
expect(
  JSON.stringify(other.log) !== JSON.stringify(run.log),
  "a different seed should produce a different draft, or the seed is being ignored",
);

// --- 7. The blocking rule ---------------------------------------------------
const tiny = generatePacks(config, { main: pools.main.slice(0, 3), legends: [], battlefields: [] }, SEED);
expect(tiny.ok === false, "a main section too small to fill the packs must block the draft");
if (!tiny.ok) {
  expect(
    tiny.error.includes(String(totalMainCardsNeeded(config))),
    `the block message should state how many cards are needed, got: ${tiny.error}`,
  );
}

// A cube with no legends or battlefields still drafts, with a warning.
const noLb = generatePacks(config, { main: pools.main, legends: [], battlefields: [] }, SEED);
expect(noLb.ok === true, "a cube with no legends or battlefields should still draft");
if (noLb.ok) {
  expect(
    noLb.warnings.length > 0,
    "filling legend/battlefield slots from main must warn rather than pass silently",
  );
  const sizes = new Set(noLb.packs.flat().map((p) => p.length));
  expect(
    sizes.size === 1 && sizes.has(config.packSize),
    "fallback packs should still be full size",
  );
}

// --- configurable slots -------------------------------------------------------
// Every setting the start screen offers, and the rule each one must obey.

/** A pool big enough that nothing runs short unless a case means it to. */
const bigPools = (): DraftPools => ({
  main: makeEntries("M", 600, "Unit"),
  legends: makeEntries("L", 200, "Legend"),
  battlefields: makeEntries("B", 200, "Battlefield"),
});

const typesIn = (packs: { type: string }[][][]) => {
  const counts = new Map<string, number>();
  for (const card of packs.flat().flat()) {
    counts.set(card.type, (counts.get(card.type) ?? 0) + 1);
  }
  return counts;
};

{
  // Dedicated slots deliver exactly what was reserved, in every pack.
  const custom: DraftConfig = {
    ...DEFAULT_DRAFT_CONFIG,
    seats: 4,
    packsPerPlayer: 2,
    packSize: 10,
    legendSlots: 2,
    battlefieldSlots: 3,
    legendOrBattlefieldSlots: 0,
  };
  const dealt = generatePacks(custom, bigPools(), "slots");
  expect(dealt.ok === true, "a fully supplied custom config should deal");
  if (dealt.ok) {
    expect(
      dealt.warnings.length === 0,
      `no warnings expected with a big pool, got: ${dealt.warnings.join(" | ")}`,
    );
    expect(
      dealt.packs.length === 2 && dealt.packs[0].length === 4,
      "the grid should be rounds by seats as configured",
    );
    const sizes = new Set(dealt.packs.flat().map((pack) => pack.length));
    expect(sizes.size === 1 && sizes.has(10), `every pack should hold 10, got ${[...sizes]}`);

    for (const pack of dealt.packs.flat()) {
      const legends = pack.filter((c) => c.type === "Legend").length;
      const fields = pack.filter((c) => c.type === "Battlefield").length;
      expect(legends === 2, `each pack should hold exactly 2 legends, got ${legends}`);
      expect(fields === 3, `each pack should hold exactly 3 battlefields, got ${fields}`);
    }
    expect(
      (typesIn(dealt.packs).get("Unit") ?? 0) === 4 * 2 * 5,
      `main slots should fill the remainder, got ${typesIn(dealt.packs).get("Unit")}`,
    );
  }
}

{
  // Legends and battlefields reach a pack ONLY through a reserved slot. With
  // none reserved none may appear, even though the cube holds plenty and some
  // are filed in the main section.
  const pools: DraftPools = {
    main: [
      ...makeEntries("M", 200, "Unit"),
      ...makeEntries("StrayL", 5, "Legend"),
      ...makeEntries("StrayB", 5, "Battlefield"),
    ],
    legends: makeEntries("L", 50, "Legend"),
    battlefields: makeEntries("B", 50, "Battlefield"),
  };
  const noReserved: DraftConfig = {
    ...DEFAULT_DRAFT_CONFIG,
    seats: 4,
    packsPerPlayer: 1,
    packSize: 8,
    legendSlots: 0,
    battlefieldSlots: 0,
    legendOrBattlefieldSlots: 0,
  };
  const dealt = generatePacks(noReserved, pools, "none");
  expect(dealt.ok === true, "reserving nothing should still deal");
  if (dealt.ok) {
    const counts = typesIn(dealt.packs);
    expect(
      !counts.has("Legend") && !counts.has("Battlefield"),
      `with no reserved slots neither type may appear, got ${counts.get("Legend") ?? 0} ` +
        `legends and ${counts.get("Battlefield") ?? 0} battlefields`,
    );
    expect(
      dealt.warnings.some((w) => w.includes("main section")),
      "dropping legends or battlefields filed in main must be reported, not silent",
    );
  }

  const filtered = buildMainPool(pools, noReserved);
  expect(filtered.removed === 10, `10 stray cards should be removed, got ${filtered.removed}`);
  expect(
    filtered.pool.every((e: PoolEntry) => e.card.type === "Unit"),
    "nothing of a reserved type may survive the main-pool filter",
  );
}

// --- shuffled into the packs --------------------------------------------------
{
  const pools: DraftPools = {
    main: [
      ...makeEntries("M", 200, "Unit"),
      ...makeEntries("StrayL", 4, "Legend"),
    ],
    legends: makeEntries("L", 30, "Legend"),
    battlefields: makeEntries("B", 40, "Battlefield"),
  };

  // Shuffling a type in folds its whole section into the main pile, and stops
  // strays of that type being dropped — there is no reserved count to protect.
  const shuffled = buildMainPool(pools, {
    ...DEFAULT_DRAFT_CONFIG,
    legendSlots: 0,
    battlefieldSlots: 0,
    legendOrBattlefieldSlots: 0,
    shuffleLegendsIntoPacks: true,
  });
  expect(
    shuffled.removed === 0,
    `a shuffled type's strays stay put, got ${shuffled.removed} removed`,
  );
  expect(
    shuffled.pool.length === 200 + 4 + 30,
    `main should gain the legends section, got ${shuffled.pool.length}`,
  );
  expect(
    shuffled.shuffledIn.join(",") === "legends",
    `what was folded in should be reported, got ${shuffled.shuffledIn.join(",")}`,
  );
  // Battlefields are still reserved here, so they stay out of main.
  expect(
    shuffled.pool.every((e: PoolEntry) => e.card.type !== "Battlefield"),
    "a type that is still reserved must not be shuffled in as well",
  );

  const both = buildMainPool(pools, {
    ...DEFAULT_DRAFT_CONFIG,
    legendSlots: 0,
    battlefieldSlots: 0,
    legendOrBattlefieldSlots: 0,
    shuffleLegendsIntoPacks: true,
    shuffleBattlefieldsIntoPacks: true,
  });
  expect(
    both.pool.length === 200 + 4 + 30 + 40,
    `both sections should fold in, got ${both.pool.length}`,
  );

  // Dealt for real: legends turn up in ordinary slots, and never twice.
  const config: DraftConfig = {
    ...DEFAULT_DRAFT_CONFIG,
    seats: 4,
    packsPerPlayer: 2,
    packSize: 10,
    legendSlots: 0,
    battlefieldSlots: 0,
    legendOrBattlefieldSlots: 0,
    shuffleLegendsIntoPacks: true,
  };
  const dealt = generatePacks(config, pools, "shuffled");
  expect(dealt.ok === true, "a shuffled config should deal");
  if (dealt.ok) {
    const counts = typesIn(dealt.packs);
    expect(
      (counts.get("Legend") ?? 0) > 0,
      "legends shuffled in should actually appear in packs",
    );
    expect(
      !counts.has("Battlefield"),
      "battlefields are still reserved with zero slots, so none may appear",
    );
    // Without replacement still holds across the merged pile.
    const ids = dealt.packs.flat().flat().map((c) => c.id);
    expect(new Set(ids).size === ids.length, "no card may be dealt twice from the merged pool");
    expect(
      dealt.warnings.some((w) => w.includes("shuffled into the packs")),
      "shuffling a section in should be reported",
    );
  }

  // The reserved deck is emptied when a type is shuffled, and *that* is what
  // stops a card being dealt from both piles. `validateDraftConfig` normally
  // makes the combination unreachable, so the guard is only exercised by
  // building the incoherent config on purpose — which a future caller of
  // `generatePacks` could do, since it does not validate.
  const contradictory: DraftConfig = {
    ...DEFAULT_DRAFT_CONFIG,
    seats: 4,
    packsPerPlayer: 2,
    packSize: 10,
    legendSlots: 2,
    battlefieldSlots: 0,
    legendOrBattlefieldSlots: 1,
    shuffleLegendsIntoPacks: true,
  };
  expect(
    validateDraftConfig(contradictory).length > 0,
    "the contradictory config must be one validation rejects",
  );
  const doubled = generatePacks(contradictory, pools, "nodouble");
  expect(doubled.ok === true, "it should still deal rather than throw");
  if (doubled.ok) {
    const ids = doubled.packs.flat().flat().map((c) => c.id);
    expect(
      new Set(ids).size === ids.length,
      `a shuffled type must not also be dealt from its reserved deck — ` +
        `${ids.length - new Set(ids).size} card(s) appeared twice`,
    );
  }
}

{
  // Reserved and shuffled are one choice, not two settings.
  const bad = (patch: Partial<DraftConfig>) =>
    validateDraftConfig({ ...DEFAULT_DRAFT_CONFIG, ...patch }).length > 0;
  expect(
    bad({ shuffleLegendsIntoPacks: true, legendSlots: 1, legendOrBattlefieldSlots: 0 }),
    "legends cannot be reserved and shuffled at once",
  );
  expect(
    bad({ shuffleBattlefieldsIntoPacks: true, battlefieldSlots: 2, legendOrBattlefieldSlots: 0 }),
    "battlefields cannot be reserved and shuffled at once",
  );
  expect(
    bad({ shuffleLegendsIntoPacks: true, legendSlots: 0 }),
    "the default either-slot must be rejected once legends are shuffled in",
  );
  expect(
    bad({ shuffleBattlefieldsIntoPacks: true, battlefieldSlots: 0 }),
    "and once battlefields are",
  );
  expect(
    !bad({
      shuffleLegendsIntoPacks: true,
      legendSlots: 0,
      legendOrBattlefieldSlots: 0,
      battlefieldSlots: 1,
    }),
    "shuffling one type while reserving the other is legal",
  );
  expect(
    canUseEitherSlot(DEFAULT_DRAFT_CONFIG),
    "the either-slot is available by default",
  );
  expect(
    !canUseEitherSlot({ ...DEFAULT_DRAFT_CONFIG, shuffleBattlefieldsIntoPacks: true }),
    "and unavailable as soon as a type is shuffled in",
  );
}

{
  // A dedicated slot never substitutes the other type: short on legends, it
  // fills from main even though battlefields are plentiful.
  const pools: DraftPools = {
    main: makeEntries("M", 400, "Unit"),
    legends: makeEntries("L", 3, "Legend"),
    battlefields: makeEntries("B", 200, "Battlefield"),
  };
  const custom: DraftConfig = {
    ...DEFAULT_DRAFT_CONFIG,
    seats: 4,
    packsPerPlayer: 2,
    packSize: 10,
    legendSlots: 1,
    battlefieldSlots: 0,
    legendOrBattlefieldSlots: 0,
  };
  const dealt = generatePacks(custom, pools, "short-legends");
  expect(dealt.ok === true, "a legend shortfall should fall back rather than block");
  if (dealt.ok) {
    const counts = typesIn(dealt.packs);
    expect(
      (counts.get("Legend") ?? 0) === 3,
      `only the 3 real legends should be dealt, got ${counts.get("Legend")}`,
    );
    expect(
      !counts.has("Battlefield"),
      "a legend slot must never take a battlefield — that type was not asked for",
    );
    expect(dealt.warnings.some((w) => w.includes("legend")), "a legend shortfall must warn");
  }
}

{
  // The flexible slot is the one that swaps.
  const pools: DraftPools = {
    main: makeEntries("M", 400, "Unit"),
    legends: [],
    battlefields: makeEntries("B", 200, "Battlefield"),
  };
  const custom: DraftConfig = {
    ...DEFAULT_DRAFT_CONFIG,
    seats: 4,
    packsPerPlayer: 1,
    packSize: 10,
    legendSlots: 0,
    battlefieldSlots: 0,
    legendOrBattlefieldSlots: 2,
  };
  const dealt = generatePacks(custom, pools, "flex");
  expect(dealt.ok === true, "an either-slot should deal from whichever side exists");
  if (dealt.ok) {
    expect(
      (typesIn(dealt.packs).get("Battlefield") ?? 0) === 4 * 2,
      `every either-slot should have taken a battlefield, got ` +
        `${typesIn(dealt.packs).get("Battlefield")}`,
    );
    expect(dealt.warnings.length === 0, "swapping inside an either-slot is not a shortfall");
  }
}

{
  // Main has to cover its own slots and any fallback, or the deal blocks.
  const tooBig: DraftConfig = {
    ...DEFAULT_DRAFT_CONFIG,
    seats: 8,
    packsPerPlayer: 3,
    packSize: 12,
    legendSlots: 2,
    battlefieldSlots: 0,
    legendOrBattlefieldSlots: 0,
  };
  const thin: DraftPools = {
    main: makeEntries("M", 240, "Unit"),
    legends: makeEntries("L", 10, "Legend"),
    battlefields: [],
  };
  const dealt = generatePacks(tooBig, thin, "thin");
  expect(dealt.ok === false, "main must cover the legend shortfall too, or blocking is wrong");
  if (!dealt.ok) {
    expect(
      dealt.error.includes("278"),
      `the error should state the real requirement, got: ${dealt.error}`,
    );
  }
}

{
  // More than three packs used to throw: directions were a fixed 3-array.
  const long: DraftConfig = {
    ...DEFAULT_DRAFT_CONFIG,
    seats: 2,
    packsPerPlayer: 5,
    packSize: 4,
    legendSlots: 0,
    battlefieldSlots: 0,
    legendOrBattlefieldSlots: 0,
  };
  const dealt = generatePacks(long, bigPools(), "long");
  expect(dealt.ok === true, "five packs should deal");
  if (dealt.ok) {
    let running = createDraft({ config: long, packs: dealt.packs, seed: "long" });
    let picks = 0;
    while (running.status === "active" && picks < 500) {
      running = applyPick(running, running.packs[running.humanSeat][0].id).state;
      picks += 1;
    }
    expect(running.status === "complete", "a five-pack draft should run to completion");
    expect(
      running.pools[0].length === finalPoolSize(long),
      `a seat should finish with ${finalPoolSize(long)} cards, got ${running.pools[0].length}`,
    );
  }
}

{
  // Bounds are the server's rule, not the form's.
  const bad = (patch: Partial<DraftConfig>) =>
    validateDraftConfig({ ...DEFAULT_DRAFT_CONFIG, ...patch }).length > 0;
  expect(bad({ seats: 1 }), "one seat has nobody to pass to");
  expect(!bad({ seats: 16 }), "sixteen seats is the top of the range, not over it");
  expect(bad({ seats: 17 }), "seventeen seats is over the cap");
  expect(bad({ packsPerPlayer: 0 }), "zero packs is not a draft");
  expect(bad({ packSize: 0 }), "zero cards is not a pack");
  expect(bad({ seats: 2.5 }), "fractional seats are not a thing");
  expect(bad({ legendSlots: -1 }), "negative slots are not a thing");
  expect(
    bad({ packSize: 4, legendSlots: 3, battlefieldSlots: 3 }),
    "reserved slots must fit inside the pack",
  );
  expect(
    !bad({ packSize: 6, legendSlots: 3, battlefieldSlots: 3, legendOrBattlefieldSlots: 0 }),
    "reserving the whole pack is odd but legal",
  );
  expect(
    validateDraftConfig(DEFAULT_DRAFT_CONFIG).length === 0,
    "the default config must be valid",
  );
}

{
  // A draft dealt before directions were derived still replays with the ones it
  // stored, so nothing in flight can drift.
  const legacy: DraftConfig = {
    ...DEFAULT_DRAFT_CONFIG,
    passDirections: ["right", "right", "right"],
  };
  expect(
    [0, 1, 2].map((r) => passDirectionForRound(legacy, r)).join(",") === "right,right,right",
    "a stored direction list must win over the derivation",
  );
  expect(
    passDirectionForRound(legacy, 3) === "right",
    "and past its end the derivation takes over",
  );
}

// --- Bot versions -------------------------------------------------------------
//
// A draft is rebuilt by replaying the human's picks, and the bots' picks are
// recomputed, so the bot a draft was dealt against has to be the one it replays
// with forever. Version 1 is frozen for every draft stored without a
// `botVersion`; these assertions are what hold it there.
{
  // 1. The golden run. Captured from the engine *before* version 2 existed, on
  // this exact fixture and seed. The fixture's bot-only fields were added after,
  // and neither dealing nor version 1 reads them, so the hash must not move. If
  // it does, every draft already sat in replays differently.
  const GOLDEN_LOG_SHA256 = "bdc9fe3e5a330ed694f75e81af8cde7e702cae0b8c1c767dd5ec1dc1c166b4eb";
  const GOLDEN_POOLS_SHA256 = "e7a4433cb5ace419d8bdb1428909610ddc9374a586090745fc47b7e24d298ff4";
  const sha = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
  const poolIds = (state: { pools: DraftCard[][] }) => state.pools.map((p) => p.map((c) => c.id));

  expect(
    sha(run.log) === GOLDEN_LOG_SHA256,
    "version 1 no longer reproduces the golden draft: every stored draft would replay differently",
  );
  expect(sha(poolIds(run.state)) === GOLDEN_POOLS_SHA256, "version 1's final pools moved");

  // 2. A stored snapshot with no `botVersion`, round-tripped through JSON the
  // way `drafts.config` is, replays onto exactly the golden pools.
  const humanPicks = run.log.filter((l) => l.seat === 0).map((l) => l.cardId);
  const replayWith = (stored: unknown) =>
    replay(
      createDraft({
        config: storedDraftConfig(stored),
        packs: run.generated.packs,
        seed: SEED,
        botInputs: frozenInputs(run.generated.packs),
      }),
      humanPicks,
    );
  const oldConfig = JSON.parse(JSON.stringify(config));
  expect(!("botVersion" in oldConfig), "the golden config must be an old, unversioned one");
  expect(botVersionOf(storedDraftConfig(oldConfig)) === 1, "an unversioned snapshot must mean bot 1");
  expect(
    sha(poolIds(replayWith(oldConfig))) === GOLDEN_POOLS_SHA256,
    "an unversioned stored draft must replay onto the golden pools",
  );
  expect(
    botVersionOf(storedDraftConfig({ ...oldConfig, botVersion: 2 })) === 2,
    "a stored botVersion must be kept",
  );
  // And the switch is real: the same human picks under bot 2, given its
  // inputs, either land on different pools or stop being legal, which is
  // exactly why version matters. A throw for any *other* reason would make
  // this pass vacuously, so a missing snapshot is asserted separately below.
  let divergent = false;
  try {
    divergent = sha(poolIds(replayWith({ ...oldConfig, botVersion: 2 }))) !== GOLDEN_POOLS_SHA256;
  } catch {
    divergent = true;
  }
  expect(divergent, "bot 2 replayed identically to bot 1, so the version is not being read");

  // 3. The browser never chooses, and the defaults never carry a version.
  for (const version of [1, 2, "2"]) {
    expect(
      !("botVersion" in readDraftConfig({ ...DEFAULT_DRAFT_CONFIG, botVersion: version })),
      `readDraftConfig must drop a botVersion from input (${JSON.stringify(version)})`,
    );
  }
  expect(
    !("botVersion" in DEFAULT_DRAFT_CONFIG),
    "DEFAULT_DRAFT_CONFIG must not carry a botVersion, or every old draft moves to the new bot",
  );
  for (const bad of [3, "2", 1.5, 0]) {
    const problems = validateDraftConfig({ ...config, botVersion: bad as never });
    expect(
      problems.some((p) => p.field === "botVersion"),
      `validateDraftConfig must reject botVersion ${JSON.stringify(bad)}`,
    );
  }
  expect(
    validateDraftConfig({ ...config, botVersion: CURRENT_BOT_VERSION }).length === 0,
    "the current bot version must validate",
  );
}

// --- Version 2's frozen inputs -------------------------------------------------
//
// Version 2 reads what it knows about each card from a snapshot taken at draft
// start (src/lib/draft/bot-inputs.ts), so a sync changing a card cannot change
// a bot pick in a draft already played. That can only be proven here: the
// dev database must never be hand-edited to fake a sync.
{
  const v2 = { ...config, botVersion: 2 as const };
  const seed = "frozen-inputs";
  const dealt = generatePacks(v2, pools, seed);
  if (!dealt.ok) throw new Error(dealt.error);
  const ids = packIds(dealt.packs);
  const stored = buildBotInputs(dealt.packs, rarityQuality);
  const inputs = frozenInputs(dealt.packs);

  /** Plays the given human picks and logs every seat's pick, in order. */
  const play = (packs: PackGrid, botInputs: Map<string, BotCard>, picks: string[]) => {
    let s = createDraft({ config: v2, packs, seed, botInputs });
    const out: string[] = [];
    for (const id of picks) {
      const r = applyPick(s, id);
      for (const p of r.picks) out.push(`${p.seat}:${p.card.id}`);
      s = r.state;
    }
    return { log: out.join(), status: s.status };
  };

  // Played once on the live cards, the human choosing from a seeded stream.
  const human = createRng(seed, "human-choices");
  let state = createDraft({ config: v2, packs: dealt.packs, seed, botInputs: inputs });
  const humanPicks: string[] = [];
  while (state.status === "active") {
    const id = human.pick(state.packs[0])!.id;
    humanPicks.push(id);
    state = applyPick(state, id).state;
  }
  const played = play(dealt.packs, inputs, humanPicks);

  // Then every card the bots read changes, as a sync might change it: domains
  // rotate, types swap, costs, pips and rarities move. Replayed from the same
  // snapshot it must be the same draft, pick for pick.
  const synced: PackGrid = dealt.packs.map((round) =>
    round.map((pack) =>
      pack.map((card, i) => ({
        ...card,
        domains: card.domains.length === 0 ? ["Fury"] : [DOMAINS[(DOMAINS.indexOf(card.domains[0]) + 1) % 6]],
        type: card.type === "Legend" ? "Unit" : card.type === "Unit" ? (i % 2 ? "Legend" : "Battlefield") : card.type,
        energyCost: card.energyCost === null ? 3 : (card.energyCost + 4) % 9,
        rarity: card.rarity === "Common" ? "Epic" : "Common",
        baseRarity: null,
        powerCost: card.powerCost ? null : { any: 3 },
      })),
    ),
  );
  const replayed = play(synced, frozenInputs(dealt.packs), humanPicks);
  expect(played.status === "complete", "the frozen-inputs draft must run to the end");
  expect(
    replayed.log === played.log,
    "changing live card data changed a version-2 bot pick: the bots must read only the frozen inputs",
  );
  // The same change *with* a snapshot rebuilt from it is what the freeze
  // guards against: the bots draft differently, or the replay breaks.
  let unfrozenDiffers = false;
  try {
    unfrozenDiffers = play(synced, frozenInputs(synced), humanPicks).log !== played.log;
  } catch {
    unfrozenDiffers = true;
  }
  expect(unfrozenDiffers, "the synced fixture changes nothing a bot reads, so the test above proves nothing");

  // Coverage, format and the refusals.
  expect(
    dealtIds(ids).every((id) => inputs.has(id)) && inputs.size === dealtIds(ids).length,
    "the snapshot must cover every dealt card exactly",
  );
  let refusedMissing = false;
  try {
    createDraft({ config: v2, packs: dealt.packs, seed });
  } catch {
    refusedMissing = true;
  }
  expect(refusedMissing, "a version-2 draft with no bot inputs must be refused, not replayed on live data");
  let refusedPartial = false;
  try {
    const partial = new Map(inputs);
    partial.delete(ids[0][0][0]);
    createDraft({ config: v2, packs: dealt.packs, seed, botInputs: partial });
  } catch {
    refusedPartial = true;
  }
  expect(refusedPartial, "a version-2 draft whose bot inputs miss a dealt card must be refused");
  let v1Fine = true;
  try {
    createDraft({ config, packs: dealt.packs, seed });
  } catch {
    v1Fine = false;
  }
  expect(v1Fine, "version 1 needs no bot inputs");

  const bad: [string, unknown][] = [
    ["null", null],
    ["a future format", { ...stored, v: BOT_INPUTS_FORMAT + 1 }],
    ["a short column", { ...stored, q: stored.q.slice(1) }],
    ["an unknown kind", { ...stored, kind: "X" + stored.kind.slice(1) }],
    ["a domain mask past six bits", { ...stored, dom: [64, ...stored.dom.slice(1)] }],
    ["a quality off the scale", { ...stored, q: [401, ...stored.q.slice(1)] }],
    ["a fractional quality", { ...stored, q: [150.5, ...stored.q.slice(1)] }],
    ["a string cost", { ...stored, cost: ["3", ...stored.cost.slice(1)] }],
    ["negative pips", { ...stored, pw: [-1, ...stored.pw.slice(1)] }],
  ];
  for (const [label, value] of bad) {
    expect(readBotInputs(value, ids) === null, `readBotInputs must reject ${label}`);
  }
  expect(
    readBotInputs(stored, ids.map((r) => r.map((p) => [...p, "EXTRA"]))) === null,
    "a snapshot must not read against packs it was not built from",
  );

  // Out-of-range quality is clamped on the way in, so what is written always
  // reads back.
  const wild = buildBotInputs(dealt.packs, () => 9);
  expect(readBotInputs(wild, ids) !== null, "a clamped snapshot must read back");

  // It stays out of DraftConfig both ways.
  expect(
    !(BOT_INPUTS_KEY in storedDraftConfig({ ...v2, [BOT_INPUTS_KEY]: stored })),
    "storedDraftConfig must strip the bot inputs",
  );
  expect(
    !(BOT_INPUTS_KEY in readDraftConfig({ ...DEFAULT_DRAFT_CONFIG, [BOT_INPUTS_KEY]: stored })),
    "readDraftConfig must drop bot inputs sent from a browser",
  );

  // Egress: the row is read on every pick, so the snapshot has a ceiling.
  const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
  const defaultBytes = bytes(stored);
  expect(defaultBytes <= 6_000, `the default draft's bot inputs grew to ${defaultBytes} bytes (ceiling 6000)`);
  const biggest: DraftConfig = {
    ...DEFAULT_DRAFT_CONFIG,
    seats: 16,
    packsPerPlayer: 6,
    packSize: 24,
  };
  const big: PoolEntry[] = Array.from({ length: totalMainCardsNeeded(biggest) + 200 }, (_, i) => ({
    card: fixtureCard(
      { id: `BIG-${String(i).padStart(4, "0")}`, name: `Big ${i}`, type: "Unit", domains: [DOMAINS[i % 6], DOMAINS[(i + 1) % 6]] },
      { energyCost: i % 12, rarity: RARITY_CYCLE[i % RARITY_CYCLE.length] },
    ),
    quantity: 1,
  }));
  const bigDeal = generatePacks(biggest, {
    main: big,
    legends: makeEntries("BIGL", 200, "Legend"),
    battlefields: makeEntries("BIGB", 200, "Battlefield"),
  }, "biggest");
  if (!bigDeal.ok) {
    failures.push(`the largest config failed to deal: ${bigDeal.error}`);
  } else {
    const bigBytes = bytes(buildBotInputs(bigDeal.packs, rarityQuality));
    expect(bigBytes <= 45_000, `the largest draft's bot inputs grew to ${bigBytes} bytes (ceiling 45000)`);
    console.log(`bot inputs: ${defaultBytes} bytes for the default draft, ${bigBytes} for the largest`);
  }
}

// --- Version 2: power pips on a splash -----------------------------------------
//
// A splash card's fit falls with the power it needs in the splash domain. Our
// sources give one total per card, attributed to the domain only when the card
// has one; a multi-domain card's total is split evenly, rounded up.
{
  const persona = botPersona("pips", 1);
  const committed = (splash: string | null): PoolSummary => ({
    mainCount: 10,
    legends: 0,
    battlefields: 0,
    main: ["Fury", "Calm"],
    splash,
    splashCards: 0,
    curve: [3, 2, 2, 2, 1],
  });
  const bot = (domains: string[], pips: number): BotCard => ({
    id: `PIP-${domains.join("")}-${pips}`,
    kind: "main",
    domains,
    energyCost: null,
    pips,
    quality: 3,
  });
  for (const splash of ["Mind", null]) {
    const pool = committed(splash);
    const scores = [0, 1, 2, 3, 4, 7].map((p) => scoreCard(bot(["Mind"], p), pool, persona));
    expect(
      scores.every((score, i) => i === 0 || score <= scores[i - 1]),
      `more pips must never score a splash card higher (splash ${splash}): ${scores.map(fmt3).join(", ")}`,
    );
    expect(scores[0] === scores[1], `no pips and one pip are equally easy to splash (splash ${splash})`);
    expect(scores[3] < scores[1], `three pips must cost a splash card something (splash ${splash})`);
    // {any: 4} on a Fury/Mind card is two in Mind, the same as a Mind card's 2.
    expect(
      scoreCard(bot(["Fury", "Mind"], 4), pool, persona) === scoreCard(bot(["Mind"], 2), pool, persona),
      `a multi-domain card's pips split evenly across its domains (splash ${splash})`,
    );
    expect(
      scoreCard(bot(["Fury", "Mind"], 1), pool, persona) === scoreCard(bot(["Mind"], 1), pool, persona),
      `a split never rounds a pip away (splash ${splash})`,
    );
  }
  // Pips never touch a card in the main pair.
  const pool = committed("Mind");
  expect(
    scoreCard(bot(["Fury"], 0), pool, persona) === scoreCard(bot(["Fury"], 3), pool, persona),
    "pips must not change a main-pair card's score",
  );
}

// --- Version 2 against version 1 ---------------------------------------------
//
// A fixture shaped like a real cube: six domains, every rarity, a spread of
// costs, and legends with two domains each. Both bots draft the same packs
// from the same seeds, with the same human picks.
{
  // The run prints what each measure came to. The margins below are for
  // fixture changes; the strays by choice are the sharp measure, since
  // a bot handed the last card of a pack has no choice to make.
  const V2_MIN_IN_THREE = 0.85;
  const V2_MIN_IN_TWO = 0.7;
  const V2_MAX_SPLASH = 0.25;
  const V2_MIN_SETTLED = 0.75;
  const V2_MAX_STRAYED = 0.06;
  const RARITIES = ["Common", "Common", "Common", "Uncommon", "Uncommon", "Rare", "Epic", "Showcase"];
  /** Pips by `(i * 5) % 7`: mostly one or two, some none, a few three. */
  const PIPS = [0, 1, 1, 2, 1, 2, 3];
  const main: PoolEntry[] = [];
  for (let i = 0; i < 300; i++) {
    const domains =
      i % 13 === 0
        ? []
        : i % 6 === 0
          ? [DOMAINS[i % 6], DOMAINS[(i + 1) % 6]]
          : [DOMAINS[(i * 7) % 6]];
    const pips = domains.length === 0 ? 0 : PIPS[(i * 5) % 7];
    main.push({
      card: fixtureCard(
        { id: `M2-${String(i).padStart(3, "0")}`, name: `Card ${i}`, type: "Unit", domains },
        {
          energyCost: i % 19 === 0 ? null : i % 9,
          rarity: RARITIES[i % RARITIES.length],
          baseRarity: RARITIES[i % RARITIES.length] === "Showcase" ? "Rare" : null,
          // Stored the way the sync stores it (buildPowerCost).
          powerCost:
            pips === 0 ? null : domains.length === 1 ? { [domains[0].toLowerCase()]: pips } : { any: pips },
        },
      ),
      quantity: 1,
    });
  }
  const legends: PoolEntry[] = Array.from({ length: 20 }, (_, i) => ({
    card: fixtureCard(
      {
        id: `L2-${i}`,
        name: `Legend ${i}`,
        type: "Legend",
        domains: [DOMAINS[i % 6], DOMAINS[(i + 2) % 6]],
      },
      { rarity: "Rare" },
    ),
    quantity: 1,
  }));
  const battlefields: PoolEntry[] = Array.from({ length: 16 }, (_, i) => ({
    card: fixtureCard({ id: `B2-${i}`, name: `Field ${i}`, type: "Battlefield", domains: [] }),
    quantity: 1,
  }));
  const realistic: DraftPools = { main, legends, battlefields };

  const CURVE = [0.3, 0.22, 0.2, 0.14, 0.14];
  const bucket = (cost: number) => (cost <= 2 ? 0 : cost >= 6 ? 4 : cost - 2);
  const mainOf = (pool: readonly DraftCard[]) =>
    pool.filter((c) => c.type !== "Legend" && c.type !== "Battlefield");
  /** Domains by how many coloured main cards touch them, most first. */
  const rankedDomains = (pool: readonly DraftCard[]) => {
    const counts = new Map<string, number>();
    for (const c of mainOf(pool)) for (const d of c.domains) counts.set(d, (counts.get(d) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([d]) => d);
  };
  const stats = {
    burn: 0,
    withLegend: 0,
    curveDev: 0,
    rating: 0,
    ratingN: 0,
    inTwo: 0,
    inThree: 0,
    splash: 0,
    settled: 0,
    splashPips: 0,
    splashN: 0,
  };
  type Stats = typeof stats;

  /** `early` is the seat's pool at the end of the first pack. */
  const measure = (pool: DraftCard[], early: DraftCard[], into: Stats) => {
    const legendsHeld = pool.filter((c) => c.type === "Legend");
    into.burn += Math.max(0, legendsHeld.length - 1);
    if (legendsHeld.length > 0) into.withLegend += 1;
    const mainCards = mainOf(pool);
    const costed = mainCards.filter((c) => c.energyCost !== null);
    const counts = [0, 0, 0, 0, 0];
    for (const c of costed) counts[bucket(c.energyCost!)] += 1;
    into.curveDev +=
      costed.length === 0
        ? 0
        : counts.reduce((sum, n, b) => sum + Math.abs(n / costed.length - CURVE[b]), 0) / 5;
    for (const c of mainCards) {
      into.rating += draftmancerRating(c);
      into.ratingN += 1;
    }
    const ranked = rankedDomains(pool);
    const two = ranked.slice(0, 2);
    const three = ranked.slice(0, 3);
    const coloured = mainCards.filter((c) => c.domains.length > 0);
    const share = (test: (c: DraftCard) => boolean) =>
      coloured.length === 0 ? 1 : coloured.filter(test).length / coloured.length;
    into.inTwo += share((c) => c.domains.every((d) => two.includes(d)));
    into.inThree += share((c) => c.domains.every((d) => three.includes(d)));
    into.splash += share(
      (c) => c.domains.every((d) => three.includes(d)) && !c.domains.every((d) => two.includes(d)),
    );
    // What the splash costs to cast: pips per domain, split as the bot splits.
    for (const c of coloured) {
      if (c.domains.every((d) => three.includes(d)) && !c.domains.every((d) => two.includes(d))) {
        const total = Object.values(c.powerCost ?? {}).reduce((a, b) => a + b, 0);
        into.splashPips += total === 0 ? 0 : c.domains.length === 1 ? total : Math.ceil(total / c.domains.length);
        into.splashN += 1;
      }
    }
    // Settled: the pair it holds after the first pack is the pair it ends on.
    const earlyTwo = rankedDomains(early).slice(0, 2);
    if (earlyTwo.length === 2 && earlyTwo.every((d) => two.includes(d))) into.settled += 1;
  };

  const SEEDS = 100;
  const byVersion = { 1: { ...stats }, 2: { ...stats } } as Record<1 | 2, Stats>;
  /**
   * Choices, not outcomes. Every card in a pack is drafted, so a bot handed
   * the last card takes a second legend whatever it prefers; counting those at
   * the end measures the pack, not the bot. This counts only picks where the
   * pack offered something else.
   */
  const choices = {
    1: { legendOpp: 0, legendTook: 0, domainOpp: 0, domainStrayed: 0 },
    2: { legendOpp: 0, legendTook: 0, domainOpp: 0, domainStrayed: 0 },
  };
  let botSeats = 0;
  let v2Deterministic = true;
  let v2MatchesCold = true;
  for (let n = 0; n < SEEDS; n++) {
    const seed = `bots-compare-${n}`;
    const dealt = generatePacks(config, realistic, seed);
    if (!dealt.ok) {
      failures.push(`the comparison fixture failed to deal: ${dealt.error}`);
      break;
    }
    for (const version of [1, 2] as const) {
      const cfg: DraftConfig = { ...config, botVersion: version };
      const human = createRng(seed, "human-choices");
      const botInputs = version === 2 ? frozenInputs(dealt.packs) : undefined;
      const asBot = (c: DraftCard) => botInputs!.get(c.id)!;
      let state = createDraft({ config: cfg, packs: dealt.packs, seed, botInputs });
      const logIds: string[] = [];
      let early: DraftCard[][] | null = null;
      while (state.status === "active") {
        const before = state.packs.map((p) => [...p]);
        const poolsBefore = state.pools.map((p) => [...p]);
        const { round, pickNumber } = state;
        const result = applyPick(state, human.pick(state.packs[0])!.id);
        for (const pick of result.picks) {
          logIds.push(pick.card.id);
          if (pick.seat === 0) continue;
          const pack = before[pick.seat];
          const tally = choices[version];
          if (
            poolsBefore[pick.seat].some((c) => c.type === "Legend") &&
            pack.some((c) => c.type === "Legend") &&
            pack.some((c) => c.type !== "Legend")
          ) {
            tally.legendOpp += 1;
            if (pick.card.type === "Legend") tally.legendTook += 1;
          }
          // Once a seat holds a few main cards, did it leave its three domains
          // while the pack still offered a card inside them?
          const held = poolsBefore[pick.seat];
          if (mainOf(held).length >= 6) {
            const three = rankedDomains(held).slice(0, 3);
            const inside = (c: DraftCard) =>
              c.type !== "Legend" && c.type !== "Battlefield" && c.domains.length > 0 &&
              c.domains.every((d) => three.includes(d));
            const outside = (c: DraftCard) =>
              c.type !== "Legend" && c.type !== "Battlefield" && c.domains.length > 0 &&
              !c.domains.every((d) => three.includes(d));
            if (pack.some(inside)) {
              tally.domainOpp += 1;
              if (outside(pick.card)) tally.domainStrayed += 1;
            }
          }
          if (version === 2 && n < 5) {
            const cold = chooseBotPickV2(
              pack.map(asBot),
              poolsBefore[pick.seat].map(asBot),
              seed,
              round,
              pickNumber,
              pick.seat,
            );
            if (cold?.id !== pick.card.id) v2MatchesCold = false;
          }
        }
        state = result.state;
        if (!early && state.pools[1].length >= 12) early = state.pools.map((p) => [...p]);
      }
      for (let seat = 1; seat < config.seats; seat++) {
        measure(state.pools[seat], early?.[seat] ?? [], byVersion[version]);
      }
      if (version === 1) botSeats += config.seats - 1;

      if (version === 2 && n < 5) {
        // Same seed twice: the same draft, pick for pick.
        const again: string[] = [];
        const human2 = createRng(seed, "human-choices");
        let s2 = createDraft({ config: cfg, packs: dealt.packs, seed, botInputs });
        while (s2.status === "active") {
          const r = applyPick(s2, human2.pick(s2.packs[0])!.id);
          for (const p of r.picks) again.push(p.card.id);
          s2 = r.state;
        }
        if (again.join() !== logIds.join()) v2Deterministic = false;
      }
    }
  }

  const per = (s: Stats) => ({
    burn: s.burn / botSeats,
    withLegend: s.withLegend / botSeats,
    curveDev: s.curveDev / botSeats,
    rating: s.rating / Math.max(1, s.ratingN),
    inTwo: s.inTwo / botSeats,
    inThree: s.inThree / botSeats,
    splash: s.splash / botSeats,
    settled: s.settled / botSeats,
    splashPips: s.splashPips / Math.max(1, s.splashN),
  });
  const v1 = per(byVersion[1]);
  const v2 = per(byVersion[2]);
  const fmt = (x: number) => x.toFixed(3);
  const rate = (took: number, opp: number) => (opp === 0 ? 0 : took / opp);
  const legendChoice = ([1, 2] as const).map((v) => rate(choices[v].legendTook, choices[v].legendOpp));
  const strayed = ([1, 2] as const).map((v) => rate(choices[v].domainStrayed, choices[v].domainOpp));
  console.log(
    [
      `bots over ${SEEDS} drafts (per bot seat)    v1 -> v2`,
      `  left its three domains by choice ${fmt(strayed[0])} -> ${fmt(strayed[1])}`,
      `  main cards in top two domains    ${fmt(v1.inTwo)} -> ${fmt(v2.inTwo)}`,
      `  main cards in top three domains  ${fmt(v1.inThree)} -> ${fmt(v2.inThree)}`,
      `  of which the splash              ${fmt(v1.splash)} -> ${fmt(v2.splash)}`,
      `  pips per splash card             ${fmt(v1.splashPips)} -> ${fmt(v2.splashPips)}`,
      `  pair after pack 1 is the pair   ${fmt(v1.settled)} -> ${fmt(v2.settled)}`,
      `  chose a 2nd legend, had others   ${fmt(legendChoice[0])} -> ${fmt(legendChoice[1])}`,
      `  seats with a legend              ${fmt(v1.withLegend)} -> ${fmt(v2.withLegend)}`,
      `  extra legends                    ${fmt(v1.burn)} -> ${fmt(v2.burn)}`,
      `  curve deviation                  ${fmt(v1.curveDev)} -> ${fmt(v2.curveDev)}`,
      `  mean rating of main picks        ${fmt(v1.rating)} -> ${fmt(v2.rating)}`,
    ].join("\n"),
  );

  expect(v2Deterministic, "bot 2 must deal the same draft from the same seed");
  expect(v2MatchesCold, "the engine's bot 2 picks must equal chooseBotPickV2 called cold");
  // Domains first: the thing that matters most about a bot.
  expect(
    strayed[1] <= V2_MAX_STRAYED && strayed[1] < strayed[0] / 3,
    `bot 2 should not leave its three domains while the pack offers one inside them (${fmt(strayed[0])} -> ${fmt(strayed[1])})`,
  );
  expect(
    v2.inThree >= V2_MIN_IN_THREE && v2.inThree > v1.inThree,
    `bot 2 should stay inside three domains (${fmt(v1.inThree)} -> ${fmt(v2.inThree)})`,
  );
  expect(
    v2.inTwo >= V2_MIN_IN_TWO && v2.inTwo > v1.inTwo,
    `bot 2 should build mostly on two domains (${fmt(v1.inTwo)} -> ${fmt(v2.inTwo)})`,
  );
  expect(
    v2.splash > 0 && v2.splash <= V2_MAX_SPLASH,
    `bot 2's splash should be light (${fmt(v2.splash)} of its coloured main cards)`,
  );
  expect(
    v2.settled >= V2_MIN_SETTLED && v2.settled > v1.settled,
    `bot 2 should settle its pair early and keep it (${fmt(v1.settled)} -> ${fmt(v2.settled)})`,
  );
  expect(
    legendChoice[1] < 0.05 && legendChoice[1] < legendChoice[0] / 4,
    `bot 2 should almost never choose a second legend over another card (${fmt(legendChoice[0])} -> ${fmt(legendChoice[1])})`,
  );
  expect(
    v2.splashPips <= v1.splashPips * 0.95,
    `bot 2's splash cards should need less power in the splash domain (${fmt(v1.splashPips)} -> ${fmt(v2.splashPips)})`,
  );
  expect(v2.withLegend >= 0.9, `bot 2 should nearly always end with a legend (${fmt(v2.withLegend)})`);
  expect(v2.curveDev < v1.curveDev, `bot 2 should draft a closer curve (${fmt(v1.curveDev)} -> ${fmt(v2.curveDev)})`);
  expect(v2.rating > v1.rating, `bot 2 should take better cards (${fmt(v1.rating)} -> ${fmt(v2.rating)})`);

  // "Slightly noisy", not random: the same first pack in front of the same
  // seat, across different seeds, should not always go the same way, and the
  // best card should still be taken far more often than chance.
  const firstPack = realistic.main.slice(0, 12).map((entry) => entry.card);
  const firstPackBots: BotCard[] = firstPack.map((c) => botCardOf(c, rarityQuality(c)));
  const firstPicks = Array.from({ length: 40 }, (_, n) =>
    chooseBotPickV2(firstPackBots, [], `noise-${n}`, 0, 0, 1)!.id,
  );
  const distinct = new Set(firstPicks).size;
  const bestRating = Math.max(...firstPack.map((c) => draftmancerRating(c)));
  const tookBest = firstPicks.filter(
    (id) => draftmancerRating(firstPack.find((c) => c.id === id)!) === bestRating,
  ).length;
  console.log(`  first pick over 40 seeds: ${distinct} distinct, best-rated taken ${tookBest}`);
  expect(distinct >= 3, `bot 2's first pick should vary across drafts (${distinct} distinct in 40)`);
  expect(
    tookBest / firstPicks.length > (1 / 12) * 2 && tookBest / firstPicks.length <= 0.9,
    `bot 2 should favour the best-rated card, but not always take it (${tookBest} of 40)`,
  );


  // --- Version 2: quality from human picks --------------------------------------
  //
  // A new draft freezes a quality per card built from when humans take it,
  // shrunk toward the rarity rating by sample size (src/lib/draft/pick-quality.ts).
  {
    const enough = PICK_MIN_DRAFTERS;
    /** Stats from (key, pack size, pick number, times) cells, with the
     *  drafter count given per key: the aggregate `readPickStats` returns,
     *  built without expanding every pick. `statsFromPicks` is tested below. */
    const hist = (counts: [string, number, number, number][], drafters: [string, number][]): PickStats => {
      const byKey = new Map<string, { picks: number; scoreSum: number }>();
      for (const [key, packSize, pickNumber, n] of counts) {
        const score = pickScore(pickNumber, packSize);
        if (score === null) continue;
        const t = byKey.get(key) ?? { picks: 0, scoreSum: 0 };
        t.picks += n;
        t.scoreSum += score * n;
        byKey.set(key, t);
      }
      const d = new Map(drafters);
      return { cards: [...byKey].map(([key, t]) => ({ key, ...t, drafters: d.get(key) ?? 0 })) };
    };

    // The TypeScript twin of the SQL aggregate: forced picks dropped, scores
    // summed, distinct drafters counted over voluntary picks only.
    {
      const stats = statsFromPicks([
        { key: "a|Unit", packSize: 12, pickNumber: 0, drafterId: "u1" },
        { key: "a|Unit", packSize: 12, pickNumber: 0, drafterId: "u1" },
        { key: "a|Unit", packSize: 6, pickNumber: 5, drafterId: "u2" },
        { key: "a|Unit", packSize: 1, pickNumber: 0, drafterId: "u3" },
        { key: "a|Unit", packSize: 12, pickNumber: 11, drafterId: "u4" },
        { key: "b|Spell", packSize: 12, pickNumber: 11, drafterId: "u1" },
      ]);
      const a = stats.cards.find((c) => c.key === "a|Unit");
      expect(
        stats.cards.length === 1 && a?.picks === 2 && a.scoreSum === 2 && a.drafters === 1,
        `statsFromPicks must drop forced picks and count drafters over the rest (${JSON.stringify(stats)})`,
      );
    }

    // Scores: first pick 1, forced last pick not a choice, pack size normalised.
    expect(pickScore(0, 12) === 1, "a first pick scores 1");
    expect(pickScore(11, 12) === null, "the forced last pick of a pack is not a choice");
    expect(pickScore(0, 1) === null, "a one-card pack is not a choice");
    expect(pickScore(12, 12) === null && pickScore(-1, 12) === null, "a pick outside the pack is ignored");
    expect(pickScore(1, 6) === pickScore(2, 11), "the same relative position scores the same at any pack size");
    expect(pickScore(10, 12)! > 0, "every voluntary pick scores above the forced one");

    // The prior, exactly, with no evidence or too few people.
    expect(blendQuality(undefined, 2.5) === 2.5, "no picks must give exactly the prior");
    const fewPeople = summarisePicks(hist([["a|Unit", 12, 0, 500]], [["a|Unit", enough - 1]])).get("a|Unit");
    expect(blendQuality(fewPeople, 1) === 1, "below the drafter floor a card rates as its rarity");
    const onlyForced = summarisePicks(hist([["a|Unit", 12, 11, 50]], [["a|Unit", 9]]));
    expect(!onlyForced.has("a|Unit"), "only forced picks must leave no evidence");

    // Shrinkage: more first picks move a common steadily up, never past 4.
    let last = 1;
    let monotone = true;
    for (const n of [1, 5, 20, 100, 1000, 100000]) {
      const q = blendQuality(summarisePicks(hist([["a|Unit", 12, 0, n]], [["a|Unit", 9]])).get("a|Unit"), 1);
      if (!(q > last) || q > 4) monotone = false;
      last = q;
    }
    expect(monotone, "more evidence must move a rating monotonically toward what it shows, within 1 to 4");
    const late = blendQuality(summarisePicks(hist([["a|Unit", 12, 10, 100000]], [["a|Unit", 9]])).get("a|Unit"), 4);
    expect(late >= 1 && late < 1.5, `a card always taken late must end near 1 (${fmt3(late)})`);

    // Row order and the split of one cell into several do not matter.
    const rows: [string, number, number, number][] = [
      ["a|Unit", 12, 0, 3], ["a|Unit", 12, 5, 4], ["a|Unit", 8, 2, 7], ["b|Spell", 12, 1, 9], ["a|Unit", 12, 0, 2],
    ];
    const ds: [string, number][] = [["a|Unit", 4], ["b|Spell", 5]];
    const forward = JSON.stringify([...summarisePicks(hist(rows, ds))].sort());
    const backward = JSON.stringify([...summarisePicks(hist([...rows].reverse(), [...ds].reverse()))].sort());
    expect(forward === backward, "the summary must not depend on row order");

    // Printings are one card: a "(Metal)" printing rates as the card it varies.
    const plain = fixtureCard({ id: "P-1", name: "Blind Monk", type: "Unit", domains: ["Calm"] });
    const metal = fixtureCard({ id: "P-1m", name: "Blind Monk (Metal)", type: "Unit", domains: ["Calm"] });
    const both = pickQuality(hist([[collapseIdentityKey(plain), 12, 0, 200]], [[collapseIdentityKey(plain), 9]]), rarityQuality);
    expect(both(plain) === both(metal) && both(plain) > rarityQuality(plain), "printings must share one pick rating");
    expect(pickQuality(hist([], []), rarityQuality)(plain) === rarityQuality(plain), "no data at all is the rarity rating");

    // End to end: commons the pick stats say people take first, the bots take
    // earlier than they do on rarity alone.
    const loved = realistic.main
      .map((e) => e.card)
      .filter((c) => c.rarity === "Common" && c.domains.length === 1)
      .slice(0, 40);
    const lovedIds = new Set(loved.map((c) => c.id));
    const stats = hist(
      loved.map((c) => [collapseIdentityKey(c), 12, 0, 120] as [string, number, number, number]),
      loved.map((c) => [collapseIdentityKey(c), 12] as [string, number]),
    );
    const withPicks = pickQuality(stats, rarityQuality);
    const meanPosition = (qualityOf: QualityOf) => {
      let sum = 0;
      let n = 0;
      for (let k = 0; k < 30; k++) {
        const seed = `pick-quality-${k}`;
        const dealt = generatePacks({ ...config, botVersion: 2 }, realistic, seed);
        if (!dealt.ok) throw new Error(dealt.error);
        let st = createDraft({ config: { ...config, botVersion: 2 }, packs: dealt.packs, seed, botInputs: frozenInputs(dealt.packs, qualityOf) });
        const human = createRng(seed, "human-choices");
        while (st.status === "active") {
          const r = applyPick(st, human.pick(st.packs[0])!.id);
          for (const p of r.picks) if (p.seat !== 0 && lovedIds.has(p.card.id)) { sum += p.pickNumber; n += 1; }
          st = r.state;
        }
      }
      return sum / Math.max(1, n);
    };
    const byRarity = meanPosition(rarityQuality);
    const byPicks = meanPosition(withPicks);
    console.log(`  pick data: favoured commons taken at pick ${fmt3(byRarity)} on rarity, ${fmt3(byPicks)} on picks`);
    expect(byPicks < byRarity - 1, `bots must take cards humans favour earlier (${fmt3(byRarity)} -> ${fmt3(byPicks)})`);
  }
}

console.log(
  `draft: ${config.seats} seats × ${config.packsPerPlayer} packs of ${config.packSize} ` +
    `(${mainSlotsPerPack(config)} main + ${config.legendOrBattlefieldSlots} L/B), ` +
    `${run.log.length} picks, pools of ${run.state.pools[0].length}`,
);
console.log(failures.length ? `\nFAILURES:\n - ${failures.join("\n - ")}` : "draft check passed");
process.exit(failures.length ? 1 : 0);
