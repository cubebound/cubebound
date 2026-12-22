import { track } from "@vercel/analytics";

import type { BuySurface } from "./buy-links";

export type { BuySurface };

/**
 * The `buy_click` Web Analytics event: a press of a TCGplayer Buy link or of
 * Buy this cube's submit button. Registered in docs/monitoring.md, and named
 * with every property on /privacy.
 *
 * It answers which surfaces lead people to TCGplayer. The same surface values
 * travel to Impact as `subId1` (`BUY_SURFACES` in buy-links.ts, the one list),
 * so Impact's purchases can be split the same way; this event adds the
 * `target` and counts presses whatever Impact later credits.
 *
 * Two properties, the most an event may carry, and neither names a card, cube
 * or account. Vercel records the page path with every event, the same as a
 * page view. Sent from the browser because the link leaves for another site;
 * the page stays open behind the new tab, so the beacon is not cut off. Like
 * the deck-list event it undercounts: an ad blocker drops it.
 */
/** `product` or `search` for a card link; `main` or `all` for a whole cube. */
export type BuyTarget = "product" | "search" | "main" | "all";

export function trackBuyClick(surface: BuySurface, target: BuyTarget): void {
  track("buy_click", { surface, target });
}
