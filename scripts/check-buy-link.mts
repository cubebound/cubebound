/**
 * Renders the real card detail box, and the `BuyOnTcgplayer` link it shares
 * with the card page's header, and fails if the "Buy on TCGplayer" link is
 * missing, has lost the affiliate code, or goes anywhere but the card's
 * product page (or, with no product id, a Riftbound search). Checks the card
 * page renders that component in its header, and pins the tcgcsv matcher the
 * card sync uses to find those product ids.
 *
 *   npm run check:buy-link
 *
 * Every way this breaks is quiet. An untagged link still works, it just earns
 * nothing; a link moved into one caller's `footer` vanishes from the others
 * without an error. `CardDetail` is never server-rendered
 * (it sits behind client state), so no HTML check against the dev server can
 * see it. This renders it to static markup instead, the way
 * `check:primer-safety` renders the primer, and needs nothing running.
 */
import { readdirSync, readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { BrowseCard } from "../src/db/queries/cards";
import { BuyOnTcgplayer, CardDetail } from "../src/components/card-visuals";
import {
  BUY_SURFACES,
  massEntryText,
  TCGPLAYER_AFFILIATE_HOST,
  TCGPLAYER_DESTINATION_PARAM,
  TCGPLAYER_MASS_ENTRY_AFFILIATE_FIELD,
  TCGPLAYER_MASS_ENTRY_LIST_FIELD,
  TCGPLAYER_MASS_ENTRY_URL,
  TCGPLAYER_PRODUCT_URL,
  TCGPLAYER_SEARCH_URL,
  TCGPLAYER_SUBID_PARAM,
  tcgplayerBuyUrl,
  tcgplayerMassEntryForm,
} from "../src/lib/buy-links";
import { BuyCubeForm } from "../src/app/cube/[username]/[slug]/buy-cube";
import { buyListEntries } from "../src/lib/cube-cards";
import { cardPageName } from "../src/lib/card-popularity";
import {
  comparableName,
  matchProducts,
  targetProducts,
  tcgplayerCardId,
  type TcgProduct,
} from "./lib/tcgplayer-products";

const failures: string[] = [];
const expect = (ok: boolean, message: string) => {
  if (!ok) failures.push(message);
};

const AFFILIATE_ID = "CheckBuyLink1";
const ENV = "NEXT_PUBLIC_TCGPLAYER_AFFILIATE_ID";
const PRODUCT_ID = 663438;

// A legend, because a legend is the case where the display name differs most
// from the `name` column: the champion lives in its own column.
const card: BrowseCard = {
  id: "CHK-001",
  baseId: "CHK-001",
  name: "Battle Mistress",
  setCode: "CHK",
  collectorNo: "1",
  rarity: "Rare",
  type: "Legend",
  supertype: null,
  champion: "Sivir",
  domains: ["Fury", "Order"],
  energyCost: null,
  powerCost: null,
  might: null,
  rulesText: null,
  tags: [],
  artist: null,
  imageFull: null,
  imageThumb: null,
  tcgplayerProductId: PRODUCT_ID,
  printingCount: 1,
};
const unlisted: BrowseCard = { ...card, tcgplayerProductId: null };

const render = (shown: BrowseCard) =>
  renderToStaticMarkup(createElement(CardDetail, { card: shown, onClose: () => {} }));
const decode = (html: string) => html.replace(/&amp;/g, "&");

// ---- the link's shape ---------------------------------------------------
/**
 * Every assertion about one link, shared by the helper and the rendered
 * anchor: the tracking host with the code as its only path segment, a
 * destination and the surface and nothing else, and both exactly what is
 * expected. "Nothing else" is the leak guard: no cube, user or page can ride
 * along, so a private cube's box leaks nothing.
 */
type Surface = "card_page" | "card_detail";
function linkProblems(
  href: string,
  expected: { productId: number } | { search: string },
  surface: Surface,
): string[] {
  const problems: string[] = [];
  const url = new URL(href);
  if (url.origin !== new URL(TCGPLAYER_AFFILIATE_HOST).origin) {
    problems.push(`the link does not go through the affiliate tracking host: ${href}`);
  }
  if (url.pathname !== `/${AFFILIATE_ID}`) {
    problems.push(`the link does not carry the affiliate code ${AFFILIATE_ID} as its path: ${href}`);
  }
  const keys = [...url.searchParams.keys()].sort();
  if (JSON.stringify(keys) !== JSON.stringify([TCGPLAYER_DESTINATION_PARAM, TCGPLAYER_SUBID_PARAM].sort())) {
    problems.push(`the link must carry exactly a destination and a surface, got: ${keys.join(", ")}`);
  }
  if (url.searchParams.get(TCGPLAYER_SUBID_PARAM) !== surface) {
    problems.push(
      `the link's ${TCGPLAYER_SUBID_PARAM} should be "${surface}", got "${url.searchParams.get(TCGPLAYER_SUBID_PARAM)}"`,
    );
  }
  const destination = url.searchParams.get(TCGPLAYER_DESTINATION_PARAM);
  if (!destination) return [...problems, `the link has no ${TCGPLAYER_DESTINATION_PARAM}= destination`];
  if ("productId" in expected) {
    if (destination !== `${TCGPLAYER_PRODUCT_URL}${expected.productId}`) {
      problems.push(`the link should open product ${expected.productId} and nothing else, got ${destination}`);
    }
    return problems;
  }
  const landing = new URL(destination);
  if (`${landing.origin}${landing.pathname}` !== TCGPLAYER_SEARCH_URL) {
    problems.push(`the link lands somewhere other than TCGplayer's Riftbound search: ${destination}`);
  }
  if (landing.searchParams.get("q") !== expected.search) {
    problems.push(`the link searches for "${landing.searchParams.get("q")}", not "${expected.search}"`);
  }
  if ([...landing.searchParams.keys()].join() !== "q") {
    problems.push(`the search carries more than the query: ${destination}`);
  }
  return problems;
}

const name = cardPageName(card);
{
  expect(
    tcgplayerBuyUrl({ productId: PRODUCT_ID, name, surface: "card_detail" }, null) === null,
    "no affiliate code must mean no link, not an untagged one",
  );
  expect(
    tcgplayerBuyUrl({ productId: PRODUCT_ID, name, surface: "card_detail" }, "../evil?x=") === null,
    "a malformed affiliate code must mean no link, not a path it can rewrite",
  );
  expect(
    tcgplayerBuyUrl({ productId: null, name: "  ", surface: "card_detail" }, AFFILIATE_ID) === null,
    "no id and no name must mean no link",
  );
  // The surface goes to a third party, so anything off the closed list, a
  // slug cast past the types above all, must mean no link rather than a link
  // carrying it. `cube` is the form's alone.
  for (const surface of ["my-private-cube-slug", "cube", "", undefined]) {
    expect(
      tcgplayerBuyUrl({ productId: PRODUCT_ID, name, surface: surface as never }, AFFILIATE_ID) === null,
      `surface ${JSON.stringify(surface)} must mean no link`,
    );
  }
  for (const surface of BUY_SURFACES) {
    expect(/^[a-z_]+$/.test(surface), `surface "${surface}" must be a plain lowercase word`);
  }

  for (const surface of ["card_detail", "card_page"] as const) {
    const product = tcgplayerBuyUrl({ productId: PRODUCT_ID, name, surface }, AFFILIATE_ID);
    expect(product !== null, "the helper returned no link for a product id");
    if (product) for (const p of linkProblems(product, { productId: PRODUCT_ID }, surface)) expect(false, p);
  }

  // No id, or one that is not a positive whole number, searches rather than
  // building a broken product path.
  for (const productId of [null, 0, -5, 1.5, Number.NaN]) {
    const built = tcgplayerBuyUrl({ productId, name, surface: "card_detail" }, AFFILIATE_ID);
    expect(built !== null, `no link for product id ${productId}`);
    if (built) {
      for (const p of linkProblems(built, { search: name }, "card_detail")) expect(false, `id ${productId}: ${p}`);
    }
  }
}

// ---- the real components, with the code set ------------------------------
/** The one rendered anchor, held to everything the helper's link is. */
function checkAnchor(
  html: string,
  expected: { productId: number } | { search: string },
  surface: Surface,
  where: string,
) {
  const anchor = /<a[^>]*href="([^"]*tcgplayer[^"]*)"[^>]*>([\s\S]*?)<\/a>/.exec(html);
  expect(anchor !== null, `${where} renders no TCGplayer link with the affiliate code set`);
  if (!anchor) return;
  for (const p of linkProblems(decode(anchor[1]), expected, surface)) expect(false, `${where}: ${p}`);
  expect(/Buy on TCGplayer/.test(anchor[2]), `${where}: the link reads "${anchor[2]}", not "Buy on TCGplayer"`);
  expect(/target="_blank"/.test(anchor[0]), `${where}: the link must open in a new tab (editor work lives in this one)`);
  const rel = (/rel="([^"]*)"/.exec(anchor[0])?.[1] ?? "").split(/\s+/);
  for (const token of ["sponsored", "noopener", "noreferrer"]) {
    expect(rel.includes(token), `${where}: the link's rel must include ${token}, got "${rel.join(" ")}"`);
  }
}
const renderLink = (productId: number | null) =>
  renderToStaticMarkup(createElement(BuyOnTcgplayer, { productId, name, surface: "card_page" }));
{
  process.env[ENV] = AFFILIATE_ID;
  checkAnchor(render(card), { productId: PRODUCT_ID }, "card_detail", "CardDetail");
  checkAnchor(render(unlisted), { search: name }, "card_detail", "CardDetail");
  checkAnchor(renderLink(PRODUCT_ID), { productId: PRODUCT_ID }, "card_page", "BuyOnTcgplayer");
  checkAnchor(renderLink(null), { search: name }, "card_page", "BuyOnTcgplayer");
}

