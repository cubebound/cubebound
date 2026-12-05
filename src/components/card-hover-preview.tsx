"use client";

import { useState, useSyncExternalStore } from "react";

import { cardThumb } from "@/lib/card-images";
import { aspectRatio, isLandscape } from "@/lib/riftbound";

export interface PreviewCard {
  id: string;
  name: string;
  type: string;
  imageThumb: string | null;
  imageFull: string | null;
}

export interface PreviewTarget {
  card: PreviewCard;
  x: number;
  y: number;
}

const WIDTH = 240;
const GAP = 16;

/**
 * Floating card art for a text row.
 *
 * The list view trades pictures for density, which is the point of it — but
 * "which card is that" then costs a click into the modal. A preview on hover
 * gives the picture back without giving up the density.
 *
 * Positioned `fixed` rather than absolute: the piles and columns it hovers over
 * have their own overflow and stacking contexts, and an absolutely positioned
 * preview gets clipped by them.
 *
 * **The position lives in a store, not in the caller's state.** It changes on
 * every mouse move, and held as state in the list that renders the rows it
 * re-rendered that whole list per pixel: the cube table regrouped every column
 * and rebuilt every row of a 500-card Main to move one floating image, and the
 * preview lagged behind the cursor. Now only `CardHoverPreview` subscribes, so
 * a move re-renders the preview and nothing else.
 *
 * `show`, `showAt` and `hide` are stable for the caller's lifetime, so a
 * caller can put `hide` in an effect's dependencies. A list that vanishes
 * under the cursor (picked from, or closed by Escape) never fires
 * `mouseleave` on the row it removed, so the preview would hang there until
 * some other hover replaced it; clearing it on unmount is the fix.
 */
export function useCardPreview() {
  const [preview] = useState(() => {
    let target: PreviewTarget | null = null;
    const listeners = new Set<() => void>();
    const set = (next: PreviewTarget | null) => {
      target = next;
      for (const listener of listeners) listener();
    };
    return {
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      get: () => target,
      show: (card: PreviewCard, event: { clientX: number; clientY: number }) =>
        set({ card, x: event.clientX, y: event.clientY }),
      /** For keyboard focus, which has no cursor: anchor to the element instead. */
      showAt: (card: PreviewCard, element: HTMLElement) => {
        const rect = element.getBoundingClientRect();
        set({ card, x: rect.right, y: rect.top + rect.height / 2 });
      },
      hide: () => {
        if (target) set(null);
      },
    };
  });
  return preview;
}

const noTarget = () => null;

export default function CardHoverPreview({
  preview,
}: {
  preview: ReturnType<typeof useCardPreview>;
}) {
  const target = useSyncExternalStore(preview.subscribe, preview.get, noTarget);
  if (!target) return null;

  const { card, x, y } = target;
  const height = isLandscape(card.type) ? (WIDTH * 5) / 7 : (WIDTH * 7) / 5;

  // Flip to the other side of the cursor near the right edge, and keep the
  // whole card on screen vertically, so a row at the bottom of a long cube
  // still previews fully.
  const spaceRight = typeof window === "undefined" ? 9999 : window.innerWidth - x;
  const left = spaceRight > WIDTH + GAP * 2 ? x + GAP : x - WIDTH - GAP;
  const viewportHeight = typeof window === "undefined" ? 9999 : window.innerHeight;
  const top = Math.max(GAP, Math.min(y - height / 2, viewportHeight - height - GAP));

  const src = cardThumb(card.imageThumb ?? card.imageFull);

  return (
    <div
      // Purely decorative: the row it mirrors is already a labelled control.
      aria-hidden="true"
      className="pointer-events-none fixed z-50 overflow-hidden rounded-lg bg-sunken shadow-2xl ring-1 ring-black/20 dark:ring-white/20"
      style={{ left, top, width: WIDTH, aspectRatio: aspectRatio(card.type) }}
    >
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt="" className="size-full object-contain" />
      ) : (
        <div className="flex size-full items-center justify-center p-2 text-center text-xs">
          {card.name}
        </div>
      )}
    </div>
  );
}
