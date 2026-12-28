/**
 * Impact's JSON to our rows. Pure and import-free, so it can be tested on
 * literal shapes.
 *
 * **It reads only the fields named here.** Impact's action and click records
 * also carry customer location, IP and ids; reading from an allowlist, rather
 * than copying an object and deleting what we do not want, is what keeps
 * those out of the database however Impact's payload grows.
 *
 * Field names are Impact's (API version 16). The action and item fields were
 * confirmed against our account on 22 December 2026; the click export's CSV
 * columns were not (docs/monitoring.md keeps that list). Anything optional that is missing becomes null. A record missing what a row
 * cannot exist without (an action's Id or EventDate) is skipped and counted,
 * and the caller logs the missing field *names*, never values.
 */

export type ActionRow = {
  actionId: string;
  state: string;
  eventDate: Date;
  lockingDate: Date | null;
  amount: string | null;
  payout: string | null;
  currency: string | null;
  subId1: string | null;
  subId2: string | null;
  subId3: string | null;
};

export type ItemRow = {
  line: number;
  sku: string | null;
  quantity: number | null;
  amount: string | null;
};

export type ClickDay = { day: string; subId1: string; clicks: number };

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function text(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

function when(value: unknown): Date | null {
  const raw = text(value);
  if (!raw) return null;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/** A money value as a fixed two-place string, for a numeric(12,2) column. */
function money(value: unknown): string | null {
  const raw = text(value);
  if (raw === null) return null;
  const n = Number(raw);
  return Number.isFinite(n) && Math.abs(n) < 1e10 ? n.toFixed(2) : null;
}

function whole(value: unknown): number | null {
  const raw = text(value);
  if (raw === null) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : null;
}

/**
 * A subId as stored: our surfaces are short lowercase words, and anything
 * else (a stale or hand-edited link) is kept only in that shape, so a
 * subId can never carry free text into the database.
 */
function subId(value: unknown): string | null {
  const raw = text(value);
  return raw !== null && /^[A-Za-z0-9_-]{1,40}$/.test(raw) ? raw : null;
}

/** The action rows on one page of `/Actions`, and how many were unusable. */
export function normaliseActions(page: unknown): {
  rows: ActionRow[];
  skipped: number;
  missing: Set<string>;
} {
  const list = isObject(page) && Array.isArray(page.Actions) ? page.Actions : [];
  const rows: ActionRow[] = [];
  const missing = new Set<string>();
  let skipped = 0;
  for (const action of list) {
    if (!isObject(action)) {
      skipped++;
      continue;
    }
    const actionId = text(action.Id);
    const eventDate = when(action.EventDate);
    if (!actionId) missing.add("Id");
    if (!eventDate) missing.add("EventDate");
    if (!actionId || !eventDate) {
      skipped++;
      continue;
    }
    const state = text(action.State);
    if (!state) missing.add("State");
    rows.push({
      actionId,
      state: state ?? "UNKNOWN",
      eventDate,
      lockingDate: when(action.LockingDate),
      amount: money(action.Amount),
      payout: money(action.Payout),
      currency: text(action.Currency),
      subId1: subId(action.SubId1),
      subId2: subId(action.SubId2),
      subId3: subId(action.SubId3),
    });
  }
  return { rows, skipped, missing };
}

/**
 * Where the next page of a list is, or null: Impact answers with a path
 * under `/Mediapartners/`, empty on the last page.
 */
export function nextPage(page: unknown): string | null {
  if (!isObject(page)) return null;
  const next = text(page["@nextpageuri"]);
  return next && next.startsWith("/Mediapartners/") ? next : null;
}

/**
 * The line items of one action, from `/Actions/<id>/Items`. Impact lists them
 * under `ActionItems`, each with its money in `SaleAmount`. Its `ItemName`
 * and `Category` are not read: the SKU is enough to identify the product.
 */
export function normaliseItems(response: unknown): ItemRow[] {
  const list = isObject(response) && Array.isArray(response.ActionItems) ? response.ActionItems : [];
  return (list as unknown[]).filter(isObject).map((item, line) => ({
    line,
    sku: text(item.Sku),
    quantity: whole(item.Quantity),
    amount: money(item.SaleAmount),
  }));
}

/** Splits one CSV line, honouring double-quoted fields. */
function csvFields(line: string): string[] {
  const out: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      out.push(field);
      field = "";
    } else field += c;
  }
  out.push(field);
  return out;
}

/**
 * The days a run asks ClickExport for: yesterday back to `count` days ago, as
 * `yyyy-MM-dd` in UTC, newest first.
 *
 * **ClickExport takes one `Date` and nothing else**: there is no range, and a
 * date it does not recognise is ignored, which exports today. The import sent
 * `DateStart`/`DateEnd` until 28 December 2026, so every run read only the
 * hours of its own day before 14:20 UTC, and clicks later in the day were
 * never imported. Today is left out because Impact says to ask for a day only
 * once it is over; it is read on each of the next seven runs instead, which
 * is as long as Impact keeps refreshing a day's export. At 14:20 UTC the UTC
 * date is also the Pacific one, so each day asked for is a finished day in
 * either zone, whichever Impact counts in (its docs do not say).
 */
export function clickExportDays(now: Date, count: number): string[] {
  const DAY = 86_400_000;
  return Array.from({ length: count }, (_, i) =>
    new Date(now.getTime() - (i + 1) * DAY).toISOString().slice(0, 10),
  );
}

/**
 * Click counts by surface for one day, from that day's ClickExport result
 * (CSV), summed in memory so no click row, and none of its IP or location
 * columns, is ever kept. Columns are found by header name, tolerant of spacing
 * and case. Impact's columns (confirmed 22 December 2026) include `EventDate`
 * and `SubId1`, alongside IP, location and device columns that are never read.
 *
 * **Every click is counted under `day`, the date the export was asked for**,
 * which is Impact's reporting day, not under the date written in its row: an
 * `EventDate` may be in a zone other than the one Impact's days are cut in.
 * The date column is still read, to recognise the format: returns null when
 * the header has no recognisable date column, or no row's date parses, so
 * the caller can record a partial run rather than store zeros.
 */
export function countClicks(csv: string, day: string): ClickDay[] | null {
  const lines = csv.split(/\r?\n/).filter((line) => line.trim() !== "");
  if (lines.length === 0) return [];
  const header = csvFields(lines[0]).map((h) => h.trim().toLowerCase().replace(/[\s_]/g, ""));
  const dateCol = header.findIndex((h) => h === "clickdate" || h === "eventdate" || h === "date");
  const subCol = header.findIndex((h) => h === "subid1");
  if (dateCol < 0) return null;
  const counts = new Map<string, number>();
  const rows = lines.slice(1);
  for (const line of rows) {
    const fields = csvFields(line);
    if (!/^\d{4}-\d{2}-\d{2}/.test(fields[dateCol]?.trim() ?? "")) continue;
    const surface = subCol >= 0 ? (subId(fields[subCol]) ?? "") : "";
    counts.set(surface, (counts.get(surface) ?? 0) + 1);
  }
  // Clicks whose dates all failed to parse are a format change, not a quiet
  // day: storing nothing would read as zero clicks.
  if (rows.length > 0 && counts.size === 0) return null;
  return [...counts].map(([subId1, clicks]) => ({ day, subId1, clicks }));
}

/** The header's column names only, for a log line when parsing fails. */
export function csvHeader(csv: string): string {
  return csvFields(csv.split(/\r?\n/, 1)[0] ?? "").join(",").slice(0, 300);
}