// ---- and with it unset ---------------------------------------------------
{
  delete process.env[ENV];
  expect(!/tcgplayer/i.test(render(card)), "with no affiliate code, CardDetail must render no TCGplayer link");
  expect(renderLink(PRODUCT_ID) === "", "with no affiliate code, BuyOnTcgplayer must render nothing");
}

// ---- the card page renders it --------------------------------------------
// A static read, because the page needs the database to render and this check
// runs in CI without one; dev has no affiliate code either, so its served HTML
// has no link to find. This proves the page puts the shared component in its
// header, which carries every guarantee above; the product id it passes is
// the page's own code and review's.
{
  const page = "src/app/cards/[type]/[slug]/page.tsx";
  const source = readFileSync(page, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/\/\/.*$/gm, "");
  const header = /<header>([\s\S]*?)<\/header>/.exec(source)?.[1] ?? "";
  expect(
    /<BuyOnTcgplayer\b/.test(header),
    `${page} must render <BuyOnTcgplayer> in its <header>: the card page's Buy link (see docs/card-browser.md)`,
  );
  expect(
    /<BuyOnTcgplayer\b[^>]*surface="card_page"/.test(header),
    `${page} must pass surface="card_page" to <BuyOnTcgplayer>, or its buy_click events count as another surface`,
  );
}

