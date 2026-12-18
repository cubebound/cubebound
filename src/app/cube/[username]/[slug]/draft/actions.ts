"use server";

import { refresh } from "next/cache";

import {
  getCubeById,
} from "@/db/queries/cubes";
import {
  createDraftRow,
  deleteDraft,
  getDraft,
  getDraftPools,
  markDraftComplete,
  recordPicks,
  setPickBoard,
} from "@/db/queries/drafts";
import { getPickStats } from "@/db/queries/discovery";
import type { Cube, Draft, User } from "@/db/schema";
import { getCurrentUser } from "@/lib/auth";
import { canUseCube, suspensionError } from "@/lib/cube-access";
import { buildBotInputs, rarityQuality } from "@/lib/draft/bot-inputs";
import {
  BOT_INPUTS_KEY,
  CURRENT_BOT_VERSION,
  readDraftConfig,
  validateDraftConfig,
} from "@/lib/draft/config";
import { applyPick } from "@/lib/draft/engine";
import { generatePacks } from "@/lib/draft/packs";
import { pickQuality } from "@/lib/draft/pick-quality";

import { restoreDraftState } from "./state";

export interface DraftActionState {
  error?: string;
}

/**
 * Drafting is gated on **viewing**, not owning.
 *
 * Anyone who can open a cube can draft it — that is the point of sharing one —
 * so this deliberately is not `requireOwnedCube`. Sign-in is still required
 * because a draft is persisted to survive a refresh and the row has to belong
 * to somebody. Non-viewers get "not found" rather than "forbidden", the same
 * convention the cube mutations use, so private cube ids can't be probed.
 */
async function requireDraftableCube(
  cubeId: string,
): Promise<{ cube: Cube; profile: User } | { error: string }> {
  const current = await getCurrentUser();
  if (!current?.profile) return { error: "Sign in to draft this cube." };
  const suspended = suspensionError(current.profile);
  if (suspended) return suspended;
  if (typeof cubeId !== "string" || cubeId.length === 0) return { error: "Cube not found." };

  const cube = await getCubeById(cubeId);
  // A moderated cube cannot be drafted, by anyone, owner included.
  if (!canUseCube(cube, current.profile.id)) return { error: "Cube not found." };
  return { cube, profile: current.profile };
}

/**
 * A draft belongs to whoever is sitting in it.
 *
 * Separate from `requireDraftableCube`: a cube being public does not make
 * someone else's draft yours to pick in.
 */
async function requireOwnDraft(
  draftId: string,
): Promise<{ draft: Draft; profile: User } | { error: string }> {
  const current = await getCurrentUser();
  if (!current?.profile) return { error: "Sign in to continue this draft." };

  const draft = await getDraft(draftId);
  if (!draft || draft.drafterId !== current.profile.id) return { error: "Draft not found." };
  return { draft, profile: current.profile };
}

/**
 * Deals a fresh draft of a cube.
 *
 * The config arrives from a browser, so it is **re-validated and rebuilt here**
 * rather than trusted: only the known fields are read, each is coerced to a
 * whole number, and `validateDraftConfig` decides. The form is a convenience;
 * this is the rule.
 */
export async function startDraftAction(
  cubeId: string,
  returnPath: string,
  requested?: unknown,
): Promise<DraftActionState & { draftId?: string }> {
  const allowed = await requireDraftableCube(cubeId);
  if ("error" in allowed) return { error: allowed.error };

  const config = readDraftConfig(requested);
  const problems = validateDraftConfig(config);
  if (problems.length > 0) return { error: problems[0].message };

  // The pick stats is read here and nowhere per pick: the draft freezes
  // the quality it yields, so this is the only moment it matters. Null (the
  // read failed with nothing cached) rates by rarity alone rather than
  // refusing to start a draft over a statistic.
  const [pools, stats] = await Promise.all([
    getDraftPools(allowed.cube.id),
    getPickStats(),
  ]);
  const seed = crypto.randomUUID();
  const generated = generatePacks(config, pools, seed);
  if (!generated.ok) return { error: generated.error };

  const draft = await createDraftRow({
    cubeId: allowed.cube.id,
    drafterId: allowed.profile.id,
    seed,
    // Snapshotted so a cube edited mid-draft — or different settings next
    // time — cannot change what was dealt. The bot version is stamped here,
    // by the server, so the draft replays with the bot it was dealt against,
    // and what those bots know about each card is frozen beside it, so a sync
    // cannot change a bot pick after the fact.
    config: {
      ...config,
      botVersion: CURRENT_BOT_VERSION,
      [BOT_INPUTS_KEY]: buildBotInputs(
        generated.packs,
        stats ? pickQuality(stats, rarityQuality) : rarityQuality,
      ),
    },
    packs: generated.packs.map((round) => round.map((pack) => pack.map((c) => c.id))),
    seats: config.seats,
    humanSeat: 0,
  });

  refresh();
  return { draftId: draft.id };
}


/** Takes one card for the human seat, then resolves every bot and passes. */
export async function makePickAction(
  draftId: string,
  cardId: string,
  // Unused since refresh() replaced revalidatePath(returnPath) in item 6p; kept
  // so the callers' signatures stay put.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  returnPath: string,
): Promise<DraftActionState> {
  const owned = await requireOwnDraft(draftId);
  if ("error" in owned) return { error: owned.error };
  if (owned.draft.status === "complete") return { error: "This draft is already finished." };

  const restored = await restoreDraftState(owned.draft);
  if ("error" in restored) return { error: restored.error };

  let next;
  try {
    next = applyPick(restored.state, cardId);
  } catch (error) {
    return { error: error instanceof Error ? error.message : "That pick isn't available." };
  }

  await recordPicks(
    owned.draft.id,
    next.picks.map((pick) => ({
      round: pick.round,
      pickNumber: pick.pickNumber,
      seat: pick.seat,
      cardId: pick.card.id,
    })),
  );
  if (next.state.status === "complete") await markDraftComplete(owned.draft.id);

  refresh();
  return {};
}

/** Moves one drafted card between the main board and the sideboard. */
export async function setCardBoardAction(
  draftId: string,
  round: number,
  pickNumber: number,
  board: "main" | "side",
  // Unused since refresh() replaced revalidatePath(returnPath) in item 6p; kept
  // so the callers' signatures stay put.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  returnPath: string,
): Promise<DraftActionState> {
  const owned = await requireOwnDraft(draftId);
  if ("error" in owned) return { error: owned.error };
  if (board !== "main" && board !== "side") return { error: "Unknown board." };

  await setPickBoard(owned.draft.id, owned.draft.humanSeat, round, pickNumber, board);
  refresh();
  return {};
}

/** Deletes one of the caller's own drafts, and its picks with it. */
export async function deleteDraftAction(draftId: string): Promise<DraftActionState> {
  const owned = await requireOwnDraft(draftId);
  if ("error" in owned) return { error: owned.error };

  await deleteDraft(owned.draft.id, owned.profile.id);
  refresh();
  return {};
}

