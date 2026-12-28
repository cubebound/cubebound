import { timingSafeEqual } from "node:crypto";

import * as Sentry from "@sentry/nextjs";

import {
  recordImportRun,
  saveImportRun,
  storedActionAmounts,
  unlockedBeforeWindow,
  type ImportRun,
} from "@/db/queries/affiliate";

import { getJson, getText, impactCredentials, ImpactError, impactDate, type ImpactCredentials } from "./impact-api";
import {
  clickExportDays,
  countClicks,
  csvHeader,
  nextPage,
  normaliseActions,
  normaliseItems,
  type ActionRow,
} from "./normalise";

/**
 * The daily Impact import (vercel.json, 14:20 UTC, before the 8am Pacific
 * monitor in both halves of the year). Pulls our affiliate actions and daily
 * clicks into the `affiliate_*` tables (migration 0016). See "Affiliate
 * performance (Impact)" in docs/monitoring.md.
 *
 * **Unlike the two cache-warming crons, this one is authenticated**: it
 * writes to the database and spends a third party's rate limit with our
 * token, so it requires Vercel Cron's `Authorization: Bearer $CRON_SECRET`
 * and refuses to run at all when `CRON_SECRET` is unset. See docs/security.md.
 */
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const DAY = 86_400_000;
/** Actions are re-read this far back: their state changes until they lock. */
const ACTION_WINDOW_DAYS = 90;
/** Impact is asked for actions a chunk at a time: it refuses a range over 45 days. */
const ACTION_CHUNK_DAYS = 30;
const MAX_PAGES = 50;
/** Item fetches per run, one request each; anything left waits a day. */
const MAX_ITEM_FETCHES = 200;
/**
 * Finished days re-read every run, so late or de-duplicated clicks settle:
 * Impact keeps refreshing a day's export for seven days after it.
 */
const CLICK_WINDOW_DAYS = 7;
const CLICK_EXPORT_WAIT_MS = 60_000;

