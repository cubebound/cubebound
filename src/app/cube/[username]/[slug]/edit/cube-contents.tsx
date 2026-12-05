"use client";

import { useOptimistic, useState, useTransition } from "react";

import {
  adjustQuantityAction,
  moveCardAction,
  removeCardAction,
  swapPrintingAction,
} from "@/app/cube/actions";
import CubeSections from "@/components/cube-sections";
import type { CardPrinting } from "@/db/queries/cards";
import type { CubeCardRow } from "@/db/queries/cubes";
import { callAction } from "@/lib/call-action";
import type { CardPopularityView } from "@/lib/card-popularity";
import type { CubeView } from "@/lib/cube-view";
import {
  CUBE_SECTIONS,
  CUBE_SECTION_LABELS,
  sectionAllowsType,
  type CubeSection,
} from "@/lib/riftbound";

const rowKey = (card: CubeCardRow) => `${card.id}:${card.section}`;

/**
 * A change the list can show before the server confirms it.
 *
 * Moving and removing are fully determined by the row already on screen, so
 * they apply on the click and settle onto the revalidated rows when the action
 * returns; a refused or dropped request rolls back on its own, because an
 * optimistic value only lives as long as its transition. Switching printing is
 * deliberately not here: the new printing's name and art are not on the client,
 * so showing it early would mean the old art under the new id.
 */
type PendingEdit =
  | { kind: "remove"; card: CubeCardRow; all: boolean }
  | { kind: "move"; card: CubeCardRow; to: CubeSection };

function applyEdit(rows: CubeCardRow[], edit: PendingEdit): CubeCardRow[] {
  const key = rowKey(edit.card);
  const take = edit.kind === "remove" && edit.all ? edit.card.quantity : 1;
  const next = rows
    .map((row) => (rowKey(row) === key ? { ...row, quantity: row.quantity - take } : row))
    .filter((row) => row.quantity > 0);
  if (edit.kind === "remove") return next;
  const targetKey = `${edit.card.id}:${edit.to}`;
  return next.some((row) => rowKey(row) === targetKey)
    ? next.map((row) => (rowKey(row) === targetKey ? { ...row, quantity: row.quantity + 1 } : row))
    : [...next, { ...edit.card, section: edit.to, quantity: 1 }];
}

const selectClass =
  "h-7 min-w-0 rounded-md border border-line bg-sunken px-1 text-[11px] text-muted " +
  "disabled:opacity-60";