// ---- buy_click: every Buy surface counts, and the event stays anonymous ---
// A click handler is not in rendered markup, so these read source, comments
// stripped. The event's two properties are the most an event may carry, and
// neither may name a card, cube or account (docs/monitoring.md).
{
  const strip = (file: string) =>
    readFileSync(file, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
      .replace(/\/\/.*$/gm, "");
  const visuals = strip("src/components/card-visuals.tsx");
  const buyLink = /export function BuyOnTcgplayer[\s\S]*?\r?\n}\r?\n/.exec(visuals)?.[0] ?? "";
  expect(
    /onClick=\{[^}]*trackBuyClick\(\s*surface,\s*isTcgplayerProductId\(productId\)/.test(buyLink),
    "BuyOnTcgplayer must call trackBuyClick(surface, ...) on click, with its target from isTcgplayerProductId",
  );
  expect(
    /<BuyOnTcgplayer\b[^>]*surface="card_detail"/.test(visuals),
    'CardDetail must pass surface="card_detail" to <BuyOnTcgplayer>',
  );
  expect(
    /onSubmit=\{[^}]*trackBuyClick\("cube",\s*choice\)/.test(strip("src/app/cube/[username]/[slug]/buy-cube.tsx")),
    'BuyCubeForm must call trackBuyClick("cube", choice) when its form is submitted',
  );
  const event = strip("src/lib/buy-click.ts");
  // One list of surfaces for Vercel and Impact both: the event's type must be
  // the one buy-links.ts sends as subId1, never a second declaration.
  expect(
    /import type \{ BuySurface \} from "\.\/buy-links"/.test(event) && !/type BuySurface\s*=/.test(event),
    "buy-click.ts must take BuySurface from buy-links.ts, so buy_click and Impact's subId1 share one list",
  );
  const call = /track\("buy_click",\s*\{([^}]*)\}\)/.exec(event)?.[1];
  expect(
    call !== undefined && call.split(",").map((key) => key.trim()).filter(Boolean).join(",") === "surface,target",
    `buy_click must carry exactly { surface, target }, got ${JSON.stringify(call)}`,
  );
}

