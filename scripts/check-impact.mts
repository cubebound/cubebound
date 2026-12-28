/**
 * Guards the daily Impact import's click export, which no other check covers
 * and which cannot be exercised locally: dev, CI and previews hold no Impact
 * credentials by design (docs/security.md).
 *
 *   npm run check:impact
 *
 * Until 28 December 2026 the import asked ClickExport for `DateStart` and
 * `DateEnd`, which it does not take. It ignored both and exported today, so
 * every run at 14:20 UTC read only that morning's clicks and the rest of each
 * day was never imported, while every run recorded `ok`. This pins the
 * request shape (one `Date` per day, finished days only), that each export's
 * clicks are counted under the day asked for, and that a re-read day replaces
 * its stored rows. Pure: no network, no database.
 */
import { readFileSync } from "node:fs";

import { clickExportDays, countClicks } from "../src/app/api/cron/impact/normalise";

const failures: string[] = [];
const expect = (ok: boolean, message: string) => {
  if (!ok) failures.push(message);
};
const stripComments = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

// ---- the days asked for: yesterday back seven, never today ---------------
const days = clickExportDays(new Date("2026-12-29T14:20:33Z"), 7);
expect(
  JSON.stringify(days) ===
    JSON.stringify([
      "2026-12-28",
      "2026-12-27",
      "2026-12-26",
      "2026-12-25",
      "2026-12-24",
      "2026-12-23",
      "2026-12-22",
    ]),
  `clickExportDays must be yesterday back to seven days ago, newest first; got ${JSON.stringify(days)}`,
);
expect(
  JSON.stringify(clickExportDays(new Date("2027-01-01T00:05:00Z"), 2)) ===
    JSON.stringify(["2026-12-31", "2026-12-30"]),
  "clickExportDays must cross a month and year boundary by date, not by string arithmetic",
);

// ---- the request: one Date per call, never a range -----------------------
const route = stripComments(readFileSync("src/app/api/cron/impact/route.ts", "utf8"));
expect(
  /\/ClickExport\?Date=\$\{/.test(route) && !/[?&]Date(Start|End)=/.test(route),
  "route.ts must call /ClickExport with a single Date per day: it takes no DateStart or " +
    "DateEnd, and ignoring them exports today (docs/monitoring.md)",
);
expect(
  /clickExportDays\(/.test(route),
  "route.ts must take the days it exports from clickExportDays",
);

// ---- counting: under the day asked for, by surface ------------------------
const csv = [
  "Id,EventDate,SubId1,IpAddress,Country",
  "1,2026-12-27T23:10:00-08:00,cube,203.0.113.1,US",
  // A row whose own date string is the next day still belongs to the
  // export's day: EventDate's zone need not be the one Impact cuts days in.
  "2,2026-12-28T02:00:00Z,cube,203.0.113.2,US",
  "3,2026-12-27T10:00:00-08:00,card_page,203.0.113.3,US",
  '4,"2026-12-27T11:00:00-08:00","not a subid!",203.0.113.4,US',
  "5,2026-12-27T12:00:00-08:00,,203.0.113.5,US",
].join("\r\n");
const counted = countClicks(csv, "2026-12-27");
const bySurface = Object.fromEntries((counted ?? []).map((c) => [c.subId1, c]));
expect(
  counted !== null &&
    counted.every((c) => c.day === "2026-12-27") &&
    bySurface.cube?.clicks === 2 &&
    bySurface.card_page?.clicks === 1 &&
    bySurface[""]?.clicks === 2 &&
    counted.length === 3,
  `countClicks must count every row under the requested day, by surface, a malformed or ` +
    `empty subId as ''; got ${JSON.stringify(counted)}`,
);
expect(
  !JSON.stringify(counted).includes("203.0.113"),
  "countClicks must not carry any column but the surface and the count",
);
expect(
  JSON.stringify(countClicks("", "2026-12-27")) === "[]" &&
    JSON.stringify(countClicks("Id,EventDate,SubId1\r\n", "2026-12-27")) === "[]",
  "an empty export, with or without a header, is a day with no clicks: []",
);
expect(
  countClicks("Id,When,SubId1\n1,2026-12-27,cube", "2026-12-27") === null,
  "an export with no recognisable date column must return null, so the run records partial",
);
expect(
  countClicks("Id,EventDate,SubId1\n1,yesterday,cube", "2026-12-27") === null,
  "an export whose dates all fail to parse must return null, not zero clicks",
);

// ---- saving: a re-read day replaces its rows ------------------------------
const affiliate = stripComments(readFileSync("src/db/queries/affiliate.ts", "utf8"));
const saveBody = /export async function saveImportRun\([\s\S]*?\n\}/.exec(affiliate)?.[0] ?? "";
expect(
  /\.delete\(affiliateClicksDaily\)[\s\S]{0,120}clickDaysRead/.test(saveBody) &&
    !/affiliateClicksDaily[\s\S]{0,200}onConflictDoUpdate/.test(saveBody),
  "saveImportRun must replace the re-read days' click rows (delete by clickDaysRead, then " +
    "insert), not upsert them, or a surface missing from a fuller export keeps a stale count",
);

if (failures.length > 0) {
  console.error(`impact check FAILED:\n - ${failures.join("\n - ")}`);
  process.exit(1);
}
console.log(`impact check passed (days ${days.at(-1)} to ${days[0]}, ${counted?.length} surfaces)`);
