"use client";

import { memo, useCallback, useState, type ReactNode } from "react";

import BackToTop from "@/components/back-to-top";
import { CARD_GRID_CLASS, CardDetail, CardTile } from "@/components/card-visuals";
import { useCubeView } from "@/components/cube-view-context";
import { useCardsPerRow } from "@/components/cards-per-row";
import { cardGrid, landscapeCardGrid } from "@/lib/ui";
import CubeTable from "@/components/cube-table";
import type { CubeCardRow } from "@/db/queries/cubes";
import type { CardPopularityView } from "@/lib/card-popularity";
import { countCopies, expandCopies } from "@/lib/cube-cards";
import { compareForDisplay } from "@/lib/domain-columns";
import type { CubeView } from "@/lib/cube-view";
import {
  CUBE_LIST_SECTIONS,
  CUBE_SECTION_LABELS,
  isLandscape,
  type CubeSection,
} from "@/lib/riftbound";

const rowKey = (card: CubeCardRow) => `${card.baseId}|${card.id}|${card.section}`;

/**
 * A cube's cards, grouped by section and rendered in the chosen view.
 *
 * Every copy is its own entry — a cube running three of a card shows three
 * entries rather than one wearing a "×3" — so each can be retargeted to a
 * different printing or section on its own.
 *
 * Shared by the owner's editor and the public page. The public page passes no
 * action props, which is what makes it read-only — there is no "is the viewer
 * the owner" flag inside here to get wrong.
 */
export default function CubeSections({
  cards,
  view: serverView,
  emptyMessage = "No cards yet.",
  detailFooter,
  sections = CUBE_LIST_SECTIONS,
  popularity = {},
}: {
  cards: CubeCardRow[];
  view: CubeView;
  emptyMessage?: string;
  /** How often each card here is cubed site-wide, keyed by printing id and
   *  built on the server. Absent for a card with nothing to say. */
  popularity?: Record<string, CardPopularityView>;
  /**
   * `retarget` follows the open card after an edit made from inside the modal.
   * Needed because an edit can leave the original row standing: switching one
   * of two copies to another printing keeps the old row, so resolving by key
   * alone would leave the modal showing the copy you did not touch.
   */
  detailFooter?: (
    card: CubeCardRow,
    retarget: (next: { id?: string; section?: CubeSection }) => void,
  ) => ReactNode;
  /** Which sections to render. Defaults to the cube itself, excluding the
   *  maybeboard, which has its own tab. */
  sections?: readonly CubeSection[];
}) {
  // Density comes from context, not a prop: the control that sets it lives in
  // the toolbar, several components away. Undefined outside a provider, which
  // is what keeps every other card grid on the responsive default.
  const perRow = useCardsPerRow();
  // The toolbar's choice when there is one (instant, see cube-view-context.tsx),
  // else the view the server resolved.
  const view = useCubeView()?.view ?? serverView;
  // Track the selection by key, not by row: after an edit the page revalidates
  // and hands us new row objects, and a held reference would show stale data.
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const close = useCallback(() => setSelectedKey(null), []);
  const open = useCallback((card: CubeCardRow) => setSelectedKey(rowKey(card)), []);

  /**
   * Resolves the open card against the current rows.
   *
   * Editing from inside the modal changes the very thing the key points at:
   * switching a printing changes the card id, moving a copy changes the
   * section. Matching on the exact row alone would make the modal vanish the
   * moment you used it, so it falls back to the same card in the same section,
   * then the same card anywhere, and only closes when the card is really gone.
   */
  const selected = (() => {
    if (!selectedKey) return null;
    const [baseId, , section] = selectedKey.split("|");
    return (
      cards.find((card) => rowKey(card) === selectedKey) ??
      cards.find((card) => card.baseId === baseId && card.section === section) ??
      cards.find((card) => card.baseId === baseId) ??
      null
    );
  })();

  if (cards.length === 0) {
    return (
      <p className="rounded-lg border border-dashed border-line p-10 text-center text-muted">
        {emptyMessage}
      </p>
    );
  }

  return (
    <>
      <SectionsBody
        cards={cards}
        view={view}
        perRow={perRow}
        sections={sections}
        onOpen={open}
      />

      {/* Image tiles make for a very long page; the text view is compact
          enough not to need it. */}
      {view === "visual" && <BackToTop />}

      {selected && (
        <CardDetail
          card={selected}
          onClose={close}
          popularity={popularity[selected.id]}
          footer={detailFooter?.(selected, (next) =>
            setSelectedKey(
              `${selected.baseId}|${next.id ?? selected.id}|${next.section ?? selected.section}`,
            ),
          )}
        />
      )}
    </>
  );
}

