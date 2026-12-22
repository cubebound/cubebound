/**
 * "Buy on TCGplayer" links, carrying the site's affiliate tracking.
 *
 * Pure and dependency-free so client components can import it without pulling
 * anything server-side behind it. It takes card names, product ids, counts,
 * the affiliate link code and a surface from the closed `BUY_SURFACES` list,
 * and nothing else: no cube, user or page goes in, so nothing identifying a
 * private or unlisted cube can reach TCGplayer however the caller is placed. A
 * whole cube's list is its card names and counts only. See "Buying a card from
 * the detail box" in docs/card-browser.md.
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
 *
 * **Every link and the cube form also carry `subId1=<surface>`**, so Impact's
 * own purchase records say which kind of place on the site a sale came from.
 * Impact cannot tell otherwise: the links send no referrer. Following the
 * redirect on 22 December 2026 with the parameter attached, for a product
 * page, a search and the Mass Entry form, still landed with our `irpid`.
 */

/** Impact's tracking domain for TCGplayer; the link code is the path. */
export const TCGPLAYER_AFFILIATE_HOST = "https://partner.tcgplayer.com";

/** The query parameter that tells the tracking link where to land. */
export const TCGPLAYER_DESTINATION_PARAM = "u";

/** Impact's first sub-id parameter, which carries the surface. */
export const TCGPLAYER_SUBID_PARAM = "subId1";

/**
 * Where on the site a Buy press can come from. One list for both places the
 * value goes: Impact's `subId1` here and the `buy_click` event's `surface`
 * (src/lib/buy-click.ts), so the two can be joined by surface and cannot
 * drift apart. A closed list, checked at runtime too, because the value goes
 * to a third party: it must never become free text a slug could ride in.
 * Adding one moves /privacy (docs/monitoring.md).
 */
export const BUY_SURFACES = ["card_page", "card_detail", "cube"] as const;
export type BuySurface = (typeof BUY_SURFACES)[number];

function isBuySurface(value: unknown): value is BuySurface {
  return (BUY_SURFACES as readonly unknown[]).includes(value);
}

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
 * The buy link for a card, or null with no affiliate code or an unknown
 * surface.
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
  card: {
    productId: number | null;
    name: string;
    surface: Extract<BuySurface, "card_page" | "card_detail">;
  },
  affiliateId: string | null = tcgplayerAffiliateId(),
): string | null {
  if (!affiliateId || !LINK_CODE.test(affiliateId)) return null;
  // Checked at runtime too: the types vanish, and a cast could smuggle a slug in.
  if (!isBuySurface(card.surface) || (card.surface as BuySurface) === "cube") return null;
  let destination: string;
  if (isTcgplayerProductId(card.productId)) {
    destination = `${TCGPLAYER_PRODUCT_URL}${card.productId}`;
  } else {
    if (!card.name.trim()) return null;
    const search = new URL(TCGPLAYER_SEARCH_URL);
    search.searchParams.set("q", card.name.trim());
    destination = search.toString();
  }
  const url = new URL(`/${affiliateId}`, TCGPLAYER_AFFILIATE_HOST);
  url.searchParams.set(TCGPLAYER_DESTINATION_PARAM, destination);
  url.searchParams.set(TCGPLAYER_SUBID_PARAM, card.surface);
  return url.toString();
}

/**
 * Whether `tcgplayerBuyUrl` opens a product page for this id rather than a
 * search: a positive whole number. Shared with the `buy_click` event, so the
 * event's `target` cannot disagree with where the link went.
 */
export function isTcgplayerProductId(productId: number | null): productId is number {
  return productId !== null && Number.isSafeInteger(productId) && productId > 0;
}

/* ── Buying a whole cube ──────────────────────────────────────────────────
   See "Buying a whole cube" in docs/card-browser.md. */

/**
 * TCGplayer's Mass Entry, posted to as a form. It stores the list, answers with
 * a redirect to `massentry?loaddata=<id>`, and sends that through
 * `affiliateurl` so the click is credited (checked 17 December 2026: the
 * landed URL carried our `irpid`; again on 22 December with `subId1=cube` on
 * the affiliate link). A form rather than a link because a cube
 * does not fit in one: past about 200 cards Impact refuses the URL outright.
 * The cost is that the page opens on Magic, whatever is sent, so the menu
 * says to pick Riftbound. The stored list expires within minutes, which is why
 * it is posted at click time and never prepared ahead.
 */
export const TCGPLAYER_MASS_ENTRY_URL = "https://store.tcgplayer.com/massentry";

/** The form's two fields: the list, and the affiliate link that credits it. */
export const TCGPLAYER_MASS_ENTRY_LIST_FIELD = "c";
export const TCGPLAYER_MASS_ENTRY_AFFILIATE_FIELD = "affiliateurl";

/**
 * Mass Entry's list text: `N Name` lines joined by `||`, one per name, copies
 * of the same name added together whatever printing or section they came
 * from. A `|` or line break inside a name is dropped so it cannot split an
 * entry; empty names and non-positive counts are skipped.
 */
export function massEntryText(entries: readonly { name: string; count: number }[]): string {
  const totals = new Map<string, number>();
  for (const { name, count } of entries) {
    const clean = name.replace(/[|\r\n]+/g, " ").replace(/\s+/g, " ").trim();
    if (!clean || !Number.isSafeInteger(count) || count <= 0) continue;
    totals.set(clean, (totals.get(clean) ?? 0) + count);
  }
  return [...totals].map(([name, count]) => `${count} ${name}`).join("||");
}

/**
 * The Mass Entry form for a list, or null with no affiliate code or nothing
 * to send. Exactly two fields: the list and the affiliate link, so nothing
 * about the cube (its name, address or owner) can ride along. The link's
 * surface is the constant `cube`, never a parameter, so no caller can pass
 * anything through it.
 */
export function tcgplayerMassEntryForm(
  list: string,
  affiliateId: string | null = tcgplayerAffiliateId(),
): { action: string; fields: Record<string, string> } | null {
  if (!affiliateId || !LINK_CODE.test(affiliateId) || !list) return null;
  return {
    action: TCGPLAYER_MASS_ENTRY_URL,
    fields: {
      [TCGPLAYER_MASS_ENTRY_LIST_FIELD]: list,
      [TCGPLAYER_MASS_ENTRY_AFFILIATE_FIELD]: cubeAffiliateUrl(affiliateId),
    },
  };
}

/** The tracking link the cube form credits, tagged with the `cube` surface. */
function cubeAffiliateUrl(affiliateId: string): string {
  const url = new URL(`/${affiliateId}`, TCGPLAYER_AFFILIATE_HOST);
  url.searchParams.set(TCGPLAYER_SUBID_PARAM, "cube" satisfies BuySurface);
  return url.toString();
}
