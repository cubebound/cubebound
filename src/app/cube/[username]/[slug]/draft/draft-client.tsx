"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useOptimistic, useState, useTransition } from "react";

import CardArt from "@/components/card-art";
import { cardThumb } from "@/lib/card-images";
import { domainDot } from "@/lib/domain-columns";
import {
  DEFAULT_DRAFT_CONFIG,
  validateDraftConfig,
  type DraftConfig,
} from "@/lib/draft/config";
import { callAction } from "@/lib/call-action";
import { aspectRatio } from "@/lib/riftbound";

import {
  makePickAction,
  setCardBoardAction,
  startDraftAction,
  type DraftActionState,
} from "./actions";
import DraftSettings, { type PoolCounts } from "@/components/draft-settings";
import { KOFI_URL } from "@/lib/support";
import { btn, cardTab, link } from "@/lib/ui";
import DeckExport from "./deck-export";
import CrackAPack from "./crack-a-pack";
import DraftmancerExport from "./draftmancer-export";
import PoolPiles, { type PoolCard } from "./pool-piles";

export interface DraftTile {
  id: string;
  name: string;
  type: string;
  domains: string[];
  imageThumb: string | null;
  energyCost: number | null;
}

/**
 * Runs a server action without letting a failure strand the UI.
 *
 * A rejected action inside `startTransition` — a stopped dev server, a dropped
 * connection, a sleeping laptop — leaves `isPending` true forever, which
 * disables every card and shows "Bots picking…" with no way back. Draft state
 * is persisted server-side, so the honest recovery is to say so and let the
 * page be reloaded. The mechanics, redirects included, are `callAction`'s.
 */
function runAction<T extends { error?: string }>(
  call: () => Promise<T>,
  onError: (message: string) => void,
): Promise<T | null> {
  return callAction(call, onError, {
    lost: "Lost contact with the server. Your draft is saved. Reload the page to pick up where you left off.",
    updated:
      "cubebound.gg was updated while this draft was open. Your draft is saved. Reload the page to pick up where you left off.",
  });
}

/**
 * Start screen: everything you can do with this cube's pack template.
 *
 * Three tabs over **one** settings form. Drafting against our bots, exporting to
 * Draftmancer and drawing a pack as an image all start from the same question —
 * what goes in a pack — and a legend slot means the same thing in all three, so
 * the template is configured once above the tabs and each tab carries only its
 * own action. Separate screens would have meant three copies of that form and,
 * before long, three answers to what a reserved slot is.
 *
 * The tab is **client state, not a URL parameter**, unlike the tabs on the cube
 * page. Those select what to read and are worth linking to; this one sits over
 * a form you have just filled in, and a round trip to a dynamic route would
 * throw the settings away to change a heading.
 */
export function StartDraft({
  cubeId,
  returnPath,
  exportPath,
  imagePath,
  pools,
  signedIn,
}: {
  cubeId: string;
  returnPath: string;
  /** The cube's `draftmancer.txt` route, for the export tab. */
  exportPath: string;
  /** The cube's `pack.png` route, for the crack-a-pack tab. */
  imagePath: string;
  pools: PoolCounts;
  /** Signed out, only the Draftmancer export works: that file is assembled from
   *  rows we already hold. The bots tab needs an owner for a draft it persists,
   *  and Crack-A-Pack needs one because it renders server-side and is the most
   *  expensive thing here. Each says so in place of its button rather than
   *  replacing the screen, so the tab that works stays reachable. The server
   *  refuses either way — this only decides what is offered. */
  signedIn: boolean;
}) {
  const router = useRouter();
  const [state, setState] = useState<DraftActionState>({});
  const [pending, startTransition] = useTransition();
  const [config, setConfig] = useState<DraftConfig>(DEFAULT_DRAFT_CONFIG);
  // Draftmancer leads, and is the default. Drafting a cube with other people is
  // the thing people want; the bots are what we can offer on our own, and
  // milestone A calls them deliberately dumb. Whichever tab is first should be
  // the one that opens, or the highlighted tab is the second one.
  const [tab, setTab] = useState<"bots" | "draftmancer" | "pack">("draftmancer");

  // The settings panel computes this too, but the button needs its own answer:
  // an incoherent config must not be submittable at all. Pool sufficiency is
  // deliberately *not* checked here — a shortfall in a reserved section is a
  // warning that falls back to main, and the server re-derives the blocking
  // case with the real pool anyway.
  const problems = validateDraftConfig(config);

  const tabButton = (value: typeof tab, label: string, hint: string) => (
    <button
      type="button"
      onClick={() => setTab(value)}
      aria-pressed={tab === value}
      className={tab === value ? cardTab.active : cardTab.inactive}
    >
      <span className="block font-medium">{label}</span>
      <span
        className={`block text-xs ${
          tab === value ? "text-accent/75" : "text-subtle"
        }`}
      >
        {hint}
      </span>
    </button>
  );

  return (
    <div className="max-w-2xl space-y-4">
      {/* Three tabs wrap to two rows below `sm` rather than scrolling sideways,
          which is the rule the cube page's tab row already follows. */}
      <div className="flex flex-wrap gap-2">
        {tabButton("draftmancer", "Export to Draftmancer", "Draft with other people")}
        {tabButton("bots", "Draft against bots", "Solo, here, right now")}
        {tabButton("pack", "Crack-A-Pack", "Generate a P1P1 to share")}
      </div>

      {/* The fields used to be introduced by a paragraph here, because Players
          and Packs each mean different things per tab. It was read once and then
          forgotten while the eye was on the fields, so each qualification now
          rides on the field it qualifies and `mode` carries which tab is open. */}
      <DraftSettings pools={pools} mode={tab} onChange={setConfig} />

      {tab === "pack" ? (
        <CrackAPack
          imagePath={imagePath}
          config={config}
          disabled={problems.length > 0}
          signedIn={signedIn}
        />
      ) : tab === "draftmancer" ? (
        <DraftmancerExport
          exportPath={exportPath}
          config={config}
          disabled={problems.length > 0}
        />
      ) : !signedIn ? (
        <SignInToDraft />
      ) : (
        <BotDraftAction
          pending={pending}
          disabled={pending || problems.length > 0}
          error={state.error}
          onStart={() =>
            startTransition(async () => {
              setState({});
              const result = await runAction(
                () => startDraftAction(cubeId, returnPath, config),
                (message) => setState({ error: message }),
              );
              // Navigate explicitly. This screen used to rely on the action's
              // revalidate to re-render the page into the pick screen, which
              // worked only while it rendered on `!draft` alone — with `?new=1`
              // still in the URL the page just renders these settings again, so
              // a successful start looked like nothing happening and a second
              // click dealt a second draft. Opening the new draft by id also
              // beats trusting "latest".
              if (result?.draftId) {
                // A new id is a new URL, which the push renders fresh; a
                // refresh on top rendered the page a second time.
                router.push(`${returnPath}?draft=${result.draftId}`);
              }
            })
          }
        />
      )}
    </div>
  );
}

