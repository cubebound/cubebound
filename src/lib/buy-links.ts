/**
 * "Buy on TCGplayer" links, carrying the site's affiliate tracking.
 *
 * Pure and dependency-free so the client `CardDetail` can import it without
 * pulling anything server-side behind it. It takes card text and the affiliate
 * link code and nothing else (a product id is the card's, not the page's): no cube, user or page goes in, so nothing about a
 * private or unlisted cube can reach the URL however the caller is placed.
 * See "Buying a card from the detail box" in docs/card-browser.md.
 *
 * **The format is Impact's.** TCGplayer's affiliate programme runs through
 * Impact, whose "Create a link" gives a short link on TCGplayer's tracking
 * domain, `https://partner.tcgplayer.com/<code>`. Given `?u=<a TCGplayer URL>`
 * it records the click and redirects there with the tracking appended
 * (`irclickid`, `irpid`, `utm_*`), which was checked by following the redirect
 * on 17 December 2026. Credit therefore rides in the redirect, not the
 * referrer. Do not link to a landed URL carrying an `irclickid` instead: that id
 * is minted per click. `check:buy-link` reads these constants, so a format
 * change is an edit here that the check follows.
 */

/** Impact's tracking domain for TCGplayer; the link code is the path. */
export const TCGPLAYER_AFFILIATE_HOST = "https://partner.tcgplayer.com";

/** The query parameter that tells the tracking link where to land. */
export const TCGPLAYER_DESTINATION_PARAM = "u";

/**
 * A printing's product page. The id comes from `cards.tcgplayer_product_id`,
 * which the card sync fills from tcgcsv (docs/card-data.md).
 */
export const TCGPLAYER_PRODUCT_URL = "https://www.tcgplayer.com/product/";

/**
 * The fallback for a printing with no product id: TCGplayer's search, kept to
 * the Riftbound product line so another game's card of the same name cannot
 * come first. The path segment is the product line's slug, the same one in
 * every Riftbound product URL.
 */
export const TCGPLAYER_SEARCH_URL =
  "https://www.tcgplayer.com/search/riftbound-league-of-legends-trading-card-game/product";

/** An Impact link code: letters and digits, so it can only ever be one path segment. */
const LINK_CODE = /^[A-Za-z0-9]+$/;

/**
 * The affiliate link code (`PzPMLz` in `https://partner.tcgplayer.com/PzPMLz`),
 * or null when unset or malformed.
 *
 * `NEXT_PUBLIC_` because the link is built in a client component, and the code
 * is public by nature: it is in every href the site renders. Read as a literal
 * `process.env.NEXT_PUBLIC_…` so Next inlines it at build, which means changing
 * it needs a redeploy. `next.config.ts` refuses a Production build without it.
 */
export function tcgplayerAffiliateId(): string | null {
  const id = process.env.NEXT_PUBLIC_TCGPLAYER_AFFILIATE_ID?.trim();
  return id && LINK_CODE.test(id) ? id : null;
}

/**
 * The buy link for a card, or null with no affiliate code.
 *
 * Null rather than an untagged link: an untagged link is unpaid promotion,
 * and with the variable unset (dev, CI, previews) the box should simply not
 * offer one.
 *
 * With a product id it opens that product's page: the printing the box shows,
 * or its base printing's product when TCGplayer lists none for it (the sync
 * decides which). Without one, or with anything that is not a positive whole
 * number, it searches Riftbound for `name`, the card's display name from
 * `cardPageName`.
 */
export function tcgplayerBuyUrl(
  card: { productId: number | null; name: string },
  affiliateId: string | null = tcgplayerAffiliateId(),
): string | null {
  if (!affiliateId || !LINK_CODE.test(affiliateId)) return null;
  let destination: string;
  if (card.productId !== null && Number.isSafeInteger(card.productId) && card.productId > 0) {
    destination = `${TCGPLAYER_PRODUCT_URL}${card.productId}`;
  } else {
    if (!card.name.trim()) return null;
    const search = new URL(TCGPLAYER_SEARCH_URL);
    search.searchParams.set("q", card.name.trim());
    destination = search.toString();
  }
  const url = new URL(`/${affiliateId}`, TCGPLAYER_AFFILIATE_HOST);
  url.searchParams.set(TCGPLAYER_DESTINATION_PARAM, destination);
  return url.toString();
}