export default function CubeContents({
  cubeId,
  cards,
  view,
  printingsByBase,
  sections,
  emptyMessage,
  popularity,
}: {
  cubeId: string;
  cards: CubeCardRow[];
  view: CubeView;
  /** Which sections to render; defaults to the cube's own. The maybeboard tab
   *  passes just itself so the same controls work there. */
  sections?: readonly CubeSection[];
  emptyMessage?: string;
  /** Every printing of each card in the cube, for the per-copy switcher. */
  /** Two columns per printing, not a whole card row — the dropdown renders the
   *  id and marks the base one. See `CardPrinting`. */
  printingsByBase: Record<string, CardPrinting[]>;
  /** Passed straight through to the detail modal; built on the server. */
  popularity?: Record<string, CardPopularityView>;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [shown, addPending] = useOptimistic(cards, applyEdit);
  const [, startTransition] = useTransition();

  /** Shows the edit now and runs the action behind it; see `PendingEdit`. */
  function runOptimistic(edit: PendingEdit, work: () => Promise<{ error?: string }>) {
    setError(null);
    startTransition(async () => {
      addPending(edit);
      await callAction(work, setError);
    });
  }

  async function run(card: CubeCardRow, work: () => Promise<{ error?: string }>) {
    setBusy(rowKey(card));
    setError(null);
    const result = await callAction(work, setError);
    setBusy(null);
    return result !== null;
  }

  /** Every control here acts on ONE copy, matching what the list shows. */
  const removeCopy = (card: CubeCardRow) =>
    runOptimistic({ kind: "remove", card, all: false }, () =>
      adjustQuantityAction(cubeId, card.id, card.section, -1),
    );

  const removeAll = (card: CubeCardRow) =>
    runOptimistic({ kind: "remove", card, all: true }, () =>
      removeCardAction(cubeId, card.id, card.section),
    );

  const moveCopy = (card: CubeCardRow, to: CubeSection) =>
    runOptimistic({ kind: "move", card, to }, () =>
      moveCardAction(cubeId, card.id, card.section, to),
    );

  const switchPrinting = (card: CubeCardRow, toCardId: string) =>
    run(card, () => swapPrintingAction(cubeId, card.id, toCardId, card.section));

  const sectionSelect = (
    card: CubeCardRow,
    className: string,
    onMoved?: (to: CubeSection) => void,
  ) => (
    <select
      aria-label={`Section for ${card.name}`}
      value={card.section}
      disabled={busy === rowKey(card)}
      onChange={(event) => {
        const to = event.target.value as CubeSection;
        // The modal follows the copy at once. If the move is refused the row
        // springs back and CubeSections' fallback finds the card where it was.
        moveCopy(card, to);
        onMoved?.(to);
      }}
      className={className}
    >
      {/* No Main for a legend, rune or battlefield. The copy's own section stays
          listed so a row filed before that rule still shows where it is. */}
      {CUBE_SECTIONS.filter(
        (value) => value === card.section || sectionAllowsType(value, card.type),
      ).map((value) => (
        <option key={value} value={value}>
          {CUBE_SECTION_LABELS[value]}
        </option>
      ))}
    </select>
  );

  const printingControl = (
    card: CubeCardRow,
    className: string,
    onSwitched?: (toCardId: string) => void,
  ) => {
    const printings = printingsByBase[card.baseId] ?? [];
    // A static label when there's nothing to choose between, so every tile
    // keeps the same height and the controls stay in line.
    if (printings.length < 2) {
      return (
        <span
          className="flex h-7 items-center justify-center truncate text-[11px] text-subtle"
          title={`Printing ${card.id}`}
        >
          {card.id}
        </span>
      );
    }
    return (
      <select
        aria-label={`Printing for ${card.name}`}
        value={card.id}
        disabled={busy === rowKey(card)}
        onChange={async (event) => {
          const to = event.target.value;
          if (await switchPrinting(card, to)) onSwitched?.(to);
        }}
        className={className}
      >
        {printings.map((printing) => (
          <option key={printing.id} value={printing.id}>
            {printing.id}
            {printing.id === printing.baseId ? " (base)" : ""}
          </option>
        ))}
      </select>
    );
  };

  return (
    <>
      {error && (
        <p role="alert" className="mb-3 text-sm text-red-600 dark:text-red-400">
          {error}
        </p>
      )}

      <CubeSections
        cards={shown}
        view={view}
        {...(sections ? { sections } : {})}
        {...(popularity ? { popularity } : {})}
        emptyMessage={emptyMessage ?? "No cards yet. Press Edit to start adding cards."}
        detailFooter={(card, retarget) => (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <label className="text-xs uppercase tracking-wide text-subtle">Section</label>
              {sectionSelect(card, `${selectClass} h-9 px-2 text-sm`, (section) =>
                retarget({ section }),
              )}
              {(printingsByBase[card.baseId]?.length ?? 0) > 1 && (
                <>
                  <label className="text-xs uppercase tracking-wide text-subtle">
                    Printing
                  </label>
                  {printingControl(card, `${selectClass} h-9 px-2 text-sm`, (id) =>
                    retarget({ id }),
                  )}
                </>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={busy === rowKey(card)}
                onClick={() => removeCopy(card)}
                className="h-9 rounded-md border border-line px-4 text-sm font-medium text-muted hover:border-red-400 hover:text-red-600 disabled:opacity-60 dark:hover:border-red-500 dark:hover:text-red-400"
              >
                Remove this copy
              </button>
              {card.quantity > 1 && (
                <button
                  type="button"
                  disabled={busy === rowKey(card)}
                  onClick={() => removeAll(card)}
                  className="h-9 rounded-md border border-line px-4 text-sm text-muted hover:border-red-400 hover:text-red-600 disabled:opacity-60 dark:hover:border-red-500 dark:hover:text-red-400"
                >
                  Remove all {card.quantity}
                </button>
              )}
            </div>
          </div>
        )}
      />
    </>
  );
}