/**
 * The sections themselves, memoised apart from the selection.
 *
 * Opening a card's box sets state in `CubeSections`, and with the sections
 * rendered inline that re-rendered every tile in the cube (about 500 on a big
 * visual view) to draw one modal. Here they depend only on the rows, the view,
 * the density and a stable `onOpen`, so opening and closing the box leaves
 * them alone.
 */
const SectionsBody = memo(function SectionsBody({
  cards,
  view,
  perRow,
  sections,
  onOpen,
}: {
  cards: CubeCardRow[];
  view: CubeView;
  perRow: ReturnType<typeof useCardsPerRow>;
  sections: readonly CubeSection[];
  onOpen: (card: CubeCardRow) => void;
}) {
  // The first screen of tiles, counted across sections in render order, loads
  // at once and ahead of the rest (see CardArt's `priority`). A local counter,
  // so every render starts again from zero.
  let firstScreen = 12;

  const bySection = new Map<CubeSection, CubeCardRow[]>();
  for (const section of sections) bySection.set(section, []);
  for (const card of cards) bySection.get(card.section)?.push(card);

  return (
    <div className="space-y-8">
        {sections.map((section) => {
          const inSection = bySection.get(section) ?? [];
          if (inSection.length === 0) return null;
          // Decided by the cards, not the section name: a battlefield filed in
          // Main or the maybeboard sits among portrait cards and stays turned,
          // while a Battlefields section that is all battlefields shows them as
          // printed on a grid sized for landscape tiles.
          const allLandscape = inSection.every((card) => isLandscape(card.type));
          const grid = allLandscape ? landscapeCardGrid : cardGrid;
          return (
            <section
              key={section}
              // A long visual view skips layout and paint for sections far
              // off screen until they scroll near; `auto` remembers each
              // section's real height once drawn, so the scrollbar settles.
              style={
                view === "visual"
                  ? { contentVisibility: "auto", containIntrinsicSize: "auto 1200px" }
                  : undefined
              }
            >
              <h3 className="mb-3 text-sm font-semibold uppercase tracking-wide text-subtle">
                {CUBE_SECTION_LABELS[section]}
                <span className="ml-2 font-normal tabular-nums">
                  {countCopies(inSection)}
                </span>
              </h3>
              {view === "text" ? (
                <CubeTable
                  cards={inSection}
                  onSelect={onOpen}
                  // Only main mixes card types; the rest are single-type.
                  groupByType={section === "main"}
                />
              ) : (
                <ul
                  className={
                    perRow ? grid[perRow] : allLandscape ? landscapeCardGrid.auto : CARD_GRID_CLASS
                  }
                >
                  {/* Domain, then cost, with the costless cards kept together
                      at the end — see compareForDisplay. Sorted here rather
                      than in the query so both views order from one rule.

                      Tiles are image only, with no controls underneath: the art
                      says what a card is faster than a caption does, and the
                      per-copy controls live in the detail modal one click away.
                      That is also what lets ten fit on a row and stay legible. */}
                  {expandCopies([...inSection].sort(compareForDisplay)).map((copy) => (
                    <CardTile
                      key={copy.key}
                      card={copy.card}
                      bare
                      printedShape={allLandscape}
                      showPrintingCount={false}
                      wide={perRow !== undefined && perRow <= 4}
                      priority={firstScreen-- > 0}
                      onOpen={() => onOpen(copy.card)}
                    />
                  ))}
                </ul>
              )}
            </section>
          );
        })}
      </div>
  );
});