// ---- matching tcgcsv products to our printings ---------------------------
// Literal tcgcsv shapes, so a change to the matcher is caught in CI without
// the network. A key that never matches fails quietly (every link becomes a
// search), which is why each kind of collector number is pinned here.
{
  const ids: [string, string, string | null][] = [
    ["VEN", "150/166", "VEN-150"],
    ["OGN", "030a/298", "OGN-030a"],
    ["OGN", "089a/298", "OGN-089a"],
    ["OGN", "301*/298", "OGN-301-star"],
    ["OGN", "301/298", "OGN-301"],
    ["VEN", "168/166", "VEN-168"],
    ["OGN", "7/298", "OGN-007"],
    ["VEN", "SP3/006", "VEN-SP3"],
    ["VEN", "R04", "VEN-R04"],
    ["VEN", "R04a", "VEN-R04a"],
    ["VEN", "T05 // T06", null],
    ["VEN", "", null],
  ];
  for (const [set, number, want] of ids) {
    const got = tcgplayerCardId(set, number);
    expect(got === want, `tcgplayerCardId(${set}, "${number}") is ${got}, expected ${want}`);
  }
  expect(tcgplayerCardId("OGN", undefined) === null, "a product with no Number (sealed) must match nothing");

  const names: [string, string][] = [
    ["Acceleration Gate (Alternate Art)", "Acceleration Gate"],
    ["Mind Rune (A)", "Mind Rune"],
    ["Sivir, Battle Mistress (Metal) (Best Of)", "Sivir, Battle Mistress"],
    ["Jinx, Loose Cannon (Signature)", "Jinx, Loose Cannon"],
    ["Ride The Wind", "Ride the Wind"],
    ["Kai\u2019Sa, Survivor (Overnumbered)", "Kai'Sa, Survivor"],
  ];
  for (const [theirs, ours] of names) {
    expect(
      comparableName(theirs) === comparableName(ours),
      `"${theirs}" should compare equal to "${ours}"`,
    );
  }

  const product = (productId: number, productName: string, number?: string): TcgProduct => ({
    productId,
    name: productName,
    extendedData: number ? [{ name: "Number", value: number }] : [],
  });
  const rows = [
    { id: "VEN-150", baseId: "VEN-150", displayName: "Acceleration Gate" },
    { id: "VEN-150a", baseId: "VEN-150", displayName: "Acceleration Gate" },
    { id: "VEN-151", baseId: "VEN-151", displayName: "Lonely Card" },
    { id: "OGN-288", baseId: "OGN-288", displayName: "Real Battlefield" },
    { id: "OPP-001", baseId: "VEN-150", displayName: "Acceleration Gate" },
    { id: "OPP-002", baseId: "OPP-002", displayName: "Promo Only" },
  ];
  const { exact, rejected } = matchProducts(
    [
      { setCode: "VEN", product: product(707605, "Acceleration Gate", "150/166") },
      { setCode: "VEN", product: product(900001, "Booster Box") },
      // An oversized battlefield under an Origins number must not land on
      // Origins' card of that number: the name check refuses it.
      { setCode: "OGN", product: product(900002, "Startipped Peak (Oversized)", "288/298") },
    ],
    rows,
  );
  expect(exact.get("VEN-150") === 707605, "VEN-150 should match product 707605 exactly");
  expect(!exact.has("OGN-288"), "a product whose name disagrees must not match");
  expect(rejected.some((r) => r.cardId === "OGN-288"), "the refused match should be reported");
  const target = targetProducts(rows, exact);
  expect(target.get("VEN-150a") === 707605, "a printing with no product should fall back to its base_id's");
  expect(target.get("OPP-001") === 707605, "a retired promo reaches a product only through base_id");
  expect(!target.has("VEN-151") && !target.has("OPP-002"), "no match and no base match must mean no id");

  const twice = matchProducts(
    [
      { setCode: "VEN", product: product(1, "Acceleration Gate", "150/166") },
      { setCode: "VEN", product: product(2, "Acceleration Gate", "150/166") },
    ],
    rows,
  );
  expect(!twice.exact.has("VEN-150"), "two products claiming one card must match neither, not pick one");
}

