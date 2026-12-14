/**
 * "Buy on TCGplayer" links, carrying the site's affiliate tracking.
 *
 * Pure and dependency-free so the client `CardDetail` can import it without
 * pulling anything server-side behind it. It takes card text and the affiliate
 * id and nothing else: no cube, user or page goes in, so nothing about a
 * private or unlisted cube can reach the URL however the caller is placed.
 * See "Buying a card from the detail box" in docs/card-browser.md.
 *
 * **The URL shape is provisional.** TCGplayer's affiliate programme runs
 * through Impact, and the exact link format comes from the owner's Impact
 * dashboard, which had not been checked when this was written. Everything
 * format-specific is the three constants below and `tcgplayerBuyUrl`, and
 * `check:buy-link` reads the same constants, so correcting the format is an
 * edit here that the check follows.
 */

/** Search on TCGplayer for a card by name. No product id is stored per card. */
export const TCGPLAYER_SEARCH_URL = "https://www.tcgplayer.com/search/all/product";

/** The query parameter that carries the affiliate id. */
export const TCGPLAYER_AFFILIATE_PARAM = "partner";

/**
 * The affiliate id, or null when unset.
 *
 * `NEXT_PUBLIC_` because the link is built in a client component, and an
 * affiliate id is public by nature: it is in every href the site renders.
 * Read as a literal `process.env.NEXT_PUBLIC_…` so Next inlines it at build,
 * which means changing it needs a redeploy. `next.config.ts` refuses a
 * Production build without it.
 */
export function tcgplayerAffiliateId(): string | null {
  const id = process.env.NEXT_PUBLIC_TCGPLAYER_AFFILIATE_ID?.trim();
  return id ? id : null;
}

/**
 * The buy link for a card, or null with no affiliate id.
 *
 * Null rather than an untagged link: an untagged link is unpaid promotion that
 * still needs the disclosure beside it, and with the variable unset (dev, CI,
 * previews) the box should simply not offer one.
 *
 * `query` is the card's display name from `cardPageName`, which drops a
 * printing's treatment and restores a legend's champion, so every printing of a
 * card links to the same search.
 */
export function tcgplayerBuyUrl(
  query: string,
  affiliateId: string | null = tcgplayerAffiliateId(),
): string | null {
  if (!affiliateId || !query.trim()) return null;
  const url = new URL(TCGPLAYER_SEARCH_URL);
  url.searchParams.set("q", query.trim());
  url.searchParams.set(TCGPLAYER_AFFILIATE_PARAM, affiliateId);
  return url.toString();
}