/**
 * The bots tab for a signed-out visitor.
 *
 * It sits where the button would be rather than replacing the screen, so the
 * export tab beside it stays usable — the point of the change is that a
 * stranger can leave with a cube file without an account. The reason is stated
 * plainly because "saves your progress" is *why* this one needs an account
 * while the export does not.
 */
function SignInToDraft() {
  return (
    <p className="text-sm text-muted">
      Solo drafting saves your progress as you go, so it needs an account.{" "}
      <Link href="/login" className="font-medium underline underline-offset-2">
        Sign in
      </Link>{" "}
      to draft this cube. You don&rsquo;t need to own it.
    </p>
  );
}

/**
 * The bots tab's action: one button, what pressing it gets you, and whatever
 * went wrong.
 *
 * The line under the button was part of the paragraph that used to introduce the
 * form. It describes the *action* rather than any field, so it belongs here; the
 * signed-out branch says the same thing in its own words, and the two never
 * render together.
 */
function BotDraftAction({
  pending,
  disabled,
  error,
  onStart,
}: {
  pending: boolean;
  disabled: boolean;
  error?: string;
  onStart: () => void;
}) {
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          disabled={disabled}
          onClick={onStart}
          className={btn.primary}
        >
          {pending ? "Dealing…" : "Start draft"}
        </button>
        <span className="text-sm text-subtle">
          Saved as you pick, so you can leave and come back to it.
        </span>
      </div>

      {error && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
    </div>
  );
}

function CardButton({
  card,
  onPick,
  disabled,
}: {
  card: DraftTile;
  onPick: () => void;
  disabled: boolean;
}) {
  // Art comes straight from the source CDN; a blank tile in a pack you are
  // choosing from is the worst place for a slow or missing image, which is why
  // CardArt retries before settling on the name.
  return (
    <li>
      <button
        type="button"
        onClick={onPick}
        disabled={disabled}
        title={`Pick ${card.name}`}
        className="group block w-full text-left disabled:opacity-50"
      >
        <div
          className="relative overflow-hidden rounded-lg bg-sunken ring-1 ring-black/10 transition group-hover:ring-2 group-hover:ring-ink dark:ring-white/15"
          style={{ aspectRatio: aspectRatio(card.type) }}
        >
          <CardArt
            src={cardThumb(card.imageThumb)}
            name={card.name}
            // A pack is one screen of cards you are about to choose between.
            priority
            className="object-contain"
          />
        </div>
        <p className="mt-1 flex items-center gap-1.5 text-xs">
          <span
            className="size-2.5 shrink-0 rounded-full ring-1 ring-black/10 dark:ring-white/15"
            style={{ background: domainDot(card.domains) }}
          />
          <span className="truncate">{card.name}</span>
          {card.energyCost !== null && (
            <span className="ml-auto tabular-nums text-subtle">{card.energyCost}</span>
          )}
        </p>
      </button>
    </li>
  );
}

/**
 * A change to the pool the screen can show before the server confirms it.
 *
 * A pick lands in the pool on the click; the next pack still has to come from
 * the server, because it depends on what the bots took from packs this client
 * never sees, so the pack itself stays dimmed under "Bots picking…". A board
 * move is fully known here and shows at once. Either rolls back on its own if
 * the action is refused or the request is dropped, since an optimistic value
 * lives only as long as its transition.
 */
