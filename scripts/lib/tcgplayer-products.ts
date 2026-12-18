/**
 * Matching our printings to TCGplayer product ids, from tcgcsv.com.
 *
 * tcgcsv is a free daily mirror of TCGplayer's official catalog API: Riftbound
 * is category 89, each set a "group" whose `abbreviation` is our `set_code`,
 * and each product carries its collector number in `extendedData` as
 * `Number` ("150/166", "030a/298", "301*\/298", "SP3/006", "R04a"). The card
 * sync fetches it and writes `cards.tcgplayer_product_id`, which the "Buy on
 * TCGplayer" link targets. See "TCGplayer product ids" in docs/card-data.md.
 *
 * Pure and import-free, like `src/lib/card-ids.ts`, so `check:buy-link` can
 * test it in CI against literal tcgcsv shapes with no network.
 */

export const TCGCSV_BASE = "https://tcgcsv.com/tcgplayer";
/** TCGplayer's category id for Riftbound. */
export const TCGCSV_RIFTBOUND_CATEGORY = 89;

/**
 * tcgcsv blocks requests without an application User-Agent of the form
 * `Name/X.Y.Z`, asks for 100ms between requests, and updates once a day, so
 * a sync (about eight requests) is far inside its guidelines
 * (https://tcgcsv.com/docs). Never call it at render time: the data lives in
 * our own table.
 */
export const TCGCSV_USER_AGENT = "RiftboundCubeSync/1.0";
const TCGCSV_PAUSE_MS = 100;

export interface TcgGroup {
  groupId: number;
  abbreviation: string | null;
  name: string;
}

export interface TcgProduct {
  productId: number;
  name: string;
  extendedData?: { name: string; value: string }[];
}

/** One of our printings, as the matcher needs it. */
export interface MatchRow {
  id: string;
  baseId: string;
  /** `cardPageName` of the row: treatment dropped, a legend's champion restored. */
  displayName: string;
}

/**
 * Our card id for a TCGplayer product's collector number, or null for one we
 * never match.
 *
 * Mirrors `galleryCardId` in scripts/card-sources/riot-gallery.ts: digits are
 * padded to three, a trailing letter is kept (`030a` alternate art, `089a` a
 * rune variant), `*` is the signature printing (`-star`), and a lettered
 * prefix (`SP3`, `R04a`) is kept as it is. The part after `/` is the set size
 * and is dropped. A double-sided token (`T05 // T06`) or a product with no
 * number (sealed product) gives null.
 */
export function tcgplayerCardId(setCode: string, number: string | null | undefined): string | null {
  if (!number) return null;
  const raw = number.trim();
  if (raw.includes("//")) return null;
  const head = raw.split("/")[0].trim();
  const numbered = /^(\d+)([a-z])?(\*)?$/i.exec(head);
  if (numbered) {
    const [, digits, letter, star] = numbered;
    return `${setCode}-${digits.padStart(3, "0")}${(letter ?? "").toLowerCase()}${star ? "-star" : ""}`;
  }
  const special = /^([A-Z]+)(\d+)([a-z])?$/i.exec(head);
  if (special) {
    const [, kind, digits, letter] = special;
    return `${setCode}-${kind.toUpperCase()}${digits}${(letter ?? "").toLowerCase()}`;
  }
  return null;
}

/**
 * A name reduced for comparison: every trailing parenthetical dropped
 * (TCGplayer stacks them, "(Metal) (Best Of)"), curly apostrophes made
 * straight, case and spacing ignored ("Ride The Wind").
 */
export function comparableName(name: string): string {
  let out = name.trim();
  for (;;) {
    const stripped = out.replace(/\s*\([^()]*\)\s*$/, "");
    if (stripped === out) break;
    out = stripped;
  }
  return out.replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim().toLowerCase();
}

