/**
 * Renders the real card detail box and fails if its "Buy on TCGplayer" link is
 * missing, has lost the affiliate id, or is mislabelled.
 *
 *   npm run check:buy-link
 *
 * Every way this breaks is quiet. An untagged link still works, it just earns
 * nothing; a link moved into one caller's `footer` vanishes from the others
 * without an error; and a link without its disclosure breaks the affiliate
 * programme's terms while looking fine. `CardDetail` is never server-rendered
 * (it sits behind client state), so no HTML check against the dev server can
 * see it. This renders it to static markup instead, the way
 * `check:primer-safety` renders the primer, and needs nothing running.
 */
import { readdirSync, readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { BrowseCard } from "../src/db/queries/cards";
import { CardDetail } from "../src/components/card-visuals";
import {
  TCGPLAYER_AFFILIATE_HOST,
  TCGPLAYER_DESTINATION_PARAM,
  TCGPLAYER_SEARCH_URL,
  tcgplayerBuyUrl,
} from "../src/lib/buy-links";
import { cardPageName } from "../src/lib/card-popularity";

const failures: string[] = [];
const expect = (ok: boolean, message: string) => {
  if (!ok) failures.push(message);
};

const AFFILIATE_ID = "CheckBuyLink1";
const ENV = "NEXT_PUBLIC_TCGPLAYER_AFFILIATE_ID";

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
  printingCount: 1,
} as BrowseCard;

const render = () =>
  renderToStaticMarkup(createElement(CardDetail, { card, onClose: () => {} }));
const decode = (html: string) => html.replace(/&amp;/g, "&");

// ---- the helper ---------------------------------------------------------
/**
 * Every assertion about one link's shape, shared by the helper and the
 * rendered anchor: the tracking host with the code as its only path segment,
 * a destination and nothing else, and that destination a TCGplayer search for
 * the card's display name and nothing else. "Nothing else" is the leak guard:
 * no cube, user or page can ride along, so a private cube's box leaks nothing.
 */
function linkProblems(href: string): string[] {
  const problems: string[] = [];
  const url = new URL(href);
  if (url.origin !== new URL(TCGPLAYER_AFFILIATE_HOST).origin) {
    problems.push(`the link does not go through the affiliate tracking host: ${href}`);
  }
  if (url.pathname !== `/${AFFILIATE_ID}`) {
    problems.push(`the link does not carry the affiliate code ${AFFILIATE_ID} as its path: ${href}`);
  }
  const keys = [...url.searchParams.keys()];
  if (JSON.stringify(keys) !== JSON.stringify([TCGPLAYER_DESTINATION_PARAM])) {
    problems.push(`the link carries unexpected parameters: ${keys.join(", ")}`);
  }
  const destination = url.searchParams.get(TCGPLAYER_DESTINATION_PARAM);
  if (!destination) return [...problems, `the link has no ${TCGPLAYER_DESTINATION_PARAM}= destination`];
  const landing = new URL(destination);
  if (`${landing.origin}${landing.pathname}` !== TCGPLAYER_SEARCH_URL) {
    problems.push(`the link lands somewhere other than TCGplayer search: ${destination}`);
  }
  if (landing.searchParams.get("q") !== cardPageName(card)) {
    problems.push(
      `the link searches for "${landing.searchParams.get("q")}", not the card's display ` +
        `name "${cardPageName(card)}"`,
    );
  }
  if ([...landing.searchParams.keys()].join() !== "q") {
    problems.push(`the destination carries more than the query: ${destination}`);
  }
  return problems;
}

{
  expect(tcgplayerBuyUrl("Sivir", null) === null, "no affiliate code must mean no link, not an untagged one");
  expect(tcgplayerBuyUrl("  ", AFFILIATE_ID) === null, "an empty query must mean no link");
  expect(
    tcgplayerBuyUrl("Sivir", "../evil?x=") === null,
    "a malformed affiliate code must mean no link, not a path it can rewrite",
  );

  const built = tcgplayerBuyUrl(cardPageName(card), AFFILIATE_ID);
  expect(built !== null, "the helper returned no link with an affiliate code set");
  if (built) for (const problem of linkProblems(built)) expect(false, problem);
}

// ---- the real component, with the id set -------------------------------
{
  process.env[ENV] = AFFILIATE_ID;
  const html = render();
  const anchor = /<a[^>]*href="([^"]*tcgplayer[^"]*)"[^>]*>([\s\S]*?)<\/a>/.exec(html);
  expect(anchor !== null, "CardDetail renders no TCGplayer link with the affiliate id set");
  if (anchor) {
    const href = decode(anchor[1]);
    for (const problem of linkProblems(href)) expect(false, `CardDetail: ${problem}`);
    expect(/Buy on TCGplayer/.test(anchor[2]), `the link reads "${anchor[2]}", not "Buy on TCGplayer"`);
    expect(/target="_blank"/.test(anchor[0]), "the link must open in a new tab (editor work lives in this one)");
    const rel = /rel="([^"]*)"/.exec(anchor[0])?.[1] ?? "";
    expect(rel.split(/\s+/).includes("sponsored"), `the link's rel must include sponsored, got "${rel}"`);
    for (const token of ["noopener", "noreferrer"]) {
      expect(rel.split(/\s+/).includes(token), `the link's rel must include ${token}, got "${rel}"`);
    }
  }
  expect(
    /Affiliate link:/.test(html) && /commission/.test(html),
    "CardDetail shows the link without its affiliate disclosure",
  );
}

// ---- and with it unset ---------------------------------------------------
{
  delete process.env[ENV];
  const html = render();
  expect(!/tcgplayer/i.test(html), "with no affiliate id, CardDetail must render no TCGplayer link");
  expect(!/Affiliate link:/.test(html), "with no affiliate id, the disclosure must not render either");
}

// ---- nobody builds a TCGplayer link by hand -------------------------------
// The guarantee above holds only while every buy link comes from the helper.
// A hand-typed one elsewhere could skip the id or the disclosure unnoticed.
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