type PoolEdit =
  | { kind: "pick"; card: PoolCard }
  | { kind: "board"; card: PoolCard; board: "main" | "side" };

function applyPoolEdit(pool: PoolCard[], edit: PoolEdit): PoolCard[] {
  if (edit.kind === "pick") return [...pool, edit.card];
  return pool.map((card) =>
    card.round === edit.card.round && card.pickNumber === edit.card.pickNumber
      ? { ...card, board: edit.board }
      : card,
  );
}

/** The pool with board moves applied on the click, shared by both screens. */
function useOptimisticPool(
  pool: PoolCard[],
  draftId: string,
  returnPath: string,
  setError: (message: string | null) => void,
) {
  const [shown, addEdit] = useOptimistic(pool, applyPoolEdit);
  const [, startMove] = useTransition();
  const move = (card: PoolCard, board: "main" | "side") => {
    setError(null);
    startMove(async () => {
      addEdit({ kind: "board", card, board });
      await runAction(
        () => setCardBoardAction(draftId, card.round, card.pickNumber, board, returnPath),
        setError,
      );
    });
  };
  return { shown, addEdit, move };
}

/** Pick screen: the pack on top, the pool laid out as a curve beneath it. */
export function PickScreen({
  draftId,
  returnPath,
  pack,
  pool,
  round,
  pickNumber,
  totalRounds,
  packSize,
}: {
  draftId: string;
  returnPath: string;
  pack: DraftTile[];
  pool: PoolCard[];
  round: number;
  pickNumber: number;
  totalRounds: number;
  packSize: number;
}) {
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const { shown, addEdit, move } = useOptimisticPool(pool, draftId, returnPath, setError);

  return (
    <div className="space-y-8">
      <div>
        <p className="mb-3 text-sm text-muted">
          Pack <span className="font-medium tabular-nums">{round + 1}</span> of{" "}
          <span className="tabular-nums">{totalRounds}</span> · pick{" "}
          <span className="font-medium tabular-nums">{pickNumber + 1}</span> of{" "}
          <span className="tabular-nums">{packSize}</span>
          {pending && <span className="ml-2 text-subtle">Bots picking…</span>}
        </p>

        {error && (
          <p role="alert" className="mb-3 text-sm text-red-600 dark:text-red-400">
            {error}
          </p>
        )}

        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
          {pack.map((card, index) => (
            <CardButton
              key={`${card.id}-${index}`}
              card={card}
              disabled={pending}
              onPick={() =>
                startTransition(async () => {
                  setError(null);
                  // The champion completes a legend's name only on export,
                  // and the server's pool replaces this entry a moment later.
                  addEdit({
                    kind: "pick",
                    card: { ...card, champion: null, round, pickNumber, board: "main" },
                  });
                  await runAction(
                    () => makePickAction(draftId, card.id, returnPath),
                    setError,
                  );
                })
              }
            />
          ))}
        </ul>
      </div>

      {/* No export here: mid-draft the pool is a few picks, not a deck, and
          offering to send it to a builder invites confusion about what is
          finished. The end screen has it. */}
      <PoolPiles cards={shown} onMove={move} />
    </div>
  );
}

/**
 * End screen: the finished pool, still sortable.
 *
 * There is no "save as cube" any more. It predated `/drafts`, when a finished
 * draft became unreachable the moment a newer one started and flattening it
 * into a cube was the only way to keep it. Drafts are now kept as drafts —
 * with their packs, their pick order and the main/side split, none of which
 * survives being turned into a cube — so the button copied a pool into a
 * second place for no gain and left people with cubes they did not mean to
 * make. Cloning a cube is still how you get an editable copy of a *cube*.
 */
export function EndScreen({
  draftId,
  returnPath,
  pool,
}: {
  draftId: string;
  returnPath: string;
  pool: PoolCard[];
}) {
  const [error, setError] = useState<string | null>(null);
  const { shown, move } = useOptimisticPool(pool, draftId, returnPath, setError);

  return (
    <div className="space-y-6">
      <p className="text-sm text-muted">
        This draft is saved. Sort your pool between main and sideboard here. It
        keeps, and you can reopen it any time from{" "}
        <Link href="/drafts" className="underline underline-offset-2">
          your drafts
        </Link>
        .
      </p>

      {error && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {error}
        </p>
      )}

      <DeckExport pool={shown} />

      {/* The one place the site mentions tips outside the footer and account
          menu: right after a draft is finished, which is when someone has
          just got something out of it. One quiet line, below the export rather
          than above the pool, so it never sits between a drafter and a task. */}
      <p className="text-sm text-subtle">
        cubebound.gg is free and run by one fan. If you enjoyed this draft, you
        can help cover hosting on{" "}
        <a href={KOFI_URL} target="_blank" rel="noreferrer noopener" className={link}>
          Ko-fi
        </a>
        .
      </p>

      <PoolPiles cards={shown} onMove={move} />
    </div>
  );
}
