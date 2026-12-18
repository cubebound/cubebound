/**
 * "Buy on TCGplayer" links, carrying the site's affiliate tracking.
 *
 * Pure and dependency-free so the client `CardDetail` can import it without
 * pulling anything server-side behind it. It takes card text and the affiliate
 * link code and nothing else: no cube, user or page goes in, so nothing about a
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

/** Search on TCGplayer for a card by name. No product id is stored per card. */
export const TCGPLAYER_SEARCH_URL = "https://www.tcgplayer.com/search/all/product";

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
  if (!affiliateId || !LINK_CODE.test(affiliateId) || !query.trim()) return null;
  const destination = new URL(TCGPLAYER_SEARCH_URL);
  destination.searchParams.set("q", query.trim());
  const url = new URL(`/${affiliateId}`, TCGPLAYER_AFFILIATE_HOST);
  url.searchParams.set(TCGPLAYER_DESTINATION_PARAM, destination.toString());
  return url.toString();
}