export interface ProductMatches {
  /** Card id → product id, for printings TCGplayer lists under that exact number and name. */
  exact: Map<string, number>;
  /** Products whose number maps to one of our ids but whose name disagrees. */
  rejected: { cardId: string; productId: number; productName: string; ourName: string }[];
}

/**
 * Exact matches between TCGplayer products and our printings: the collector
 * number must map to a card id we hold, *and* the names must agree.
 *
 * The name check is what keeps a wrong product out. Origins: Proving Grounds
 * lists oversized battlefields under Origins numbers, for one, and a number
 * that reads right on a product that is not the card would otherwise be
 * written without complaint. A product two of which claim one id is dropped
 * for both, rather than picked between.
 */
export function matchProducts(
  products: { setCode: string; product: TcgProduct }[],
  rows: MatchRow[],
): ProductMatches {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const exact = new Map<string, number>();
  const ambiguous = new Set<string>();
  const rejected: ProductMatches["rejected"] = [];
  for (const { setCode, product } of products) {
    const number = product.extendedData?.find((e) => e.name === "Number")?.value;
    const cardId = tcgplayerCardId(setCode, number);
    if (!cardId) continue;
    const row = byId.get(cardId);
    if (!row) continue;
    if (comparableName(product.name) !== comparableName(row.displayName)) {
      rejected.push({ cardId, productId: product.productId, productName: product.name, ourName: row.displayName });
      continue;
    }
    if (exact.has(cardId) && exact.get(cardId) !== product.productId) ambiguous.add(cardId);
    else exact.set(cardId, product.productId);
  }
  for (const id of ambiguous) exact.delete(id);
  return { exact, rejected };
}

/**
 * The product each row's buy link should target: its own exact match, else
 * its `base_id` printing's, else none.
 *
 * A retired promo never has an exact match (its sets are never fetched), so it
 * reaches a product only through `base_id`, which never points at a retired
 * printing while an offered one exists (docs/printings.md). So no link lands
 * on a promo.
 */
export function targetProducts(rows: MatchRow[], exact: Map<string, number>): Map<string, number> {
  const out = new Map<string, number>();
  for (const row of rows) {
    const target = exact.get(row.id) ?? exact.get(row.baseId);
    if (target !== undefined) out.set(row.id, target);
  }
  return out;
}

async function tcgcsv<T>(path: string): Promise<T[]> {
  const response = await fetch(`${TCGCSV_BASE}/${TCGCSV_RIFTBOUND_CATEGORY}${path}`, {
    headers: { "User-Agent": TCGCSV_USER_AGENT },
  });
  if (!response.ok) throw new Error(`tcgcsv ${path}: HTTP ${response.status}`);
  const body = (await response.json()) as { success?: boolean; results?: T[] };
  if (body.success === false || !Array.isArray(body.results)) {
    throw new Error(`tcgcsv ${path}: no results`);
  }
  await new Promise((resolve) => setTimeout(resolve, TCGCSV_PAUSE_MS));
  return body.results;
}

/**
 * Every Riftbound product in the sets named, tagged with our set code.
 *
 * Throws if tcgcsv is unreachable, answers without results, or lists no
 * products for a set it has a group for: the caller then keeps every stored id
 * rather than writing from a partial catalog. Sets tcgcsv has no group for
 * (a set TCGplayer has not listed yet) are simply absent.
 */
export async function fetchTcgplayerProducts(
  setCodes: Iterable<string>,
): Promise<{ setCode: string; product: TcgProduct }[]> {
  const wanted = new Set(setCodes);
  const groups = await tcgcsv<TcgGroup>("/groups");
  const out: { setCode: string; product: TcgProduct }[] = [];
  for (const group of groups) {
    if (!group.abbreviation || !wanted.has(group.abbreviation)) continue;
    const products = await tcgcsv<TcgProduct>(`/${group.groupId}/products`);
    if (products.length === 0) throw new Error(`tcgcsv lists no products for ${group.abbreviation}`);
    for (const product of products) out.push({ setCode: group.abbreviation, product });
  }
  return out;
}