function authorised(request: Request, secret: string): boolean {
  const given = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${secret}`);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

async function fetchActions(creds: ImpactCredentials, windowStart: Date, now: Date) {
  const byId = new Map<string, ActionRow>();
  let skipped = 0;
  const missing = new Set<string>();
  for (let start = windowStart.getTime(); start < now.getTime(); start += ACTION_CHUNK_DAYS * DAY) {
    const end = new Date(Math.min(start + ACTION_CHUNK_DAYS * DAY, now.getTime()));
    let path: string | null =
      `/Actions?ActionDateStart=${impactDate(new Date(start))}&ActionDateEnd=${impactDate(end)}&PageSize=1000`;
    for (let page = 0; path && page < MAX_PAGES; page++) {
      const json = await getJson(creds, "actions", path);
      const result = normaliseActions(json);
      for (const row of result.rows) byId.set(row.actionId, row);
      skipped += result.skipped;
      for (const name of result.missing) missing.add(name);
      path = nextPage(json);
    }
  }
  return { actions: [...byId.values()], skipped, missing };
}

async function fetchItems(creds: ImpactCredentials, actions: ActionRow[]) {
  const stored = await storedActionAmounts(actions.map((a) => a.actionId));
  const due = actions.filter((a) => {
    const known = stored.get(a.actionId);
    return !known || known.items === 0 || known.amount !== a.amount;
  });
  const items: ImportRun["items"] = new Map();
  for (const action of due.slice(0, MAX_ITEM_FETCHES)) {
    const json = await getJson(creds, "items", `/Actions/${encodeURIComponent(action.actionId)}/Items`);
    items.set(action.actionId, normaliseItems(json));
  }
  return { items, deferred: Math.max(0, due.length - MAX_ITEM_FETCHES) };
}

/**
 * Click counts by surface for each of the last `CLICK_WINDOW_DAYS` finished
 * days. ClickExport takes one `Date` per call (see `clickExportDays`) and is
 * asynchronous: each call queues a job. Every day is queued first, the jobs
 * are polled together, then each CSV is summed in memory and dropped.
 * All or nothing: any day failing fails the clicks stage, and the next run
 * reads the same days again.
 */
async function fetchClickDays(creds: ImpactCredentials, now: Date) {
  const jobs: { day: string; jobUri: string | null; resultUri: string; done: boolean }[] = [];
  for (const day of clickExportDays(now, CLICK_WINDOW_DAYS)) {
    const queued = (await getJson(creds, "clicks", `/ClickExport?Date=${day}`)) as
      | { QueuedUri?: unknown; ResultUri?: unknown }
      | null;
    const jobUri = typeof queued?.QueuedUri === "string" ? queued.QueuedUri : null;
    const resultUri = typeof queued?.ResultUri === "string" ? queued.ResultUri : null;
    if (!resultUri) throw new ImpactError("clicks", "/ClickExport (no ResultUri)", null);
    jobs.push({ day, jobUri, resultUri, done: !jobUri });
  }
  const deadline = Date.now() + CLICK_EXPORT_WAIT_MS;
  while (jobs.some((job) => !job.done)) {
    if (Date.now() > deadline) throw new ImpactError("clicks", "/ClickExport (job not finished)", null);
    await new Promise((resolve) => setTimeout(resolve, 5_000));
    for (const job of jobs.filter((j) => !j.done)) {
      const polled = (await getJson(creds, "clicks", job.jobUri!)) as { Status?: unknown } | null;
      const status = String(polled?.Status ?? "").toUpperCase();
      if (status === "FAILED" || status === "CANCELLED") {
        throw new ImpactError("clicks", `/ClickExport (job ${status.toLowerCase()})`, null);
      }
      job.done = status === "COMPLETED";
    }
  }
  const clickDays: ImportRun["clickDays"] = [];
  const perDay: string[] = [];
  for (const job of jobs) {
    const csv = await getText(creds, "clicks", job.resultUri);
    const counted = countClicks(csv, job.day);
    if (counted === null) {
      console.warn(`impact import: click export has no readable date column; header was: ${csvHeader(csv)}`);
      throw new ImpactError("clicks", "/ClickExport (unrecognised columns)", null);
    }
    clickDays.push(...counted);
    perDay.push(`${job.day.slice(5)} ${counted.reduce((n, c) => n + c.clicks, 0)}`);
  }
  return { days: jobs.map((job) => job.day), clickDays, perDay };
}

export async function GET(request: Request): Promise<Response> {
  const startedAt = new Date();
  const creds = impactCredentials();
  const secret = process.env.CRON_SECRET?.trim();
  // The bearer check comes before anything that writes, a skipped row
  // included, so an outside caller can never put a row in the database.
  if (!secret) {
    if (!creds) {
      // Dev, CI and previews: nothing to guard and nothing to do.
      console.log("impact import: IMPACT_ACCOUNT_SID/IMPACT_AUTH_TOKEN not set, skipping");
      return new Response(null, { status: 204 });
    }
    Sentry.captureMessage("impact cron is unguarded: CRON_SECRET is not set, so it refused to run", "error");
    return new Response(null, { status: 500 });
  }
  if (!authorised(request, secret)) return new Response(null, { status: 401 });
  if (!creds) {
    console.log("impact import: IMPACT_ACCOUNT_SID/IMPACT_AUTH_TOKEN not set, skipping");
    // A skipped row only in production, where it means the credentials
    // went missing; dev and previews have none by design.
    if (process.env.VERCEL_ENV === "production") {
      await recordImportRun(startedAt, "skipped", "credentials not set").catch(() => {});
    }
    return new Response(null, { status: 204 });
  }

  const now = startedAt;
  const windowStart = new Date(now.getTime() - ACTION_WINDOW_DAYS * DAY);
  let stage = "actions";
  try {
    const { actions, skipped, missing } = await fetchActions(creds, windowStart, now);
    if (skipped > 0) {
      console.warn(`impact import: skipped ${skipped} actions missing ${[...missing].join(", ") || "fields"}`);
    }
    stage = "items";
    const { items, deferred } = await fetchItems(creds, actions);

    let status: ImportRun["status"] = "ok";
    const problems: string[] = [];
    if (deferred > 0) problems.push(`${deferred} item fetches deferred`);
    let clickDays: ImportRun["clickDays"] = [];
    let clickDaysRead: string[] = [];
    let perDay: string[] = [];
    stage = "clicks";
    try {
      ({ days: clickDaysRead, clickDays, perDay } = await fetchClickDays(creds, now));
    } catch (error) {
      // Clicks failing leaves the actions worth saving; the 7-day overlap
      // repairs the click days on a later run.
      status = "partial";
      problems.push(error instanceof ImpactError ? error.message : "impact clicks: failed");
      Sentry.captureException(error, { tags: { cron: "impact", stage: "clicks" } });
    }

    stage = "write";
    await saveImportRun({
      startedAt,
      status,
      windowStart,
      actions,
      items,
      clickDays,
      clickDaysRead,
      error: problems.length > 0 ? problems.join("; ").slice(0, 500) : null,
    });
    console.log(
      `impact import: ${actions.length} actions (window from ${windowStart.toISOString().slice(0, 10)}), ` +
        `${[...items.values()].reduce((n, i) => n + i.length, 0)} items for ${items.size} actions, ` +
        `${clickDays.length} click days (clicks by day: ${perDay.join(", ") || "none read"}), ` +
        `status ${status}`,
    );

    // After the run is saved, so a failure here must not record it as failed.
    try {
      const unlocked = await unlockedBeforeWindow(windowStart);
      if (unlocked > 0) {
        console.warn(`impact import: ${unlocked} actions before the window are still unlocked; widen it`);
        Sentry.captureMessage(`impact import window too short: ${unlocked} unlocked actions before it`, "warning");
      }
    } catch (error) {
      Sentry.captureException(error, { tags: { cron: "impact", stage: "window-check" } });
    }
    return new Response(null, { status: 204 });
  } catch (error) {
    const message = error instanceof ImpactError ? error.message : `impact ${stage}: failed`;
    console.error("impact import failed", stage);
    Sentry.captureException(error, { tags: { cron: "impact", stage } });
    await recordImportRun(startedAt, "failed", message.slice(0, 500)).catch(() => {});
    return new Response(null, { status: 500 });
  }
}
