"use client";

import { useCallback, useState } from "react";

import AddToCube from "@/components/add-to-cube";
import { CARD_GRID_CLASS, CardDetail, CardTile } from "@/components/card-visuals";
import type { BrowseCard } from "@/db/queries/cards";
import type { CardPopularityView } from "@/lib/card-popularity";

const FIRST_SCREEN_TILES = 12;

export default function CardGrid({
  cards,
  popularity = {},
  signedIn,
}: {
  cards: BrowseCard[];
  /** Whether the detail box offers Add, decided on the server. */
  signedIn: boolean;
  /**
   * Keyed by printing id, built on the server for the cards on this page only.
   * A card with nothing to say is simply absent, so the lookup reads as the
   * optional prop it feeds.
   */
  popularity?: Record<string, CardPopularityView>;
}) {
  const [selected, setSelected] = useState<BrowseCard | null>(null);
  const close = useCallback(() => setSelected(null), []);

  return (
    <>
      <ul className={CARD_GRID_CLASS}>
        {cards.map((card, index) => (
          <CardTile
            key={card.id}
            card={card}
            onOpen={() => setSelected(card)}
            // Two rows at the widest layout: the first screen, and no more.
            priority={index < FIRST_SCREEN_TILES}
          />
        ))}
      </ul>
      {selected && (
        <CardDetail
          card={selected}
          onClose={close}
          popularity={popularity[selected.id]}
          footer={<AddToCube key={selected.id} cardId={selected.id} signedIn={signedIn} />}
        />
      )}
    </>
  );
}