// ---- buying a whole cube --------------------------------------------------
// The list TCGplayer's Mass Entry receives, and the form that sends it. Every
// way this goes wrong is quiet too: a lost affiliate field still opens the
// list, it just earns nothing, and a cube field added to the form would send
// a private cube's name to another company.
{
  const SECRET = "SentinelCubeName-private-slug";
  const row = (over: Partial<Parameters<typeof buyListEntries>[0][number]>) => ({
    id: "CHK-010",
    name: "Pit Rookie",
    type: "Unit",
    champion: null,
    supertype: null,
    section: "main",
    quantity: 1,
    // Cube context riding on the row object: none of it may reach TCGplayer.
    cubeName: SECRET,
    cubeSlug: SECRET,
    ...over,
  });
  const entries = buyListEntries([
    row({}),
    // Another printing of the same card, in another section: one entry.
    row({ id: "CHK-010a", name: "Pit Rookie (Alternate Art)", section: "legends", quantity: 2 }),
    // A legend is written champion first, the way TCGplayer names it.
    row({ id: "CHK-011", name: "Battle Mistress", type: "Legend", champion: "Sivir", section: "legends" }),
    row({ id: "CHK-012", name: "Kai'Sa, Survivor", section: "main", quantity: 3 }),
    // Never sent: a token, and the maybeboard.
    row({ id: "CHK-T01", name: "Recruit", supertype: "Token" }),
    row({ id: "CHK-013", name: "Shortlisted", section: "maybeboard" }),
  ]);
  const byName = new Map(entries.map((entry) => [entry.name, entry]));
  expect(
    byName.get("Pit Rookie")?.main === 1 && byName.get("Pit Rookie")?.total === 3,
    `every printing and section of a card folds into one entry, got ${JSON.stringify(byName.get("Pit Rookie"))}`,
  );
  expect(byName.has("Sivir, Battle Mistress"), "a legend is sent champion first, as decks and TCGplayer name it");
  expect(byName.get("Kai'Sa, Survivor")?.main === 3, "an apostrophe and comma in a name survive");
  expect(!byName.has("Recruit"), "a token is not a card and must not be sent");
  expect(!byName.has("Shortlisted"), "the maybeboard is not part of the cube and must not be sent");
  expect(
    [...byName.keys()].every((name) => !/\(/.test(name)),
    "a printing treatment must be stripped from the name sent",
  );

  const main = massEntryText(entries.map((entry) => ({ name: entry.name, count: entry.main })));
  const all = massEntryText(entries.map((entry) => ({ name: entry.name, count: entry.total })));
  expect(main === "1 Pit Rookie||3 Kai'Sa, Survivor", `the main deck list is wrong: ${main}`);
  expect(
    all === "3 Pit Rookie||1 Sivir, Battle Mistress||3 Kai'Sa, Survivor",
    `the whole-cube list is wrong: ${all}`,
  );
  expect(
    massEntryText([{ name: "Bad|Name\nHere", count: 1 }, { name: "  ", count: 2 }, { name: "Zero", count: 0 }]) ===
      "1 Bad Name Here",
    "a | or line break must not split an entry, and empty or zero entries are dropped",
  );

  expect(tcgplayerMassEntryForm(all, null) === null, "no affiliate code must mean no form");
  expect(tcgplayerMassEntryForm(all, "../evil?x=") === null, "a malformed affiliate code must mean no form");
  expect(tcgplayerMassEntryForm("", AFFILIATE_ID) === null, "an empty list must mean no form");
  const form = tcgplayerMassEntryForm(all, AFFILIATE_ID);
  expect(form?.action === TCGPLAYER_MASS_ENTRY_URL, `the form posts somewhere other than Mass Entry: ${form?.action}`);
  expect(
    JSON.stringify(Object.keys(form?.fields ?? {}).sort()) ===
      JSON.stringify([TCGPLAYER_MASS_ENTRY_AFFILIATE_FIELD, TCGPLAYER_MASS_ENTRY_LIST_FIELD].sort()),
    `the form must carry exactly the list and the affiliate link, got ${Object.keys(form?.fields ?? {}).join(", ")}`,
  );
  expect(
    form?.fields[TCGPLAYER_MASS_ENTRY_AFFILIATE_FIELD] ===
      `${TCGPLAYER_AFFILIATE_HOST}/${AFFILIATE_ID}?${TCGPLAYER_SUBID_PARAM}=cube`,
    `the affiliate field must be the tracking link with our code and the cube surface, got ${form?.fields[TCGPLAYER_MASS_ENTRY_AFFILIATE_FIELD]}`,
  );
  expect(!JSON.stringify(form).includes(SECRET), "cube context reached what is sent to TCGplayer");

  // The rendered menu body: a real POST, in a new tab, with no referrer.
  process.env[ENV] = AFFILIATE_ID;
  const html = renderToStaticMarkup(
    createElement(BuyCubeForm, { entries, mainCount: 4, allCount: 7 }),
  );
  delete process.env[ENV];
  const formTag = /<form[^>]*>/.exec(html)?.[0] ?? "";
  expect(/method="post"/.test(formTag), "the Buy form must POST: Mass Entry takes a long list no other way");
  expect(decode(formTag).includes(`action="${TCGPLAYER_MASS_ENTRY_URL}"`), `the Buy form posts elsewhere: ${formTag}`);
  expect(/target="_blank"/.test(formTag), "the Buy form must open a new tab (editor work lives in this one)");
  const formRel = (/rel="([^"]*)"/.exec(formTag)?.[1] ?? "").split(/\s+/);
  for (const token of ["noopener", "noreferrer"]) {
    expect(formRel.includes(token), `the Buy form's rel must include ${token}: a private cube's address must not ride along`);
  }
  const hidden = [...html.matchAll(/<input type="hidden" name="([^"]*)"/g)].map((m) => m[1]).sort();
  expect(
    JSON.stringify(hidden) ===
      JSON.stringify([TCGPLAYER_MASS_ENTRY_AFFILIATE_FIELD, TCGPLAYER_MASS_ENTRY_LIST_FIELD].sort()),
    `the Buy form must send exactly the list and the affiliate link, got ${hidden.join(", ")}`,
  );
  for (const label of ["Main deck cards", "Everything, with legends and battlefields", "Open the list on TCGplayer"]) {
    expect(html.includes(label), `the Buy menu lost "${label}"`);
  }
  expect(
    renderToStaticMarkup(createElement(BuyCubeForm, { entries, mainCount: 4, allCount: 7 })) === "",
    "with no affiliate code, the Buy menu must render nothing",
  );

  // Both cube pages render the button. A static read, as for the card page.
  for (const page of [
    "src/app/cube/[username]/[slug]/(public)/page.tsx",
    "src/app/cube/[username]/[slug]/edit/page.tsx",
  ]) {
    const source = readFileSync(page, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
      .replace(/\/\/.*$/gm, "");
    expect(/<BuyCube\b/.test(source), `${page} must render <BuyCube>: the cube's Buy button (see docs/card-browser.md)`);
    expect(/canUseCube\(/.test(source), `${page} must gate the Buy list on canUseCube, as exports are`);
  }
}

// ---- nobody builds a TCGplayer link by hand -------------------------------
// The guarantee above holds only while every buy link comes from the helper.
// A hand-typed one elsewhere could skip the affiliate code unnoticed.
{
  const files = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) return files(path);
      return /\.(ts|tsx)$/.test(entry.name) ? [path] : [];
    });
  for (const file of files("src")) {
    if (file === "src/lib/buy-links.ts") continue;
    const source = readFileSync(file, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/.*$/gm, "");
    expect(
      !/tcgplayer\.com/i.test(source),
      `${file} links to TCGplayer directly: build buy links with src/lib/buy-links.ts, ` +
        `which adds the affiliate id (see docs/card-browser.md)`,
    );
  }
}

if (failures.length > 0) {
  console.error("buy-link check FAILED:");
  for (const failure of failures) console.error(` - ${failure}`);
  process.exit(1);
}
console.log("buy-link check passed");
